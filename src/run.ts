import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { covered, delay, ENDING_MS, seenWaits } from './delay.ts'
import type { Wait } from './delay.ts'
import { faultNames, faults, toFaultName } from './faults.ts'
import type { FaultName } from './faults.ts'
import { startHangup } from './server.ts'

export interface RunOptions {
  /** The program and its arguments. `{url}` becomes the address to connect to. */
  command: readonly [string, ...string[]]
  /** Default: every fault. */
  faults?: readonly FaultName[] | undefined
  /** The MCP method to break. Default: `tools/call`. */
  method?: string | undefined
  /** Break only this many calls and answer the next ones. Default: break them all. */
  times?: number | undefined
  /** Your MCP server. Without it a small built-in server answers. */
  target?: string | URL | undefined
  /** The address of this computer to listen on. Default: `127.0.0.1`. See `HangupOptions`. */
  listen?: string | undefined
  /** Another name of this computer, for a command in a container. See `HangupOptions`. */
  host?: string | undefined
  /** A command that a fault delays for longer than this, in ms, is stuck. Default: 10 s. */
  max?: number | undefined
  /** How long to keep measuring a stuck command, in ms, before killing it. At least `max`. Default: 70 s. */
  wait?: number | undefined
  /** How many commands run at the same time. Default: all of them. With 1, none runs again. */
  jobs?: number | undefined
  onStart?: ((fault: FaultName | null) => void) | undefined
  /** The first call was broken. `usual` is what the command takes from there when nothing is. */
  onBroken?: ((fault: FaultName, usual: number) => void) | undefined
  onResult?: ((result: Result) => void) | undefined
  /** Aborting it kills the commands that are still running, and `runFaults` rejects. */
  signal?: AbortSignal | undefined
}

export interface Result {
  /** Null for the first run, in which nothing is broken. */
  fault: FaultName | null
  /** `missed` means the command never made the call that had to be broken. */
  outcome: 'ok' | 'stuck' | 'missed'
  /**
   * How long the fault delayed the command: the time from the first broken call to the end,
   * minus the time the first run took from the same call. A command that failed skipped that
   * work, so nothing is subtracted. In the first run, the whole command.
   */
  ms: number
  /** The command was still running when the wait was over, so the real delay is longer than `ms`. */
  killed: boolean
  /**
   * Set when the command ended well, but not in its usual time, and nothing showed that it let go
   * of the call. It may have skipped some of its work and been stuck instead. The delay is
   * somewhere up to this, in ms.
   */
  upTo?: number
  /** How many times the command made the call. */
  calls: number
  /** Null when a signal ended the command. */
  exitCode: number | null
  signal: NodeJS.Signals | null
  /** What the command printed. */
  output: string
}

export const DEFAULT_MAX = 10_000
export const DEFAULT_WAIT = 70_000
const MAX_OUTPUT = 20_000
// Node runs a longer timer at once.
const MAX_TIMER = 2 ** 31 - 1

/**
 * Runs the command once with nothing broken and then once per fault.
 * Stops after the first run if the command failed or never made the call, and rejects if
 * the target could not be reached in it, or by the calls that a fault did not break.
 *
 * Commands that run at the same time can slow each other down, by waiting in line for the same
 * model for example. One that only looks stuck by its total time runs again, alone, and that
 * result is the one that counts.
 */
