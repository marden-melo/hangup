import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { formatDuration, parseDuration } from '../src/format.ts'
import { faultNames } from '../src/index.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const agent = fileURLToPath(new URL('./agent.ts', import.meta.url))
const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined }

const hangup = (args: string[], extra = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...env, ...extra },
  })
  return { status, stdout, stderr }
}

test('prints a table and fails when the agent was stuck', () => {
  const args = ['-f', 'stall', '--max', '300ms', '--', process.execPath, agent]
  const { status, stdout } = hangup(args, { GIVE_UP_MS: '3000' })
  assert.equal(status, 1)
  assert.match(stdout, /^ {2}healthy {5}ok +[\d.]+ m?s {3}nothing broken$/m)
  assert.match(stdout, /^ {2}stall {7}STUCK +[\d.]+ m?s {3}server never responds$/m)
  assert.match(stdout, /Stuck for more than 300 ms in 1 of 1 fault\./)
  assert.match(stdout, /How to fix it: https:/)
})

test('runs the scripts of package.json', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'hangup-npm-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const scripts = { agent: `node "${agent}"` }
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ scripts }))
  const command = ['npm', '--prefix', folder, 'run', 'agent']
  const { status, stdout, stderr } = hangup(['-f', 'http-500', '--max', '60s', '--', ...command])
  assert.equal(status, 0, stdout + stderr)
})

test('passes when the agent was never stuck', () => {
  const { status, stdout } = hangup([
    '-f',
    'http-500',
    '--max',
    '60s',
    '--',
    process.execPath,
    agent,
  ])
  assert.equal(status, 0)
  assert.match(stdout, /^ {2}http-500 {4}ok +[\d.]+ m?s {3}server fails with a 500$/m)
  assert.match(stdout, /Never stuck for more than 60\.0 s\.\n\n$/)
})

test('prints JSON', () => {
  const { status, stdout } = hangup([
    '--json',
    '--max',
    '60s',
    '-f',
    'http-500',
    '--',
    process.execPath,
    agent,
  ])
  assert.equal(status, 0)
  assert.deepEqual(
    JSON.parse(stdout).map(({ fault, outcome }: { fault: string; outcome: string }) => [
      fault,
      outcome,
    ]),
    [
      [null, 'ok'],
      ['http-500', 'ok'],
    ],
  )
})

test('prints a Markdown table', () => {
  const command = ['--markdown', '-f', 'stall', '--max', '300ms', '--', process.execPath, agent]
  const stuck = hangup(command, { GIVE_UP_MS: '3000', QUIT: '7' })
  assert.equal(stuck.status, 1)
  const [head, line, healthy, stall, ...rest] = stuck.stdout.split('\n')
  assert.equal(head, '| Fault | Outcome | Time | What happened |')
  assert.equal(line, '| --- | --- | ---: | --- |')
  assert.match(healthy!, /^\| healthy \| ok \| [\d.]+ m?s \| nothing broken \|$/)
  assert.match(
    stall!,
    /^\| `stall` \| \*\*STUCK\*\* \| [\d.]+ m?s \| server never responds, exit code 7 \|$/,
  )
  assert.deepEqual(rest, [''])

  const missed = hangup(command, { CALLS: '0' })
  assert.equal(missed.status, 2)
  assert.match(missed.stdout, /\| healthy \| missed \| {2}\| nothing broken \|\n$/)
  assert.match(missed.stderr, /never called tools\/call/)
})

test('shows how the command ended when the call broke', () => {
  const script =
    'fetch(process.argv[1],{method:"POST",body:JSON.stringify({id:1,method:"tools/call"})}).then(r=>process.exit(r.ok?0:7))'
  const { status, stdout } = hangup([
    '-f',
    'http-500',
    '--',
    process.execPath,
    '-e',
    script,
    '{url}',
  ])
  assert.equal(status, 0)
  assert.match(stdout, /server fails with a 500, exit code 7$/m)
})

test('fails when the command crashed only if asked', () => {
  const command = ['-f', 'http-500', '--max', '60s', '--', process.execPath, agent]
  const usual = hangup(command, { QUIT: '7' })
  assert.equal(usual.status, 0)
  assert.doesNotMatch(usual.stdout, /Crashed/)
  const strict = hangup(['--fail-on-crash', ...command], { QUIT: '7' })
  assert.equal(strict.status, 1)
  assert.match(strict.stdout, /Never stuck for more than 60\.0 s\.\n {2}Crashed in 1 of 1\.\n\n$/)
  assert.equal(hangup(['--fail-on-crash', ...command]).status, 0)
})

test('explains why it could not test', () => {
  const missed = hangup(['--', process.execPath, agent], { CALLS: '0' })
  assert.equal(missed.status, 2)
  assert.match(
    missed.stderr,
    /your command never called tools\/call on \$HANGUP_URL\. Your agent has to/,
  )

  const json = hangup(['--json', '--', process.execPath, agent], { CALLS: '0' })
  assert.equal(json.status, 2)
  assert.equal(JSON.parse(json.stdout)[0].outcome, 'missed')
  assert.match(json.stderr, /your command never called tools\/call/)

  const failed = hangup(['--', process.execPath, '-e', 'console.error("no key"); process.exit(4)'])
  assert.equal(failed.status, 2)
  assert.match(failed.stderr, /failed with exit code 4\.\n\n {4}no key/)
})

