import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { AddressInfo } from 'node:net'
import { faults, toFaultName } from './faults.ts'
import type { FaultName } from './faults.ts'
import { answer, isRequest, readMessages } from './mcp.ts'
import type { Message } from './mcp.ts'

export type HangupEvent =
  /** A matching call was answered as usual. */
  | { type: 'answered'; id: Message['id']; method: string }
  /** A matching call was broken. `call` counts them, starting at 1. */
  | { type: 'broken'; id: Message['id']; method: string; call: number }
  /**
   * The client stopped waiting for a broken call, `ms` after it was broken. It either
   * cancelled the call or closed a connection that the fault keeps open.
   */
  | { type: 'gave-up'; id: Message['id']; ms: number; cancelled: boolean; call: number }
  /** The target gave no valid answer to the client's messages, so Hangup answered with a 502. */
  | { type: 'unreachable'; methods: string[]; error: string }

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
  /**
   * The address of this computer to listen on. Anyone who can reach it can use the server, and your
   * `target` through it. Default: `127.0.0.1`, which only this computer reaches.
   */
  listen?: string | undefined
  /**
   * Another name that the client uses for this computer, such as `host.docker.internal` inside a
   * container. It goes in the address, and requests to it are accepted.
   */
  host?: string | undefined
  onEvent?: ((event: HangupEvent) => void) | undefined
}

export interface Hangup {
  /** The address to give to your client. */
  url: string
  /** Changes how the next calls are broken. Undefined answers them. */
  setFault: (fault: FaultName | undefined) => void
  close: () => Promise<void>
}

interface BrokenCall {
  id: Message['id']
  /** Every client counts its calls from the start, so the id alone is not enough. */
  session: unknown
  at: number
  call: number
}

const LOCAL_HOST = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/

