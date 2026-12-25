import { stripVTControlCharacters, styleText } from 'node:util'
import { faults } from './faults.ts'
import type { FaultName } from './faults.ts'
import type { Result } from './run.ts'

/** Reads `500ms`, `10s`, `2m` or a plain number of seconds as ms. */
export function parseDuration(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(text)
  if (!match) return undefined
  const unit = { ms: 1, s: 1000, m: 60_000 }[match[2] ?? 's'] ?? 1000
  return Number(match[1]) * unit
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** What the command printed, without the codes that could take over the terminal. */
export const plain = (text: string) => stripVTControlCharacters(text).replace(/[^\P{Cc}\t\n]/gu, '')

const pad = (text: string, width: number) =>
  text + ' '.repeat(Math.max(0, width - stripVTControlCharacters(text).length))

type Label = 'ok' | 'stuck' | 'missed' | 'running'

const labels: Record<Label, string> = {
  ok: styleText('green', 'ok'),
  stuck: styleText(['red', 'bold'], 'STUCK'),
  missed: styleText('yellow', 'missed'),
  running: styleText('dim', '...'),
}

function formatRow(fault: FaultName | null, label: Label, time: string, note = ''): string {
  const summary = styleText(
    'dim',
    (fault === null ? 'nothing broken' : faults[fault].summary) + note,
  )
  return `  ${pad(fault ?? 'healthy', 10)}${pad(labels[label], 8)}${time.padStart(9)}   ${summary}`
}

export function formatResult(result: Result): string {
  const { fault, outcome, ms, upTo, killed, exitCode, signal } = result
  const time = outcome === 'missed' ? '' : `${killed ? '> ' : ''}${formatDuration(ms)}`
  const ending = exitCode
    ? `, exit code ${exitCode}`
    : signal && !killed
      ? `, ${signal}`
      : upTo
        ? `, may have skipped some work and been stuck for up to ${formatDuration(upTo)}`
        : ''
  return formatRow(fault, outcome, time, ending)
}

/** A command that is still running. */
export function formatRunning(fault: FaultName | null, ms: number, max: number): string {
  const label = fault !== null && ms > max ? 'stuck' : 'running'
  return formatRow(fault, label, `${(ms / 1000).toFixed(1)} s`)
}

export function formatSummary(results: Result[], max: number): string {
  const broken = results.filter((result) => result.fault !== null)
  const stuck = broken.filter((result) => result.outcome === 'stuck').length
  const missed = broken.filter((result) => result.outcome === 'missed').length
  const lines = []

  if (stuck > 0) {
    lines.push(
      `Stuck for more than ${formatDuration(max)} in ${stuck} of ${broken.length} ${broken.length === 1 ? 'fault' : 'faults'}.`,
    )
  }
  if (missed > 0) lines.push(`Never made the call in ${missed} of ${broken.length}.`)
  if (lines.length === 0) lines.push(`Never stuck for more than ${formatDuration(max)}.`)
  return lines.map((line) => `  ${line}`).join('\n')
}
