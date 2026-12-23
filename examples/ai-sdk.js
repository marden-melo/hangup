// The Vercel AI SDK: npm install @ai-sdk/mcp
import { createMCPClient } from '@ai-sdk/mcp'

const client = await createMCPClient({
  transport: { type: 'http', url: process.env.HANGUP_URL },
})
const { echo } = await client.tools()

const result = await echo.execute({ text: 'hello' }, { messages: [], toolCallId: '1' })
console.log(result.content)
process.exit()
