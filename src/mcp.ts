/** The parts of JSON-RPC and MCP that Hangup reads or answers. */

import { version } from './version.ts'

export interface Message {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

/** From this version on there is no `initialize`: each request says which version it uses. */
export const CURRENT_VERSION = '2026-07-28'
/** The last one with `initialize`. */
export const LATEST_VERSION = '2025-11-25'
const VERSIONS = new Set([LATEST_VERSION, '2025-06-18', '2025-03-26'])
const SUPPORTED = [CURRENT_VERSION, ...VERSIONS]
const META = 'io.modelcontextprotocol/'

const echo = {
  name: 'echo',
  description: 'Returns the text it was given.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
  },
  // Without these, a client has to assume that the tool can destroy something, and may ask first.
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
}

export function isRequest(message: Message): boolean {
  return message.method !== undefined && message.id !== undefined && message.id !== null
}

/** Reads the messages of a request body, or undefined when it is not JSON-RPC. */
export function readMessages(body: string): Message[] | undefined {
  try {
    const parsed: unknown = JSON.parse(body)
    const messages = Array.isArray(parsed) ? parsed : [parsed]
    return messages.every((message) => typeof message === 'object' && message !== null)
      ? (messages as Message[])
      : undefined
  } catch {
    return undefined
  }
}

export interface Answer {
  /** The HTTP status, when the request came alone. */
  status: number
  message: object
}

/** The answer of the built-in server, which has one tool: `echo`. */
export function answer(request: Message): Answer {
  const { id, method, params } = request
  const meta = params?._meta as Record<string, unknown> | undefined
  const asked = meta?.[`${META}protocolVersion`]
  if (asked !== undefined) return answerCurrent(request, asked)
  const reply = (result: object) => ({ status: 200, message: { jsonrpc: '2.0', id, result } })

  switch (method) {
    case 'initialize': {
      const wanted = String(params?.protocolVersion)
      return reply({
        protocolVersion: VERSIONS.has(wanted) ? wanted : LATEST_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'hangup', version },
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: [echo] })
    case 'tools/call':
      return reply(callEcho(params))
    default:
      return { ...notFound(request), status: 200 }
  }
}

/** https://modelcontextprotocol.io/specification/2026-07-28/basic */
function answerCurrent(request: Message, asked: unknown): Answer {
  const { id, method, params } = request
  if (asked !== CURRENT_VERSION) {
    const data = { supported: SUPPORTED, requested: asked }
    const error = { code: -32022, message: `Unsupported protocol version: ${String(asked)}`, data }
    return { status: 400, message: { jsonrpc: '2.0', id, error } }
  }
  const reply = (result: object) => {
    const _meta = { [`${META}serverInfo`]: { name: 'hangup', version } }
    const message = { jsonrpc: '2.0', id, result: { ...result, resultType: 'complete', _meta } }
    return { status: 200, message }
  }
  // The client must ask again each time, or a fault in these methods would not be seen.
  const fresh = { ttlMs: 0, cacheScope: 'private' }

  switch (method) {
    case 'server/discover':
      return reply({
        supportedVersions: SUPPORTED,
        capabilities: { tools: {} },
        ...fresh,
      })
    case 'tools/list':
      return reply({ tools: [echo], ...fresh })
    case 'tools/call':
      return reply(callEcho(params))
    default:
      return notFound(request)
  }
}

function callEcho(params: Message['params']) {
  const input = params?.arguments as { text?: unknown } | undefined
  return { content: [{ type: 'text', text: String(input?.text ?? 'ok') }] }
}

function notFound({ id, method }: Message): Answer {
  const error = { code: -32601, message: `Method not found: ${method}` }
  return { status: 404, message: { jsonrpc: '2.0', id, error } }
}
