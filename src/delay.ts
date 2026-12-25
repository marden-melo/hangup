/** A broken call that the client stopped waiting for. Times are in ms since the first broken call. */
export interface Wait {
  from: number
  to: number
  /** The client said so. Otherwise it only closed the connection. */
  cancelled: boolean
}

// A command closes its connections as it ends, so one that closes this late says nothing.
export const ENDING_MS = 500

/** The usual work never takes exactly the same time. Ending this close to it means that it was done. */
const NEARLY = 0.8

/** The waits that the client itself ended, and not the end of the command. */
export const seenWaits = (waits: readonly Wait[], took: number) =>
  waits.filter((wait) => wait.cancelled || wait.to < took - ENDING_MS)

/**
 * How long a broken call delayed a command that ended `took` ms after it, when it
 * usually takes `usual` from there. An agent that carries on after an error, by
 * asking its model for example, is not stuck while it does that.
 */
export function delay(run: {
  took: number
  usual: number
  failed: boolean
  waits: readonly Wait[]
}): number {
  const { took, usual, failed, waits } = run
  // It gave up without its usual work, which can't be told apart from being stuck.
  if (failed) return took
  const seen = seenWaits(waits, took)
  // Still waiting at the end, and it ended much sooner than usual: it was waiting, not working.
  // An agent can also give up on a call without closing its connection, and then do its work.
  if (seen.length < waits.length && took <= usual * NEARLY) return covered(waits)
  return Math.max(took - usual, covered(seen))
}

/** The time covered by the waits, counting once the parts in which they overlap. */
export function covered(waits: readonly Wait[]): number {
  let total = 0
  let end = 0
  for (const { from, to } of waits.toSorted((a, b) => a.from - b.from)) {
    total += Math.max(0, to - Math.max(from, end))
    end = Math.max(end, to)
  }
  return total
}
