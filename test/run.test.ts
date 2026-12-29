import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runFaults } from '../src/index.ts'
import type { FaultName, RunOptions } from '../src/index.ts'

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
  assert.ok(stall.ms >= 500, `took ${stall.ms}`)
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
  // The agent starts counting before its call arrives, which takes a while on a busy machine.
  assert.ok(stall!.ms >= 500 && stall!.ms < 5000, `the stalled call took ${stall!.ms}`)
})

test('counts all of the time when the command gives up without its usual work', async () => {
  const work = { THINK_MS: '4000', GIVE_UP_MS: '2500' }
  const [failed, stopped, cancelled] = await Promise.all([
    run({ ...work, QUIT: '1' }, { faults: ['stall'], max: 1000 }),
    run({ ...work, QUIT: '0' }, { faults: ['stall'], max: 1000 }),
    run({ ...work, QUIT: '0', CANCEL_MS: '2500' }, { faults: ['end'], max: 1000 }),
  ])
  for (const [, result] of [failed, stopped, cancelled]) {
    assert.equal(result?.outcome, 'stuck', `${result?.fault} took ${result?.ms}`)
    assert.ok(result.ms > 1000 && result.ms < 8000, `${result.fault} took ${result.ms}`)
  }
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

test('waits for at least as long as the limit', async () => {
  const results = await run({ GIVE_UP_MS: '3000' }, { faults: ['stall'], max: 9000, wait: 500 })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ['stall', 'ok', false],
  ])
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

test(
  'does not wait for a daemon that the command left behind',
  { skip: process.platform === 'win32' },
  async () => {
    const script = `
      const { spawn } = require('node:child_process')
      const { pid } = spawn('sleep', ['20'], { detached: true, stdio: 'inherit' })
      console.log(pid)
      fetch(process.env.HANGUP_URL, { method: 'POST', body: JSON.stringify({ id: 1, method: 'tools/call' }) })
        .then(() => process.exit())`
    const code = `
      import { runFaults } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)}
      const [healthy] = await runFaults({ command: [process.execPath, '-e', ${JSON.stringify(script)}], faults: [] })
      console.log(healthy.output)`
    const startedAt = performance.now()
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--input-type=module',
      '-e',
      code,
    ])
    process.kill(Number(stdout))
    assert.ok(performance.now() - startedAt < 15_000)
  },
)

test(
  'knows the signal that ended the command',
  { skip: process.platform === 'win32' },
  async () => {
    const script = 'process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 1000)'
    const [healthy] = await runFaults({ command: [process.execPath, '-e', script], faults: [] })
    assert.deepEqual(
      [healthy?.killed, healthy?.exitCode, healthy?.signal],
      [false, null, 'SIGTERM'],
    )
  },
)

test('fails when there is no such fault', async () => {
  await assert.rejects(run({}, { faults: ['Silent' as FaultName] }), /There is no fault "Silent"/)
})

test('fails when the command does not exist', async () => {
  await assert.rejects(
    runFaults({ command: ['hangup-no-such-command'] }),
    /There is no command "hangup-no-such-command"/,
  )
})

test('fails when the target cannot be reached, even if the command hides it', async () => {
  const target = 'http://127.0.0.1:1/mcp'
  await assert.rejects(
    run({}, { target, faults: ['http-500'] }),
    /Could not reach http:\/\/127\.0\.0\.1:1/,
  )
})

test('tests a target that answers when the command tries again', async (t) => {
  let asked = 0
  const target = createServer((req, res) => {
    if (++asked === 1) req.socket.destroy()
    else res.end('{"jsonrpc":"2.0","id":1,"result":{}}')
  }).listen(0, '127.0.0.1')
  t.after(() => target.close())
  await once(target, 'listening')
  const url = `http://127.0.0.1:${(target.address() as AddressInfo).port}`
  const [healthy] = await run({ CALLS: '2' }, { target: url, faults: [] })
  assert.deepEqual([healthy?.outcome, healthy?.calls], ['ok', 2])
})

test('fails when the target stops answering after the first run', async (t) => {
  /** Answers this many calls, and then none, or all of them but the next one. */
  const startTarget = async (answers: number, recovers: boolean) => {
    let asked = 0
    const target = createServer((req, res) => {
      asked++
      if (asked <= answers || (recovers && asked > answers + 1)) {
        res.end('{"jsonrpc":"2.0","id":1,"result":{}}')
      } else req.socket.destroy()
    }).listen(0, '127.0.0.1')
    t.after(() => target.close())
    await once(target, 'listening')
    return `http://127.0.0.1:${(target.address() as AddressInfo).port}`
  }
  const options = { times: 1, faults: ['http-500'] as const, max: 60_000 }
  const seen: unknown[] = []
  await assert.rejects(
    run(
      { CALLS: '2' },
      {
        ...options,
        target: await startTarget(2, false),
        onResult: ({ fault }) => seen.push(fault),
      },
    ),
    /After http-500, .*Could not reach http:\/\/127\.0\.0\.1/,
  )
  assert.deepEqual(seen, [null])

  const target = await startTarget(3, true)
  const [, result] = await run({ CALLS: '3' }, { ...options, target })
  assert.deepEqual([result?.outcome, result?.calls], ['ok', 3])
})

