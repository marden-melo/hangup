#!/usr/bin/env node
import { parseArgs, styleText } from 'node:util'
import { faultNames, faults, isFaultName } from './faults.ts'
import type { FaultName } from './faults.ts'
import { formatDuration, formatResult, formatSummary, parseDuration } from './format.ts'
import { startLiveRows } from './live.ts'
import { DEFAULT_MAX, DEFAULT_WAIT, runFaults } from './run.ts'
import { startHangup } from './server.ts'
import { version } from './version.ts'

const DEFAULT_PORT = 4870

const HELP = `
  Breaks MCP connections on purpose and measures how long your agent stays stuck.

  Usage
    hangup [options] -- <command>     run your agent once per fault
    hangup serve [options]            break the calls of an agent you run yourself

  Your command finds the server at $HANGUP_URL, or at {url} in its arguments.

  Options
    -f, --fault <name>     only this fault, can be repeated (serve: default end)
    -t, --target <url>     break the calls to your own MCP server
        --method <name>    the call to break (default tools/call)
        --times <n>        break only the first n calls, to see your agent recover
        --max <time>       longer than this is stuck (default ${formatDuration(DEFAULT_MAX)})
        --wait <time>      stop measuring after this (default ${formatDuration(DEFAULT_WAIT)})
        --jobs <n>         commands at the same time (default all)
        --port <n>         port for serve (default ${DEFAULT_PORT})
        --json             print the results as JSON
        --verbose          print what your command printed
    -h, --help
    -v, --version

  Faults
${faultNames.map((name) => `    ${name.padEnd(10)} ${faults[name].summary}`).join('\n')}

  Exit code: 0 never stuck, 1 stuck, 2 could not test.
`

class UsageError extends Error {}

function readOptions(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      fault: { type: 'string', short: 'f', multiple: true },
      target: { type: 'string', short: 't' },
      method: { type: 'string' },
      times: { type: 'string' },
      max: { type: 'string' },
      wait: { type: 'string' },
      jobs: { type: 'string' },
      port: { type: 'string' },
      json: { type: 'boolean' },
      verbose: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })

  const duration = (name: 'max' | 'wait', fallback: number) => {
    const text = values[name]
    const ms = text === undefined ? fallback : parseDuration(text)
    if (ms === undefined) throw new UsageError(`--${name} must be a time such as 500ms, 10s or 2m.`)
    return ms
  }
  const integer = (name: 'jobs' | 'port' | 'times', min: number) => {
    const text = values[name]
    if (text === undefined) return undefined
    if (!/^\d+$/.test(text) || Number(text) < min) {
      throw new UsageError(`--${name} must be a whole number${min > 0 ? `, at least ${min}` : ''}.`)
    }
    return Number(text)
  }
  const chosen = (values.fault ?? []).map((name): FaultName => {
    if (isFaultName(name)) return name
    throw new UsageError(`There is no fault "${name}". Choose from ${faultNames.join(', ')}.`)
  })
  if (values.target !== undefined && !/^https?:$/.test(URL.parse(values.target)?.protocol ?? '')) {
    throw new UsageError('--target must be an http or https address.')
  }

  const max = duration('max', DEFAULT_MAX)
  return {
    ...values,
    positionals,
    faults: chosen.length > 0 ? chosen : undefined,
    max,
    wait: Math.max(max, duration('wait', DEFAULT_WAIT)),
    times: integer('times', 1),
    jobs: integer('jobs', 1),
    port: integer('port', 0) ?? DEFAULT_PORT,
  }
}

type Options = ReturnType<typeof readOptions>

const indent = (text: string) => text.trimEnd().replace(/^/gm, '    ')

async function run(options: Options, command: [string, ...string[]]): Promise<number> {
  const { json, verbose, max } = options
  const abort = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => abort.abort())

  if (!json) console.log(`\n  ${styleText('bold', 'hangup')}  ${command.join(' ')}\n`)
  const live = json ? undefined : startLiveRows(process.stdout, max)
  const results = await runFaults({
    ...options,
    command,
    signal: abort.signal,
    onStart: live?.start,
    onBroken: live?.start,
    onResult(result) {
      if (abort.signal.aborted) return
      const output = verbose && result.output ? `\n${indent(result.output)}` : ''
      live?.end(result.fault, formatResult(result) + output)
    },
  }).finally(live?.stop)
  if (abort.signal.aborted) return 130

  const healthy = results[0]!
  const couldTest = healthy.outcome === 'ok' && healthy.exitCode === 0
  if (json) {
    console.log(JSON.stringify(results, null, 2))
  } else if (couldTest) {
    console.log(`\n${formatSummary(results, max)}\n`)
  } else {
    const reason = healthy.killed
      ? `did not finish in ${formatDuration(options.wait)}. Give it longer with --wait`
      : healthy.exitCode !== 0
        ? `failed with exit code ${healthy.exitCode}`
        : `never called ${options.method ?? 'tools/call'} on $HANGUP_URL`
    console.error(`\n  Nothing was broken and your command ${reason}.`)
    if (!verbose && healthy.output) console.error(`\n${indent(healthy.output)}`)
    console.error()
  }

  if (!couldTest || results.some((result) => result.outcome === 'missed')) return 2
  return results.some((result) => result.outcome === 'stuck') ? 1 : 0
}

async function serve(options: Options): Promise<void> {
  const fault = options.faults?.[0] ?? 'end'
  const log = (text: string) =>
    console.log(`  ${styleText('dim', new Date().toLocaleTimeString('en-GB'))}  ${text}`)

  const server = await startHangup({
    ...options,
    fault,
    onEvent(event) {
      if (event.type === 'broken') {
        log(
          `${event.method} ${styleText('red', 'broken')}${event.call > 1 ? `, call ${event.call}` : ''}`,
        )
      }
      if (event.type === 'gave-up') log(`your agent gave up after ${formatDuration(event.ms)}`)
    },
  })
  console.log(`\n  ${styleText('bold', 'hangup')}  ${server.url}`)
  console.log(`  ${styleText('dim', `${fault}: ${faults[fault].summary}`)}\n`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void server.close().then(() => process.exit(0)))
  }
}

async function main(argv: string[]): Promise<number | undefined> {
  const split = argv.indexOf('--')
  const options = readOptions(split === -1 ? argv : argv.slice(0, split))
  const [program, ...args] = split === -1 ? [] : argv.slice(split + 1)
  const [subcommand, ...rest] = options.positionals

  if (options.version) {
    console.log(version)
    return 0
  }
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (rest.length > 0 || (subcommand !== undefined && subcommand !== 'serve')) {
    throw new UsageError(
      `Put your command after "--", as in: hangup -- ${options.positionals.join(' ')}`,
    )
  }
  if (subcommand === 'serve') {
    await serve(options)
    return undefined
  }
  if (program === undefined) {
    console.log(HELP)
    return 2
  }
  return run(options, [program, ...args])
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`\n  ${message}\n`)
  process.exitCode = 2
}
