// A small agent for the tests. Its options come as arguments or in the environment.
import { setTimeout as sleep } from 'node:timers/promises'

const options = { ...process.env }
for (const argument of process.argv.slice(2)) {
  const [name = '', value] = argument.split('=')
  options[name] = value
}
const { HANGUP_URL = '', CALLS = '1', GIVE_UP_MS = '60000', THINK_MS = '0', EXIT, STAY } = options

const call = () =>
  fetch(HANGUP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo' },
    }),
    signal: AbortSignal.timeout(Number(GIVE_UP_MS)),
  })
    .then((response) => response.text())
    .catch((error: Error) => error.name)

for (let i = 0; i < Number(CALLS); i++) console.log(await call())
await sleep(Number(THINK_MS))
if (STAY) setInterval(() => {}, 1000)
process.exitCode = Number(EXIT ?? 0)
