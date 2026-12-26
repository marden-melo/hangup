import type { ServerResponse } from 'node:http'

export interface Fault {
  /** What happens to the call, in a few words. */
  summary: string
  /** The connection stays open, so only the client can close it. */
  holds?: boolean
  /** Breaks the call `id`, whose response would have been written to `res`. */
  apply: (res: ServerResponse, id: unknown) => void
}

// Long enough for the client to read the headers before the connection goes away.
const OPEN_MS = 20
const KEEP_ALIVE_MS = 1000

function openStream(res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  res.write(': hangup\n\n')
}

const all = {
  end: {
    summary: 'stream ends without an answer',
    apply(res) {
      openStream(res)
      setTimeout(() => res.end(), OPEN_MS)
    },
  },
  cut: {
    summary: 'connection drops mid-stream',
    apply(res) {
      openStream(res)
      setTimeout(() => res.destroy(), OPEN_MS)
    },
  },
  silent: {
    summary: 'stream stays open and says nothing',
    holds: true,
    apply: openStream,
  },
  'keep-alive': {
    summary: 'stream only sends keep-alive comments',
    holds: true,
    apply(res) {
      openStream(res)
      const timer = setInterval(() => res.write(': keep-alive\n\n'), KEEP_ALIVE_MS)
      res.on('close', () => clearInterval(timer))
    },
  },
  stall: {
    summary: 'server never responds',
    holds: true,
    apply() {},
  },
  reset: {
    summary: 'connection resets before an answer',
    apply(res) {
      res.socket?.resetAndDestroy()
    },
  },
  'http-500': {
    summary: 'server fails with a 500',
    apply(res) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('hangup: internal server error')
    },
  },
  'bad-json': {
    summary: 'answer is cut in half',
    apply(res, id) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [] } }).slice(0, -12))
    },
  },
  'wrong-id': {
    summary: 'answer is for another request',
    apply(res) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 'hangup', result: { content: [] } }))
    },
  },
} satisfies Record<string, Fault>

export type FaultName = keyof typeof all

export const faults: Record<FaultName, Fault> = all

export const faultNames = Object.keys(faults) as FaultName[]

export function toFaultName(name: string): FaultName {
  if (Object.hasOwn(faults, name)) return name as FaultName
  throw new Error(`There is no fault "${name}". Choose from ${faultNames.join(', ')}.`)
}