export async function runFaults(options: RunOptions): Promise<Result[]> {
  const { signal, onResult } = options
  if (options.jobs !== undefined && !(options.jobs >= 1)) {
    throw new Error('jobs must be at least 1.')
  }
  const chosen = [...new Set((options.faults ?? faultNames).map(toFaultName))]
  const { result: healthy, usual } = await runOnce(options, null)
  signal?.throwIfAborted()
  onResult?.(healthy)
  if (healthy.outcome !== 'ok' || healthy.exitCode !== 0) return [healthy]

  const queue = [...chosen]
  const results = new Map<FaultName, Result>()
  const jobs = Math.min(options.jobs ?? Infinity, chosen.length)
  const again: FaultName[] = []
  let failure: Error | undefined

  async function work(): Promise<void> {
    for (let fault = queue.shift(); fault && !signal?.aborted && !failure; fault = queue.shift()) {
      // The commands that are already running end first.
      const run = await runOnce(options, fault, usual).catch((error: Error) => {
        failure ??= error
      })
      if (signal?.aborted || !run) return
      const { result, seenStuck } = run
      if (jobs > 1 && result.outcome === 'stuck' && !seenStuck) again.push(fault)
      else finish(fault, result)
    }
  }
  function finish(fault: FaultName, result: Result): void {
    results.set(fault, result)
    onResult?.(result)
  }
  await Promise.all(Array.from({ length: jobs }, work))
  signal?.throwIfAborted()
  if (failure) throw failure
  for (const fault of again) {
    signal?.throwIfAborted()
    const { result } = await runOnce(options, fault, usual)
    signal?.throwIfAborted()
    finish(fault, result)
  }
  signal?.throwIfAborted()

  return [healthy, ...chosen.flatMap((fault) => results.get(fault) ?? [])]
}

/** The commands that are still running. They must not outlive this process. */
const running = new Set<ChildProcess>()
const killRunning = () => running.forEach(killTree)
/** The default action of a signal ends this process without an `exit` event. */
const killAndStop = (signal: NodeJS.Signals) => {
  killRunning()
  process.kill(process.pid, signal)
}
const watched = new Set<NodeJS.Signals>()

function watchProcess(): void {
  process.on('exit', killRunning)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const) {
    // A program that handles the signal decides what to do, and stops us with `signal`.
    if (process.listenerCount(signal) > 0) continue
    watched.add(signal)
    process.once(signal, killAndStop)
  }
}

function unwatchProcess(): void {
  process.off('exit', killRunning)
  for (const signal of watched) process.off(signal, killAndStop)
  watched.clear()
}

