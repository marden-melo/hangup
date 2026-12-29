import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { startHangup } from '../src/index.ts'
import type { FaultName, HangupEvent, HangupOptions } from '../src/index.ts'

async function start(t: TestContext, options: HangupOptions = {}) {
  const events: HangupEvent[] = []
  const server = await startHangup({ ...options, onEvent: (event) => events.push(event) })
  t.after(() => server.close())
  return { ...server, events }
}

function post(url: string, body: object, init: RequestInit = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    ...init,
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (response: Response): Promise<any> => response.json()

const call = { id: 7, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }

test('answers every call when there is no fault', async (t) => {
  const { url, events } = await start(t)

  const hello = await post(url, {
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  })
  assert.equal((await json(hello)).result.protocolVersion, '2025-06-18')
  assert.equal((await post(url, { method: 'notifications/initialized' })).status, 202)
  assert.deepEqual((await json(await post(url, call))).result, {
    content: [{ type: 'text', text: 'hi' }],
  })
  assert.equal((await json(await post(url, { id: 2, method: 'nope' }))).error.code, -32601)
  assert.equal((await fetch(url)).status, 405)
  assert.deepEqual(events, [{ type: 'answered', id: 7, method: 'tools/call' }])
})

test('says that its tool is safe to call', async (t) => {
  const { url } = await start(t)
  const { result } = await json(await post(url, { id: 1, method: 'tools/list' }))
  assert.equal(result.tools.length, 1)
  assert.deepEqual(result.tools[0].annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  })
})

test('answers a batch with a list, even when it has one request', async (t) => {
  const { url } = await start(t)
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
  const pong = { jsonrpc: '2.0', id: 1, result: {} }
  for (const [batch, answers] of [
    [[ping], [pong]],
    [
      [ping, ping],
      [pong, pong],
    ],
  ]) {
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(batch) })
    assert.deepEqual(await response.json(), answers)
  }
})

test('offers a version it knows when the client asks for another', async (t) => {
  const { url } = await start(t)
  const hello = await post(url, {
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '1999-01-01' },
  })
  assert.equal((await json(hello)).result.protocolVersion, '2025-11-25')
})

test('speaks the current version, in which each request says its version', async (t) => {
  const { url, events } = await start(t)
  const ask = (method: string, version = '2026-07-28', params = {}) =>
    post(url, {
      id: 1,
      method,
      params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': version } },
    })

  const { result } = await json(await ask('server/discover'))
  assert.ok(result.supportedVersions.includes('2026-07-28'))
  assert.equal(result.resultType, 'complete')
  const called = await json(await ask('tools/call', undefined, call.params))
  assert.deepEqual(called.result.content, [{ type: 'text', text: 'hi' }])
  assert.deepEqual(events, [{ type: 'answered', id: 1, method: 'tools/call' }])
  assert.equal((await ask('initialize')).status, 404)

  const future = await ask('tools/list', '2099-01-01')
  assert.equal(future.status, 400)
  const { error } = await json(future)
  assert.equal(error.code, -32022)
  assert.ok(error.data.supported.includes('2026-07-28'))
  assert.equal(error.data.requested, '2099-01-01')
})

test('the official client uses the current version when asked to', async (t) => {
  for (const mode of ['auto', { pin: '2026-07-28' }] as const) {
    const { url, events } = await start(t)
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } })
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))
    assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28')
    assert.equal((await client.listTools()).tools[0]!.name, 'echo')
    const { content } = await client.callTool({ name: 'echo', arguments: { text: 'hi' } })
    assert.deepEqual(content, [{ type: 'text', text: 'hi' }])
    assert.equal(events.length, 1)
    await client.close()
  }
})

test('sees the current client give up on a call', async (t) => {
  const { url, events } = await start(t, { fault: 'silent' })
  const mode = 'auto'
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } })
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  await assert.rejects(client.callTool({ name: 'echo' }, { timeout: 300 }))
  while (events.length < 2) await sleep(10)
  assert.deepEqual(
    events.map(({ type }) => type),
    ['broken', 'gave-up'],
  )
  await client.close()
})

test('only breaks the chosen method', async (t) => {
  const { url, events } = await start(t, { fault: 'http-500', method: 'tools/list' })
  assert.equal((await post(url, call)).status, 200)
  assert.equal((await post(url, { id: 8, method: 'tools/list' })).status, 500)
  assert.deepEqual(events, [{ type: 'broken', id: 8, method: 'tools/list', call: 1 }])
})

