// The official TypeScript SDK, version 1: npm install @modelcontextprotocol/sdk
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const client = new Client({ name: 'example', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.HANGUP_URL)))

const result = await client.callTool({ name: 'echo', arguments: { text: 'hello' } })
console.log(result.content)
process.exit()
