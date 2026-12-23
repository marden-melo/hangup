// The official TypeScript SDK, version 2: npm install @modelcontextprotocol/client
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const client = new Client({ name: 'example', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.HANGUP_URL)))

const result = await client.callTool({ name: 'echo', arguments: { text: 'hello' } })
console.log(result.content)
process.exit()
