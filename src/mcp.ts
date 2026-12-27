/** The parts of JSON-RPC and MCP that Hangup reads or answers. */

import { version } from './version.ts'

export interface Message {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export const LATEST_VERSION = '2025-11-25'
const VERSIONS = new Set([LATEST_VERSION, '2025-06-18', '2025-03-26'])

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

/** The answer of the built-in server, which has one tool: `echo`. */
export function answer({ id, method, params }: Message): object {
  const reply = (result: object) => ({ jsonrpc: '2.0', id, result })

  switch (method) {
    case 'initialize': {
      const asked = String(params?.protocolVersion)
      return reply({
        protocolVersion: VERSIONS.has(asked) ? asked : LATEST_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'hangup', version },
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: [echo] })
    case 'tools/call': {
      const input = params?.arguments as { text?: unknown } | undefined
      return reply({ content: [{ type: 'text', text: String(input?.text ?? 'ok') }] })
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }
}