/** Starts an MCP server, or a proxy in front of yours, that breaks calls on purpose. */
export async function startHangup(options: HangupOptions = {}): Promise<Hangup> {
  const { method = 'tools/call', times = Infinity, onEvent } = options
  const target = options.target === undefined ? undefined : new URL(options.target)
  if (target && !/^https?:$/.test(target.protocol)) {
    throw new Error('The target must be an http or https address.')
  }
  const { listen = '127.0.0.1' } = options
  if (!isIP(listen)) throw new Error('The address to listen on must be an IP, such as 127.0.0.1.')
  if (options.host !== undefined && !/^[\w.-]+$/.test(options.host)) {
    throw new Error('The host must be only a name, such as host.docker.internal.')
  }
  // An IPv6 address can be written in many ways, and clients send the short one.
  const address = isIP(listen) === 6 ? shortIPv6(listen) : listen
  const everywhere = listen === '0.0.0.0' || listen === '::'
  const name = options.host?.toLowerCase() ?? (everywhere ? '127.0.0.1' : address)
  const names = everywhere ? [name] : [name, address]
  let fault = options.fault && toFaultName(options.fault)
  let calls = 0
  const waiting = new Set<BrokenCall>()

  function giveUp(call: BrokenCall | undefined, cancelled: boolean): void {
    if (!call || !waiting.delete(call)) return
    const ms = performance.now() - call.at
    onEvent?.({ type: 'gave-up', id: call.id, ms, cancelled, call: call.call })
  }

  function handle(req: IncomingMessage, res: ServerResponse, body: Buffer): void {
    const messages = req.method === 'POST' ? readMessages(body.toString()) : []
    const session = req.headers['mcp-session-id']

    for (const message of messages ?? []) {
      if (message.method === 'notifications/cancelled') {
        const id = message.params?.requestId
        // A new client counts from the start again, so an older call may have the same id.
        const call = [...waiting].findLast((call) => call.id === id && call.session === session)
        giveUp(call, true)
      }
    }

    const call = messages?.find((message) => isRequest(message) && message.method === method)
    if (call) {
      if (fault && calls < times) {
        const brokenCall = { id: call.id, session, at: performance.now(), call: ++calls }
        waiting.add(brokenCall)
        onEvent?.({ type: 'broken', id: call.id, method, call: calls })
        allowWebApp(req, res)
        faults[fault].apply(res, call.id)
        if (faults[fault].holds) {
          res.on('close', () => {
            if (server.listening) giveUp(brokenCall, false)
          })
        }
        return
      }
      onEvent?.({ type: 'answered', id: call.id, method })
    }

    if (target) {
      const methods = (messages ?? []).flatMap((message) => message.method ?? [])
      forward(req, res, body, target, (error) => {
        if (methods.length > 0) onEvent?.({ type: 'unreachable', methods, error })
        sendJson(res, 502, { error })
      })
      return
    }
    allowWebApp(req, res)
    if (messages) respond(req, res, messages, body.toString().trimStart().startsWith('['))
    else sendJson(res, 400, { error: 'The body is not JSON-RPC.' })
  }

  const server = createServer((req, res) => {
    // A website open in your browser must not reach your server through this one.
    const { host = '', origin = 'localhost' } = req.headers
    // An image or a link in it sends no origin, but the browser says where it comes from.
    const hidden = !req.headers.origin && req.headers['sec-fetch-site'] === 'cross-site'
    const known = LOCAL_HOST.test(host) || names.includes(host.toLowerCase().replace(/:\d+$/, ''))
    if (hidden || !known || !LOCAL_HOST.test(origin)) {
      sendJson(res, 403, { error: 'Hangup only answers local requests.' })
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handle(req, res, Buffer.concat(chunks)))
    req.on('error', () => res.destroy())
  })

  server.listen(options.port ?? 0, listen)
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo

  return {
    url: `http://${name}:${port}${target?.pathname ?? '/mcp'}${target?.search ?? ''}`,
    setFault(next) {
      fault = next && toFaultName(next)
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

/** Lets a web app that runs on this machine read what Hangup itself answers. */
function allowWebApp(req: IncomingMessage, res: ServerResponse): void {
  const { origin } = req.headers
  if (origin === undefined) return
  res.setHeader('access-control-allow-origin', origin)
  res.setHeader('access-control-allow-credentials', 'true')
  res.setHeader('vary', 'origin')
}

function respond(
  req: IncomingMessage,
  res: ServerResponse,
  messages: Message[],
  batch: boolean,
): void {
  if (req.method === 'OPTIONS') {
    res.setHeader('access-control-allow-methods', 'POST')
    res.setHeader(
      'access-control-allow-headers',
      req.headers['access-control-request-headers'] ?? 'content-type',
    )
    res.writeHead(204).end()
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end()
    return
  }
  const answers = messages.filter(isRequest).map(answer)
  if (answers.length === 0) res.writeHead(202).end()
  else if (batch) {
    const list = answers.map(({ message }) => message)
    sendJson(res, 200, list)
  } else sendJson(res, answers[0]!.status, answers[0]!.message)
}

/** `fail` answers when the target does not. */
function forward(
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  target: URL,
  fail: (error: string) => void,
): void {
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest
  const headers = { ...req.headers, host: target.host }
  const upstream = send(target, { method: req.method, path: req.url, headers }, (answered) => {
    const { statusCode: status = 0 } = answered
    if (status < 200 || status > 999) {
      answered.resume()
      fail(`${target.origin} answered with the invalid status ${status}.`)
      return
    }
    const { location } = answered.headers
    if (location) answered.headers.location = throughHangup(location, target)
    res.writeHead(status, answered.headers)
    // A stream may stay quiet for a long time, and the client is waiting to know that it is open.
    res.flushHeaders()
    answered.pipe(res)
    answered.on('error', () => res.destroy())
  })
  upstream.on('error', (error) => {
    // The client left, and that closed the connection to the target.
    if (res.closed) return
    if (res.headersSent) res.destroy()
    else fail(`Could not reach ${target.origin}: ${error.message}`)
  })
  res.on('close', () => upstream.destroy())
  upstream.end(body)
}

function shortIPv6(address: string): string {
  // An address with a zone, such as fe80::1%eth0, has no place in a URL.
  return URL.parse(`http://[${address}]`)?.hostname ?? `[${address}]`
}

/** A redirect to the target itself has to come back through Hangup. */
function throughHangup(location: string, target: URL): string {
  const url = URL.parse(location)
  return url?.origin === target.origin ? url.pathname + url.search + url.hash : location
}