const outcomes: Record<
  Exclude<FaultName, 'silent' | 'stall' | 'keep-alive'>,
  (url: string) => Promise<unknown>
> = {
  async end(url) {
    const response = await post(url, call)
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    assert.equal(await response.text(), ': hangup\n\n')
  },
  async cut(url) {
    const response = await post(url, call)
    assert.equal(response.status, 200)
    await assert.rejects(response.text())
  },
  reset: (url) => assert.rejects(post(url, call)),
  async 'http-500'(url) {
    assert.equal((await post(url, call)).status, 500)
  },
  async 'bad-json'(url) {
    await assert.rejects((await post(url, call)).json(), SyntaxError)
  },
  async 'wrong-id'(url) {
    assert.equal((await json(await post(url, call))).id, 'hangup')
  },
}

for (const [fault, check] of Object.entries(outcomes)) {
  test(`${fault} breaks the call`, async (t) => {
    const { url, events } = await start(t, { fault: fault as FaultName })
    await check(url)
    await sleep(20)
    assert.deepEqual(events, [{ type: 'broken', id: 7, method: 'tools/call', call: 1 }])
  })
}

test('silent opens the stream and stall does not answer at all', async (t) => {
  for (const [fault, answers] of [
    ['silent', true],
    ['stall', false],
  ] as const) {
    const { url } = await start(t, { fault })
    const response = await post(url, call, { signal: AbortSignal.timeout(150) }).catch(
      () => undefined,
    )
    assert.equal(response?.status === 200, answers, fault)
    if (response) await assert.rejects(response.text())
  }
})

test('keep-alive writes comments until the client leaves', async (t) => {
  const { url, events } = await start(t, { fault: 'keep-alive' })
  const response = await post(url, call)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  let text = ''
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    text += chunk
    if (text.split('keep-alive').length > 2) break
  }
  assert.equal(text, ': hangup\n\n: keep-alive\n\n: keep-alive\n\n')
  while (events.length < 2) await sleep(10)
  assert.ok(events[1]?.type === 'gave-up' && !events[1].cancelled)
})

test('reports when the client closes the connection of a broken call', async (t) => {
  const { url, events } = await start(t, { fault: 'stall' })
  await assert.rejects(post(url, call, { signal: AbortSignal.timeout(400) }))
  await sleep(50)
  const [broken, gaveUp] = events
  assert.equal(broken?.type, 'broken')
  assert.ok(
    gaveUp?.type === 'gave-up' && gaveUp.ms >= 200 && gaveUp.ms < 2000,
    JSON.stringify(gaveUp),
  )
})

test('reports when the client cancels a broken call', async (t) => {
  const { url, events } = await start(t, { fault: 'end' })
  await (await post(url, call)).text()
  const cancel = { method: 'notifications/cancelled', params: { requestId: 7 } }
  assert.equal((await post(url, cancel)).status, 202)
  await post(url, cancel)
  assert.deepEqual(
    events.map((event) => event.type),
    ['broken', 'gave-up'],
  )
})

test('takes a cancellation as the end of the last call with that id', async (t) => {
  // A new client counts from the start again. The old one never cancelled its call.
  const { url, events } = await start(t, { fault: 'end' })
  await (await post(url, call)).text()
  await (await post(url, call)).text()
  await post(url, { method: 'notifications/cancelled', params: { requestId: 7 } })
  const gaveUp = events.at(-1)
  assert.ok(gaveUp?.type === 'gave-up' && gaveUp.call === 2, JSON.stringify(gaveUp))
})

test('tells apart the calls of clients that use the same id', async (t) => {
  const { url, events } = await start(t, { fault: 'stall' })
  const headers = (session: string) => ({
    'content-type': 'application/json',
    'mcp-session-id': session,
  })
  const calls = ['a', 'b'].map((session) =>
    post(url, call, { headers: headers(session), signal: AbortSignal.timeout(1500) }).catch(
      () => 'timed out',
    ),
  )
  while (events.length < 2) await sleep(10)
  const cancel = { method: 'notifications/cancelled', params: { requestId: 7 } }
  await post(url, cancel, { headers: headers('b') })
  await post(url, cancel, { headers: headers('c') })
  await Promise.all(calls)
  await sleep(50)
  assert.deepEqual(
    events.map((event) => event.type === 'gave-up' && event.cancelled),
    [false, false, true, false],
  )
  assert.equal(events.filter((event) => event.type === 'gave-up').length, 2)
})

