import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { runFaults } from '../src/index.ts'
import type { RunOptions } from '../src/index.ts'

const agent = fileURLToPath(new URL('./agent.ts', import.meta.url))

const run = (env: Record<string, string>, options: Partial<RunOptions> = {}) => {
  const args = Object.entries(env).map(([name, value]) => `${name}=${value}`)
  return runFaults({ command: [process.execPath, agent, ...args], ...options })
}

const table = (results: Awaited<ReturnType<typeof run>>) =>
  results.map(({ fault, outcome, killed }) => [fault, outcome, killed])

// These tests must also pass on a slow machine, so they only compare times that are far apart.

test('measures how long the command takes after the call broke', async () => {
  const results = await run({ GIVE_UP_MS: '3000' }, { faults: ['http-500', 'stall'] })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ['http-500', 'ok', false],
    ['stall', 'ok', false],
  ])
  const stall = results[2]!
  // The agent starts counting a little before its call arrives.
  assert.ok(stall.ms >= 1500, `took ${stall.ms}`)
  assert.equal(stall.output, 'TimeoutError\n')
})

test('is stuck when it takes longer than the limit', async () => {
  const results = await run({ GIVE_UP_MS: '3000' }, { faults: ['stall'], max: 500 })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ['stall', 'stuck', false],
  ])
})

test('does not count what the command usually does after the call', async () => {
  const env = { THINK_MS: '3000', GIVE_UP_MS: '3000' }
  const [healthy, failed, stall] = await run(env, { faults: ['http-500', 'stall'] })
  assert.ok(healthy!.ms >= 3000, `the first run took ${healthy!.ms}`)
  assert.ok(failed!.ms < 2000, `the failed call took ${failed!.ms}`)
  assert.ok(stall!.ms >= 2000 && stall!.ms < 5000, `the stalled call took ${stall!.ms}`)
})

test('answers again after breaking the first calls', async () => {
  const [, result] = await run({ CALLS: '3' }, { faults: ['http-500'], times: 2 })
  assert.equal(result?.calls, 3)
  assert.match(result.output, /^hangup: .*\nhangup: .*\n\{"jsonrpc":.*\n$/)
})

test('kills a command that is still running when the wait is over', async () => {
  const results = await run({ GIVE_UP_MS: '60000' }, { faults: ['silent'], max: 100, wait: 4000 })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ['silent', 'stuck', true],
  ])
  assert.ok(results[1]!.ms >= 3000 && results[1]!.ms < 8000, `took ${results[1]!.ms}`)
})

test('keeps the order of the faults and reports each one as it ends', async () => {
  const seen: unknown[] = []
  const results = await run(
    { GIVE_UP_MS: '3000' },
    { faults: ['stall', 'http-500'], onResult: ({ fault }) => seen.push(fault) },
  )
  assert.deepEqual(
    results.map(({ fault }) => fault),
    [null, 'stall', 'http-500'],
  )
  assert.deepEqual(seen, [null, 'http-500', 'stall'])
})

test('stops after the first run when the command fails, hangs or never calls', async () => {
  const [failed, ...rest] = await run({ EXIT: '3' })
  assert.deepEqual([failed?.outcome, failed?.exitCode, rest.length], ['ok', 3, 0])

  const [silent, ...others] = await run({ CALLS: '0' })
  assert.deepEqual([silent?.outcome, others.length], ['missed', 0])

  const [hung, ...more] = await run({ STAY: '1' }, { wait: 4000, max: 100 })
  assert.deepEqual([hung?.killed, hung?.exitCode, more.length], [true, null, 0])
})

test('puts the address in the arguments', async () => {
  const script =
    'fetch(process.argv[1],{method:"POST",body:JSON.stringify({id:1,method:"tools/call"})})'
  const [healthy] = await runFaults({
    command: [process.execPath, '-e', script, '{url}'],
    faults: [],
  })
  assert.deepEqual([healthy?.outcome, healthy?.calls, healthy?.output], ['ok', 1, ''])
})

test('keeps the last lines and stops what the command left behind', async () => {
  const script = `
    require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
    fetch(process.env.HANGUP_URL, { method: 'POST', body: JSON.stringify({ id: 1, method: 'tools/call' }) })
      .then(() => process.stdout.write('x'.repeat(9000) + 'end', () => process.exit()))`
  const startedAt = performance.now()
  const [healthy] = await runFaults({ command: [process.execPath, '-e', script], faults: [] })
  assert.ok(healthy?.output.endsWith('xend'))
  assert.ok(performance.now() - startedAt < 15_000)
})

test('fails when the command does not exist', async () => {
  await assert.rejects(
    runFaults({ command: ['hangup-no-such-command'] }),
    /There is no command "hangup-no-such-command"/,
  )
})

test('stops when it is aborted', async () => {
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 700)
  const startedAt = performance.now()
  await run({ GIVE_UP_MS: '60000' }, { faults: ['stall', 'silent'], jobs: 1, signal: abort.signal })
  assert.ok(performance.now() - startedAt < 15_000)
})
