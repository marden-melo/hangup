import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { AddressInfo } from 'node:net'
import { faults } from './faults.ts'
import type { FaultName } from './faults.ts'
import { answer, isRequest, readMessages } from './mcp.ts'
import type { Message } from './mcp.ts'

export type HangupEvent =
  /** A matching call was answered as usual. */
  | { type: 'answered'; id: Message['id']; method: string }
  /** A matching call was broken. `call` counts them, starting at 1. */
  | { type: 'broken'; id: Message['id']; method: string; call: number }
  /** The client stopped waiting for a broken call, `ms` after it was broken. */
  | { type: 'gave-up'; id: Message['id']; ms: number }

export interface HangupOptions {
  /** How to break the calls. Without it every call is answered. */
  fault?: FaultName | undefined
  /** The MCP method to break. Default: `tools/call`. */
  method?: string | undefined
  /** Break only this many calls and answer the next ones. Default: break them all. */
  times?: number | undefined
  /** Your MCP server. Without it a small built-in server answers. */
  target?: string | URL | undefined
  /** Default: any free port. */
  port?: number | undefined
  onEvent?: ((event: HangupEvent) => void) | undefined
}

export interface Hangup {
  /** The address to give to your client. */
  url: string
  /** Changes how the next calls are broken. Undefined answers them. */
  setFault: (fault: FaultName | undefined) => void
  close: () => Promise<void>
}

const LOCAL_HOST = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost)(?::\d+)?$/

/** Starts an MCP server, or a proxy in front of yours, that breaks calls on purpose. */
export async function startHangup(options: HangupOptions = {}): Promise<Hangup> {
  const { method = 'tools/call', times = Infinity, onEvent } = options
  const target = options.target === undefined ? undefined : new URL(options.target)
  let fault = options.fault
  let calls = 0
  const broken = new Map<Message['id'], number>()

  function giveUp(id: Message['id']): void {
    const at = broken.get(id)
    if (at === undefined) return
    broken.delete(id)
    onEvent?.({ type: 'gave-up', id, ms: performance.now() - at })
  }

  function handle(req: IncomingMessage, res: ServerResponse, body: Buffer): void {
    const messages = req.method === 'POST' ? readMessages(body.toString()) : []

    for (const message of messages ?? []) {
      if (message.method === 'notifications/cancelled') {
        giveUp(message.params?.requestId as Message['id'])
      }
    }

    const call = messages?.find((message) => isRequest(message) && message.method === method)
    if (call) {
      if (fault && calls < times) {
        broken.set(call.id, performance.now())
        onEvent?.({ type: 'broken', id: call.id, method, call: ++calls })
        faults[fault].apply(res, call.id)
        if (faults[fault].holds) {
          res.on('close', () => {
            if (server.listening) giveUp(call.id)
          })
        }
        return
      }
      onEvent?.({ type: 'answered', id: call.id, method })
    }

    if (target) forward(req, res, body, target)
    else if (messages) respond(req, res, messages)
    else sendJson(res, 400, { error: 'The body is not JSON-RPC.' })
  }

  const server = createServer((req, res) => {
    // A website open in your browser must not reach your server through this one.
    const { host = '', origin = 'localhost' } = req.headers
    if (!LOCAL_HOST.test(host) || !LOCAL_HOST.test(origin)) {
      sendJson(res, 403, { error: 'Hangup only answers local requests.' })
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handle(req, res, Buffer.concat(chunks)))
    req.on('error', () => res.destroy())
  })

  server.listen(options.port ?? 0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}${target?.pathname ?? '/mcp'}${target?.search ?? ''}`,
    setFault(next) {
      fault = next
    },
    async close() {
      if (!server.listening) return
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    },
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function respond(req: IncomingMessage, res: ServerResponse, messages: Message[]): void {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end()
    return
  }
  const answers = messages.filter(isRequest).map(answer)
  if (answers.length === 0) res.writeHead(202).end()
  else sendJson(res, 200, messages.length === 1 ? answers[0] : answers)
}

function forward(req: IncomingMessage, res: ServerResponse, body: Buffer, target: URL): void {
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest
  const headers = { ...req.headers, host: target.host }
  const upstream = send(target, { method: req.method, path: req.url, headers }, (answered) => {
    res.writeHead(answered.statusCode ?? 502, answered.headers)
    answered.pipe(res)
    answered.on('error', () => res.destroy())
  })
  upstream.on('error', (error) => {
    if (res.headersSent) res.destroy()
    else sendJson(res, 502, { error: `Could not reach ${target.origin}: ${error.message}` })
  })
  res.on('close', () => upstream.destroy())
  upstream.end(body)
}