test('explains wrong options', () => {
  for (const [args, message] of [
    [['-f', 'nope', '--', 'x'], /There is no fault "nope"\. Choose from end, /],
    [['--max', 'soon', '--', 'x'], /--max must be a time/],
    [['--jobs', '1.5', '--', 'x'], /--jobs must be a whole number, at least 1/],
    [['--times', '0', '--', 'x'], /--times must be a whole number, at least 1/],
    [['-t', 'localhost:3000', '--', 'x'], /--target must be an http or https address/],
    [['node', 'agent.js'], /Put your command after "--", as in: hangup -- node agent\.js/],
    [['serve', '--port', '70000'], /--port must be a whole number from 0 to 65535/],
    [['serve', '-f', 'end', '-f', 'cut'], /serve takes one --fault/],
    [['serve', '--', 'x'], /serve does not run a command/],
    [['--json', '--markdown', '--', 'x'], /either --json or --markdown/],
    [['--nope'], /Unknown option/],
    [['--', 'hangup-no-such-command'], /There is no command/],
  ] as const) {
    const { status, stderr } = hangup([...args])
    assert.equal(status, 2, args.join(' '))
    assert.match(stderr, message)
  }
})

test('prints its help and version', () => {
  const { status, stdout } = hangup(['--help'])
  assert.equal(status, 0)
  for (const name of faultNames) assert.match(stdout, new RegExp(`^ {4}${name} +\\w`, 'm'))
  assert.match(hangup(['--version']).stdout, /^\d+\.\d+\.\d+\n$/)
  assert.equal(hangup([]).status, 2)
})

test('serve breaks the calls of an agent it did not start', async (t) => {
  const serve = spawn(process.execPath, [cli, 'serve', '-f', 'stall', '--port', '0'], { env })
  t.after(() => serve.kill('SIGKILL'))
  let output = ''
  serve.stdout.on('data', (chunk) => (output += chunk))
  while (!/http:\S+/.test(output)) await once(serve.stdout, 'data')

  const HANGUP_URL = /http:\S+/.exec(output)![0]
  await once(
    spawn(process.execPath, [agent], { env: { ...env, HANGUP_URL, GIVE_UP_MS: '3000' } }),
    'exit',
  )
  while (!output.includes('gave up')) await once(serve.stdout, 'data')
  assert.match(output, /tools\/call broken\n.*your agent gave up after \d/)

  const port = /:(\d+)\/mcp/.exec(HANGUP_URL)![1]!
  const second = hangup(['serve', '--port', port])
  assert.equal(second.status, 2)
  assert.match(second.stderr, new RegExp(`Port ${port} is in use`))

  serve.kill('SIGTERM')
  const [code] = await once(serve, 'exit')
  // Windows has no signals, and ends the process at once.
  if (process.platform !== 'win32') assert.equal(code, 0)
})

for (const [how, stop] of [
  ['the terminal is closed', (child: ChildProcess) => child.kill('SIGHUP')],
  ['Ctrl+C is pressed', (child: ChildProcess) => child.kill('SIGINT')],
  ['nobody reads its output', (child: ChildProcess) => child.stdout?.destroy()],
] as const) {
  test(`leaves nothing running when ${how}`, { skip: process.platform === 'win32' }, async () => {
    const script = `
      console.error(process.pid)
      const call = () => fetch(process.env.HANGUP_URL, { method: 'POST', body: JSON.stringify({ id: 1, method: 'tools/call' }) })
      call().then((r) => r.text()).then((t) => t.includes('result') ? 0 : setInterval(() => {}, 1000))
      require('node:fs').appendFileSync(process.argv[1], process.pid + '\\n')`
    const directory = mkdtempSync(join(tmpdir(), 'hangup-'))
    const list = join(directory, 'pids')
    const command = [process.execPath, '-e', script, list]
    const faults = ['-f', 'http-500', '-f', 'end']
    const child = spawn(process.execPath, [cli, ...faults, '--', ...command], { env })
    child.stdout.resume()
    const pids = () => (existsSync(list) ? readFileSync(list, 'utf8').trim().split('\n') : [])
    while (pids().length < 3) await sleep(20)
    stop(child)
    // It only finds out that nobody reads when it has something to print.
    if (how === 'nobody reads its output') process.kill(Number(pids()[1]))
    await once(child, 'exit')
    for (const pid of pids()) {
      assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' }, `${pid} is running`)
    }
    rmSync(directory, { recursive: true })
  })
}

test('durations', () => {
  assert.deepEqual(['500ms', '10s', '1.5m', '3', 'x', '-1s'].map(parseDuration), [
    500,
    10_000,
    90_000,
    3000,
    undefined,
    undefined,
  ])
  assert.deepEqual([34.4, 999, 999.6, 1000, 60_012].map(formatDuration), [
    '34 ms',
    '999 ms',
    '1.0 s',
    '1.0 s',
    '60.0 s',
  ])
})
