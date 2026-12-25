// A small agent for the tests. Its options come as arguments or in the environment.
import { setTimeout as sleep } from 'node:timers/promises'

const options = { ...process.env }
for (const argument of process.argv.slice(2)) {
  const [name = '', value] = argument.split('=')
  options[name] = value
}
const { HANGUP_URL = '', CALLS = '1', GIVE_UP_MS = '60000', THINK_MS = '0' } = options
const { CANCEL_MS, QUIT, EXIT, STAY, SLOW_MS = '0' } = options

const post = (message: object) =>
  fetch(HANGUP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    signal: AbortSignal.timeout(Number(GIVE_UP_MS)),
  })
    .then((response) => response.text())
    .catch((error: Error) => error.name)

for (let i = 0; i < Number(CALLS); i++) {
  const answer = await post({ id: 1, method: 'tools/call', params: { name: 'echo' } })
  console.log(answer)
  if (answer.includes('"result"')) continue
  // Like the official SDKs, which wait after the stream ended and then cancel the call.
  if (CANCEL_MS) {
    await sleep(Number(CANCEL_MS))
    await post({ method: 'notifications/cancelled', params: { requestId: 1 } })
  }
  // Slow to react to an error that it already has.
  await sleep(Number(SLOW_MS))
  if (QUIT) process.exit(Number(QUIT))
}
await sleep(Number(THINK_MS))
if (STAY) setInterval(() => {}, 1000)
process.exitCode = Number(EXIT ?? 0)