/** `usual` is what the command takes after the call when nothing is broken. */
async function runOnce(
  options: RunOptions,
  fault: FaultName | null,
  usual = 0,
): Promise<{ result: Result; usual: number; seenStuck: boolean }> {
  const { command, max = DEFAULT_MAX, signal } = options
  const wait = Math.max(max, options.wait ?? DEFAULT_WAIT)
  const waits: Wait[] = []
  /** When each broken call that is still waiting began. */
  const open = new Map<number, number>()
  let calls = 0
  /** The calls that were not broken. */
  let passed = 0
  /** The calls that did not get to the target, and why. */
  let lost = 0
  let unreachable: string | undefined
  let calledAt: number | undefined
  let killed = false
  /** The calls that were still waiting when the command was killed, which closes them. */
  let waitingAtKill: number[] = []
  let output = ''
  let timer: NodeJS.Timeout | undefined
  let child: ChildProcess | undefined

  const kill = () => {
    if (child) killTree(child)
  }
  const killAfter = (ms: number) => {
    clearTimeout(timer)
    timer = setTimeout(
      () => {
        killed = true
        waitingAtKill = [...open.values()]
        kill()
      },
      Math.min(ms, MAX_TIMER),
    )
  }

  const server = await startHangup({
    fault: fault ?? undefined,
    method: options.method,
    times: options.times,
    target: options.target,
    listen: options.listen,
    host: options.host,
    onEvent(event) {
      if (event.type === 'gave-up') {
        const to = performance.now() - calledAt!
        open.delete(event.call)
        waits.push({ from: to - event.ms, to, cancelled: event.cancelled })
        return
      }
      if (event.type === 'unreachable') {
        lost += event.methods.filter((name) => name === (options.method ?? 'tools/call')).length
        unreachable = event.error
        return
      }
      calls++
      if (event.type === 'answered') passed++
      const first = calledAt === undefined
      calledAt ??= performance.now()
      if (event.type === 'broken') open.set(event.call, performance.now() - calledAt)
      if (!first) return
      if (fault === null) return
      killAfter(usual + wait)
      options.onBroken?.(fault, usual)
    },
  })

  try {
    options.onStart?.(fault)
    const startedAt = performance.now()
    const [program, ...args] = command.map((part) => part.replaceAll('{url}', () => server.url))
    child = await start(program!, args, { ...process.env, HANGUP_URL: server.url })
    if (running.size === 0) watchProcess()
    running.add(child)
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', (text: string) => {
        output = (output + text).slice(-MAX_OUTPUT)
      })
    }
    killAfter(wait)
    signal?.addEventListener('abort', kill)
    if (signal?.aborted) kill()

    await exited(child)
    const endedAt = performance.now()
    clearTimeout(timer)
    // Whatever the command left behind would keep running forever.
    kill()
    // The last lines may still be on their way.
    await Promise.race([closed(child), sleep(500, undefined, { ref: false })])
    // Something that left the process group may hold them open, and this process with them.
    child.stdout?.destroy()
    child.stderr?.destroy()

    // The command may hide the error, and then nothing would be wrong with any fault.
    if (unreachable !== undefined && lost >= passed && (fault === null || passed > 0)) {
      if (fault === null) throw new Error(unreachable)
      throw new Error(`After ${fault}, no other call got an answer. ${unreachable}`)
    }

    const exitCode = killed ? null : child.exitCode
    const took = endedAt - (calledAt ?? startedAt)
    const waiting = killed ? waitingAtKill : [...open.values()]
    const held = fault !== null && faults[fault].holds === true && waiting.length > 0
    // Connections may close a little after the command ended, too late to be seen here.
    if (held) {
      for (const from of waiting) waits.push({ from, to: took, cancelled: false })
    }
    const ms =
      fault === null
        ? endedAt - startedAt
        : killed
          ? took - usual
          : delay({ took, usual, failed: exitCode !== 0, waits })
    const stuck = fault !== null && (killed || ms > max)
    const seen = seenWaits(waits, took)
    const letGo = waits.length > 0 && seen.length === waits.length
    // A command that took its usual time did its usual work.
    const unclear =
      fault !== null &&
      exitCode === 0 &&
      !stuck &&
      !letGo &&
      took > max &&
      Math.abs(took - usual) > ENDING_MS
    const outcome = calledAt === undefined ? 'missed' : stuck ? 'stuck' : 'ok'
    return {
      result: {
        fault,
        outcome,
        ms,
        ...(unclear && { upTo: took }),
        killed,
        calls,
        exitCode,
        signal: child.signalCode,
        output,
      },
      usual: took,
      // The client was seen waiting for the answer, so nothing else explains the time.
      seenStuck: covered(seen) > max || (killed && held),
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', kill)
    if (child) running.delete(child)
    if (running.size === 0) unwatchProcess()
    await server.close()
  }
}

async function start(program: string, args: string[], env: NodeJS.ProcessEnv) {
  const windows = process.platform === 'win32'
  const options: SpawnOptions = {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so that whatever it starts can be stopped with it.
    detached: !windows,
  }
  try {
    return await spawned(spawn(program, args, options))
  } catch (error) {
    // On Windows, commands such as npx are scripts that only the shell can run.
    // They are not found, or are refused as invalid when written as npx.cmd.
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'ENOENT' && !(windows && code === 'EINVAL')) throw error
    if (windows && (await onWindowsPath(program))) {
      // In quotes, npm.cmd would look for npm in the current folder instead of its own.
      const name = /^[\w.-]+$/.test(program) ? program : `"${program}"`
      const line = [name, ...args.map((arg) => `"${arg.replaceAll('"', '""')}"`)].join(' ')
      return spawned(spawn(line, { ...options, shell: true }))
    }
    throw new Error(`There is no command "${program}".`, { cause: error })
  }
}

async function spawned(child: ChildProcess): Promise<ChildProcess> {
  await once(child, 'spawn')
  return child
}

async function onWindowsPath(program: string): Promise<boolean> {
  const [code] = (await once(spawn('where', ['/q', program]), 'exit')) as [number | null]
  return code === 0
}

async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
}

function closed(child: ChildProcess): Promise<void> {
  const streams = [child.stdout, child.stderr]
  if (streams.every((stream) => stream?.closed)) return Promise.resolve()
  return new Promise((resolve) => child.on('close', () => resolve()))
}

/**
 * Stops the command and everything it started, even if the command itself has ended.
 * Windows can't find what a command started once it has ended.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    if (child.exitCode === null) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // Nothing is left.
  }
}