test('fails when no command could run', async () => {
  for (const jobs of [0, NaN])
    await assert.rejects(run({}, { jobs, faults: ['http-500'] }), /jobs must be at least 1/)
})

test('stops when it is aborted', async () => {
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 1500)
  const startedAt = performance.now()
  const seen: unknown[] = []
  await assert.rejects(
    run(
      { GIVE_UP_MS: '60000' },
      { faults: ['stall'], signal: abort.signal, onResult: ({ fault }) => seen.push(fault) },
    ),
    { name: 'AbortError' },
  )
  assert.ok(!seen.includes('stall'))
  assert.ok(performance.now() - startedAt < 15_000)
})

test('repeats no fault, and accepts huge numbers', async () => {
  const faults: FaultName[] = ['http-500', 'http-500']
  const results = await run({}, { faults, jobs: 1e11, wait: 1e12 })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ['http-500', 'ok', false],
  ])
})

test('says when it cannot tell whether the command was stuck', async () => {
  // Nothing shows that it was waiting, and it skipped the end of its usual work.
  const script = `
    const work = fetch(process.env.HANGUP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo"}}',
    })
    work.then((r) => (r.ok ? r.json() : Promise.reject())).then(
      () => setTimeout(() => {}, 4000),
      () => setTimeout(() => {}, Number(process.argv[1])),
    )`
  const command = [process.execPath, '-e', script, '1500'] as const
  const [, unclear] = await runFaults({ command, faults: ['http-500'], max: 500 })
  assert.equal(unclear!.outcome, 'ok')
  assert.ok(unclear!.upTo! >= 1500, `up to ${unclear!.upTo}`)
  const [, clear] = await runFaults({ command, faults: ['http-500'], max: 60_000 })
  assert.equal(clear!.upTo, undefined)

  // Stuck for 6 s, without the usual 4 s of work: the difference alone hides it.
  const longer = [process.execPath, '-e', script, '6000'] as const
  const [, hidden] = await runFaults({ command: longer, faults: ['http-500'], max: 5500 })
  assert.equal(hidden!.outcome, 'ok')
  assert.ok(hidden!.upTo! >= 6000, `up to ${hidden!.upTo}`)
})

test('does not blame a fault for the time that commands wait for each other', async (t) => {
  // Like a model with a rate limit: it serves one command at a time.
  let last = Promise.resolve()
  const model = createServer((_, res) => {
    last = last.then(() => sleep(1500)).then(() => void res.end())
  }).listen(0, '127.0.0.1')
  t.after(() => model.close())
  await once(model, 'listening')
  const script = `
    fetch(process.env.HANGUP_URL, { method: 'POST', body: JSON.stringify({ id: 1, method: 'tools/call' }) })
      .then((r) => r.text(), () => {})
      .then(() => fetch(process.argv[1]))`
  const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`
  const results = await runFaults({
    command: [process.execPath, '-e', script, url],
    faults: ['http-500', 'reset', 'bad-json', 'cut'],
    max: 2500,
  })
  assert.deepEqual(
    results.map(({ outcome }) => outcome),
    ['ok', 'ok', 'ok', 'ok', 'ok'],
  )
})

test('runs again, alone, only what was not seen waiting', async () => {
  const started: unknown[] = []
  const seen = async (env: Record<string, string>, faults: FaultName[], jobs?: number) => {
    started.length = 0
    const onStart = (fault: unknown) => started.push(fault)
    const results = await run(env, { faults, jobs, max: 500, onStart })
    assert.deepEqual(
      results.map(({ outcome }) => outcome),
      ['ok', 'stuck', 'stuck'],
    )
    return started.length
  }
  const slow = { SLOW_MS: '3000' }
  assert.equal(await seen(slow, ['http-500', 'reset']), 5)
  assert.equal(await seen(slow, ['http-500', 'reset'], 1), 3)
  assert.equal(await seen({ GIVE_UP_MS: '3000', THINK_MS: '1000' }, ['stall', 'silent']), 3)
})

test('does not run again what it killed while the call was waiting', async () => {
  const started: unknown[] = []
  const faults: FaultName[] = ['silent', 'stall', 'keep-alive']
  const onStart = (fault: unknown) => started.push(fault)
  const results = await run({}, { faults, max: 500, wait: 4000, onStart })
  assert.deepEqual(table(results), [
    [null, 'ok', false],
    ...faults.map((name) => [name, 'stuck', true]),
  ])
  assert.equal(started.length, 4)
})

test('puts an address with $ in the arguments as it is', async () => {
  const target = 'http://127.0.0.1:9/mcp?k=a$$b$&c'
  const command = [process.execPath, '-p', 'process.argv[1]', '{url}'] as const
  const [healthy] = await runFaults({ command, target })
  assert.ok(healthy!.output.trim().endsWith('?k=a$$b$&c'), healthy!.output)
})
