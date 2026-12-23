import type { WriteStream } from 'node:tty'
import type { FaultName } from './faults.ts'
import { formatRunning } from './format.ts'

const MIN_COLUMNS = 80

/**
 * Prints the row of each command as it ends. In a terminal, the commands that
 * are still running stay below, with the time they are taking.
 */
export function startLiveRows(stream: WriteStream, max: number) {
  const running = new Map<FaultName | null, number>()
  let drawn = 0

  function draw(ended = ''): void {
    const live = stream.isTTY && stream.columns >= MIN_COLUMNS
    const rows = live
      ? [...running].map(
          ([fault, since]) =>
            `${formatRunning(fault, Math.max(0, performance.now() - since), max)}\n`,
        )
      : []
    const erase = drawn > 0 ? `\x1b[${drawn}A\x1b[J` : ''
    if (erase || ended || rows.length > 0) stream.write(erase + ended + rows.join(''))
    drawn = rows.length
  }
  const timer = setInterval(() => draw(), 100)

  return {
    /** The time of a broken call starts below zero, by what the command usually takes. */
    start: (fault: FaultName | null, usual = 0) => {
      running.set(fault, performance.now() + usual)
    },
    end: (fault: FaultName | null, row: string) => {
      running.delete(fault)
      draw(`${row}\n`)
    },
    stop: () => {
      clearInterval(timer)
      running.clear()
      draw()
    },
  }
}
