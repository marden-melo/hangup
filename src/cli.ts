#!/usr/bin/env node
import { constants } from 'node:os'
import { parseArgs, styleText } from 'node:util'
import { faultNames, faults, toFaultName } from './faults.ts'
import {
  formatDuration,
  formatMarkdown,
  formatResult,
  formatSummary,
  parseDuration,
  plain,
} from './format.ts'
import { startLiveRows } from './live.ts'
import { DEFAULT_MAX, DEFAULT_WAIT, runFaults } from './run.ts'
import type { Result } from './run.ts'
import { startHangup } from './server.ts'
import { version } from './version.ts'

const DEFAULT_PORT = 4870
const HOW_TO_FIX = 'https://github.com/marden-melo/hangup#fix'
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const

const HELP = `
  Breaks MCP connections on purpose and measures how long your agent stays stuck.

  Usage
    hangup [options] -- <command>     run your agent once per fault
    hangup serve [options]            break the calls of an agent you run yourself

  Your command finds the server at $HANGUP_URL, or at {url} in its arguments.

  Options
    -f, --fault <name>     only this fault, can be repeated (serve: default silent)
    -t, --target <url>     break the calls to your own MCP server
        --method <name>    the call to break (default tools/call)
        --times <n>        break only the first n calls, to see your agent recover
        --max <time>       longer than this is stuck (default ${formatDuration(DEFAULT_MAX)})
        --wait <time>      stop measuring after this, at least --max (default ${formatDuration(DEFAULT_WAIT)})
        --fail-on-crash    also fail when your command fails after a broken call
        --jobs <n>         commands at the same time (default all)
        --host <name>      the name of this computer inside a container, such as host.docker.internal
        --listen <ip>      the address to listen on (default 127.0.0.1, only this computer)
        --port <n>         port for serve (default ${DEFAULT_PORT})
        --json             print the results as JSON
        --markdown         print the results as a Markdown table
        --verbose          print what your command printed
    -h, --help
    -v, --version

  Faults
${faultNames.map((name) => `    ${name.padEnd(11)} ${faults[name].summary}`).join('\n')}

  Exit code: 0 never stuck, 1 stuck (or crashed, with --fail-on-crash), 2 could not test.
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
      host: { type: 'string' },
      listen: { type: 'string' },
      'fail-on-crash': { type: 'boolean' },
      json: { type: 'boolean' },
      markdown: { type: 'boolean' },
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
  const integer = (name: 'jobs' | 'port' | 'times', min: number, max = Infinity) => {
    const text = values[name]
    if (text === undefined) return undefined
    if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) {
      const range = max === Infinity ? `, at least ${min}` : ` from ${min} to ${max}`
      throw new UsageError(`--${name} must be a whole number${range}.`)
    }
    return Number(text)
  }
  if (values.target !== undefined && !/^https?:$/.test(URL.parse(values.target)?.protocol ?? '')) {
    throw new UsageError('--target must be an http or https address.')
  }

  if (values.json && values.markdown) {
    throw new UsageError('Choose either --json or --markdown.')
  }

  return {
    ...values,
    positionals,
    faults: values.fault?.map(toFaultName),
    max: duration('max', DEFAULT_MAX),
    wait: duration('wait', DEFAULT_WAIT),
    times: integer('times', 1),
    jobs: integer('jobs', 1),
    port: integer('port', 0, 65_535) ?? DEFAULT_PORT,
  }
}

type Options = ReturnType<typeof readOptions>

const indent = (text: string) => plain(text).trimEnd().replace(/^/gm, '    ')

async function run(options: Options, command: [string, ...string[]]): Promise<number> {
  const { json, markdown, verbose, max } = options
  // Only the results go to stdout, for another program to read.
  const quiet = json || markdown
  const abort = new AbortController()
  let stopCode = 2
  for (const signal of STOP_SIGNALS) {
    process.once(signal, () => {
      stopCode = 128 + constants.signals[signal]
      abort.abort()
    })
  }
  // Whoever was reading has gone, as in `hangup ... | head`.
  process.stdout.on('error', () => abort.abort())

  if (!quiet) console.log(`\n  ${styleText('bold', 'hangup')}  ${command.join(' ')}\n`)
  const live = quiet ? undefined : startLiveRows(process.stdout, max)
  const results = await runFaults({
    ...options,
    command,
    signal: abort.signal,
    onStart: live?.start,
    onBroken: live?.start,
    onResult(result) {
      const output = verbose && result.output ? `\n${indent(result.output)}` : ''
      live?.end(result.fault, formatResult(result) + output)
    },
  })
    .catch((error: unknown) => {
      if (!abort.signal.aborted) throw error
    })
    .finally(live?.stop)
  if (!results) return stopCode

  const crashed = options['fail-on-crash'] ? results.filter(hasCrashed).length : 0
  const healthy = results[0]!
  const couldTest = healthy.outcome === 'ok' && healthy.exitCode === 0
  if (json) console.log(JSON.stringify(results, null, 2))
  if (markdown) console.log(formatMarkdown(results))
  if (couldTest && !quiet) {
    console.log(`\n${formatSummary(results, max)}`)
    if (crashed > 0) console.log(`  Crashed in ${crashed} of ${results.length - 1}.`)
    console.log()
    if (results.some((result) => result.outcome === 'stuck')) {
      console.log(`  How to fix it: ${HOW_TO_FIX}\n`)
    }
  } else if (!couldTest && !json) {
    const reason = healthy.killed
      ? `did not finish in ${formatDuration(healthy.ms)}. Give it longer with --wait`
      : healthy.signal
        ? `was ended by ${healthy.signal}`
        : healthy.exitCode !== 0
          ? `failed with exit code ${healthy.exitCode}`
          : `never called ${options.method ?? 'tools/call'} on $HANGUP_URL. Your agent has to connect to that address`
    console.error(`\n  Nothing was broken and your command ${reason}.`)
    if ((!verbose || markdown) && healthy.output) console.error(`\n${indent(healthy.output)}`)
    console.error()
  }

  if (!couldTest || results.some((result) => result.outcome === 'missed')) return 2
  return crashed > 0 || results.some((result) => result.outcome === 'stuck') ? 1 : 0
}

/** The command failed by itself. One that Hangup had to kill is stuck, and counted as such. */
const hasCrashed = ({ fault, killed, exitCode }: Result) =>
  fault !== null && !killed && exitCode !== 0

async function serve(options: Options): Promise<void> {
  const fault = options.faults?.[0] ?? 'silent'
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
      if (event.type === 'unreachable') log(styleText('yellow', event.error))
      if (event.type === 'gave-up') log(`your agent gave up after ${formatDuration(event.ms)}`)
    },
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE') throw error
    throw new Error(`Port ${options.port} is in use. Choose another one with --port.`)
  })
  // Whoever was reading the log has gone, as in `hangup serve | head`.
  process.stdout.on('error', () => void server.close().then(() => process.exit(0)))
  console.log(`\n  ${styleText('bold', 'hangup')}  ${server.url}`)
  console.log(`  ${styleText('dim', `${fault}: ${faults[fault].summary}`)}\n`)
  if (!faults[fault].holds) {
    console.log('  This fault closes the connection, so watch your app to see when it notices.\n')
  }
  for (const signal of STOP_SIGNALS) {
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
    if (program !== undefined)
      throw new UsageError('serve does not run a command. Start it yourself.')
    if (options.faults && options.faults.length > 1)
      throw new UsageError('serve takes one --fault.')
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
