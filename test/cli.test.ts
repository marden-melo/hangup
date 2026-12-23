import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { formatDuration, parseDuration } from '../src/format.ts'
import { faultNames } from '../src/index.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const agent = fileURLToPath(new URL('./agent.ts', import.meta.url))
const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, GIVE_UP_MS: '3000' }

const hangup = (args: string[], extra = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...env, ...extra },
  })
  return { status, stdout, stderr }
}

test('prints a table and fails when the agent was stuck', () => {
  const args = ['-f', 'stall', '--max', '300ms', '--', process.execPath, agent]
  const { status, stdout } = hangup(args)
  assert.equal(status, 1)
  assert.match(stdout, /^ {2}healthy {3}ok +[\d.]+ m?s {3}nothing broken$/m)
  assert.match(stdout, /^ {2}stall {5}STUCK +[\d.]+ m?s {3}server never responds$/m)
  assert.match(stdout, /Stuck for more than 300 ms in 1 of 1 fault\./)
})

test('passes when the agent was never stuck', () => {
  const { status, stdout } = hangup(['-f', 'http-500', '--', process.execPath, agent])
  assert.equal(status, 0)
  assert.match(stdout, /^ {2}http-500 {2}ok +[\d.]+ m?s {3}server fails with a 500$/m)
  assert.match(stdout, /Never stuck for more than 10\.0 s\./)
})

test('prints JSON', () => {
  const { status, stdout } = hangup(['--json', '-f', 'http-500', '--', process.execPath, agent])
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

test('explains why it could not test', () => {
  const missed = hangup(['--', process.execPath, agent], { CALLS: '0' })
  assert.equal(missed.status, 2)
  assert.match(missed.stderr, /your command never called tools\/call on \$HANGUP_URL/)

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
  await once(spawn(process.execPath, [agent], { env: { ...env, HANGUP_URL } }), 'exit')
  while (!output.includes('gave up')) await once(serve.stdout, 'data')
  assert.match(output, /tools\/call broken\n.*your agent gave up after \d/)

  serve.kill('SIGTERM')
  assert.deepEqual(await once(serve, 'exit'), [0, null])
})

test('durations', () => {
  assert.deepEqual(['500ms', '10s', '1.5m', '3', 'x', '-1s'].map(parseDuration), [
    500,
    10_000,
    90_000,
    3000,
    undefined,
    undefined,
  ])
  assert.deepEqual([34.4, 999, 1000, 60_012].map(formatDuration), [
    '34 ms',
    '999 ms',
    '1.0 s',
    '60.0 s',
  ])
})