test('fails when there is no such fault', async (t) => {
  await assert.rejects(startHangup({ fault: 'Silent' as FaultName }), /There is no fault "Silent"/)
  const { setFault } = await start(t)
  assert.throws(() => setFault('Silent' as FaultName), /There is no fault "Silent"/)
})

test('answers web apps that run on this machine', async (t) => {
  const origin = 'http://localhost:3000'
  const { url } = await start(t, { fault: 'http-500' })
  const asked = await fetch(url, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-headers': 'content-type,mcp-protocol-version' },
  })
  assert.equal(asked.status, 204)
  assert.equal(
    asked.headers.get('access-control-allow-headers'),
    'content-type,mcp-protocol-version',
  )
  for (const method of ['tools/list', 'tools/call']) {
    const response = await post(url, { ...call, method }, { headers: { origin } })
    assert.equal(response.headers.get('access-control-allow-origin'), origin, method)
  }
  assert.equal((await post(url, call)).headers.get('access-control-allow-origin'), null)
})

test('setFault changes the next calls', async (t) => {
  const { url, setFault, events } = await start(t, { fault: 'http-500' })
  assert.equal((await post(url, call)).status, 500)
  setFault(undefined)
  assert.equal((await post(url, call)).status, 200)
  setFault('http-500')
  assert.equal((await post(url, call)).status, 500)
  assert.deepEqual(
    events.map((event) => event.type === 'broken' && event.call),
    [1, false, 2],
  )
})

test('answers a container only by the name it was given', async (t) => {
  const ask = (url: string, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const { port, pathname } = new URL(url)
      request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers }, (response) => {
        response.resume()
        resolve(response.statusCode!)
      })
        .on('error', reject)
        .end(JSON.stringify({ jsonrpc: '2.0', ...call }))
    })
  const { url } = await start(t, { host: 'Host.Docker.Internal' })
  assert.match(url, /^http:\/\/host\.docker\.internal:\d+\/mcp$/)
  assert.equal(await ask(url, { host: new URL(url).host }), 200)
  assert.equal(await ask(url, { host: 'localhost' }), 200)
  assert.equal(await ask(url, { host: 'evil.example' }), 403)
  const website = { host: new URL(url).host, origin: 'https://evil.example' }
  assert.equal(await ask(url, website), 403)

  const closed = await start(t)
  assert.equal(await ask(closed.url, { host: 'host.docker.internal' }), 403)
})

test('listens on the address it is given', async (t) => {
  const { url } = await start(t, { listen: '::1' })
  assert.match(url, /^http:\/\/\[::1\]:\d+\/mcp$/)
  assert.equal((await post(url, call)).status, 200)
  const long = await start(t, { listen: '0:0:0:0:0:0:0:1' })
  assert.equal((await post(long.url, call)).status, 200)
  await assert.rejects(startHangup({ listen: 'localhost' }), /must be an IP/)
  await assert.rejects(startHangup({ host: 'http://a' }), /only a name/)
})

test('refuses other hosts and websites', async (t) => {
  const { url, events } = await start(t)
  for (const [headers, status] of [
    [{ host: 'evil.example' }, 403],
    [{ origin: 'https://evil.example' }, 403],
    [{ origin: 'http://localhost.evil.example' }, 403],
    [{ origin: 'null' }, 403],
    [{ host: '[::1].evil.example' }, 403],
    [{ origin: 'http://localhost:3000' }, 200],
    [{ host: '[::1]:4870', origin: 'http://[::1]:3000' }, 200],
  ] as const) {
    const body = JSON.stringify({ jsonrpc: '2.0', ...call })
    const [response] = await once(request(url, { method: 'POST', headers }).end(body), 'response')
    assert.equal(response.statusCode, status, JSON.stringify(headers))
    response.resume()
  }
  assert.equal(events.length, 2)
})

test('refuses a body that is not JSON-RPC', async (t) => {
  const { url } = await start(t)
  for (const body of ['nope', '3', '[null]']) {
    assert.equal((await fetch(url, { method: 'POST', body })).status, 400, body)
  }
})

test('sends everything else to the target', async (t) => {
  const seen: { method?: string; url?: string; host?: string; auth?: string; body: string }[] = []
  const upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { host, authorization: auth } = req.headers
    seen.push({ method: req.method!, url: req.url!, host: host!, auth: auth!, body })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'abc' })
    res.write('data: 1\n\n')
    setTimeout(() => res.end('data: 2\n\n'), 20)
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const host = `127.0.0.1:${(upstream.address() as AddressInfo).port}`

  const { url } = await start(t, { target: `http://${host}/api/mcp?key=1`, fault: 'http-500' })
  assert.match(url, /\/api\/mcp\?key=1$/)

  const response = await post(
    url,
    { id: 1, method: 'tools/list' },
    { headers: { authorization: 'Bearer x' } },
  )
  assert.equal(response.headers.get('mcp-session-id'), 'abc')
  assert.equal(await response.text(), 'data: 1\n\ndata: 2\n\n')
  assert.equal((await post(url, call)).status, 500)

  const body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
  assert.deepEqual(seen, [{ method: 'POST', url: '/api/mcp?key=1', host, auth: 'Bearer x', body }])
})

test('sends other paths to the same path of the target', async (t) => {
  const upstream = createServer((req, res) => {
    res.setHeader('content-type', 'text/plain')
    res.end(`${req.method} ${req.url}`)
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const { port } = upstream.address() as AddressInfo

  const { url } = await start(t, { target: `http://127.0.0.1:${port}/mcp` })
  const discovery = new URL('/.well-known/oauth-protected-resource/mcp', url)
  assert.equal(await (await fetch(discovery)).text(), `GET ${discovery.pathname}`)
})

test('brings redirects of the target back through itself', async (t) => {
  const upstream = createServer((req, res) => {
    const { host } = req.headers
    if (req.url === '/mcp/?a=1') res.end(req.headers.authorization)
    else if (req.url === '/away') res.writeHead(307, { location: 'https://example.com/mcp' }).end()
    else res.writeHead(307, { location: `http://${host}/mcp/?a=1` }).end()
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const { port } = upstream.address() as AddressInfo

  const { url } = await start(t, { target: `http://127.0.0.1:${port}/mcp` })
  // fetch would drop this header if the redirect left the origin.
  const response = await post(url, call, { headers: { authorization: 'Bearer x' } })
  assert.equal(response.url, `${url}/?a=1`)
  assert.equal(await response.text(), 'Bearer x')
  const away = await fetch(new URL('/away', url), { redirect: 'manual' })
  assert.equal(away.headers.get('location'), 'https://example.com/mcp')
})

test('opens the stream of the target before its first event', async (t) => {
  const upstream = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders()
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => {
    upstream.close()
    upstream.closeAllConnections()
  })
  const { port } = upstream.address() as AddressInfo

  const { url } = await start(t, { target: `http://127.0.0.1:${port}/mcp` })
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200)
  await response.body?.cancel()
})

test('can be closed twice', async () => {
  const { url, close } = await startHangup()
  await close()
  await close()
  await assert.rejects(fetch(url))
})

test('says when the target cannot be reached', async (t) => {
  const { url, events } = await start(t, { target: 'http://127.0.0.1:1/mcp' })
  const response = await post(url, call)
  assert.equal(response.status, 502)
  const { error } = await json(response)
  assert.match(error, /^Could not reach http:\/\/127\.0\.0\.1:1/)
  assert.deepEqual(events.at(-1), { type: 'unreachable', methods: ['tools/call'], error })
})

test('does not blame the target when the client leaves', async (t) => {
  const upstream = createServer(() => undefined).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => {
    upstream.close()
    upstream.closeAllConnections()
  })
  const { port } = upstream.address() as AddressInfo
  const { url, events } = await start(t, { target: `http://127.0.0.1:${port}/mcp` })
  await assert.rejects(post(url, call, { signal: AbortSignal.timeout(300) }))
  await sleep(100)
  assert.ok(!events.some((event) => event.type === 'unreachable'))
})

test('refuses a hidden request of a website, and a target that is not a website', async (t) => {
  const hangup = await start(t)
  const headers = { 'sec-fetch-site': 'cross-site' }
  assert.equal((await fetch(hangup.url, { headers })).status, 403)
  const origin = 'http://localhost:3000'
  assert.notEqual((await fetch(hangup.url, { headers: { ...headers, origin } })).status, 403)
  await assert.rejects(startHangup({ target: 'ftp://example.com' }), /http or https/)
})

test('survives a target that answers with an invalid status', async (t) => {
  const broken = createTcpServer((socket) => {
    socket.on('error', () => undefined)
    socket.once('data', () => socket.end('HTTP/1.1 099 Odd\r\ncontent-length: 0\r\n\r\n'))
  }).listen(0, '127.0.0.1')
  await once(broken, 'listening')
  t.after(() => broken.close())
  const { port } = broken.address() as AddressInfo
  const hangup = await start(t, { target: `http://127.0.0.1:${port}/mcp` })
  assert.equal((await fetch(hangup.url)).status, 502)
})
