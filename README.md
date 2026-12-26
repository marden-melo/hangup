<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/cover.webp" alt="An orange Brazilian phone booth on a blue wall, its handset off the hook. The word hangup is painted on the wall." width="100%">

# Hangup

Hangup breaks MCP connections on purpose and measures how long your AI agent stays stuck.

[![CI](https://github.com/marden-melo/hangup/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/hangup/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/hangup)](https://www.npmjs.com/package/hangup)

[Português](https://github.com/marden-melo/hangup/blob/main/README.pt-BR.md)

A server restarts, a proxy closes a stream, a tool never answers. Your agent should notice and move on. Many just sit there, and nobody finds out until a user is looking at a spinner.

<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/demo.webp" alt="Hangup running the official SDK against eight faults. Five of them leave it stuck for 60 seconds." width="100%">

That is the official TypeScript SDK with its default options. The recording is real and sped up.

## Try it

Point your agent at `HANGUP_URL` instead of your MCP server:

```js
const url = process.env.HANGUP_URL ?? 'https://your-server.example/mcp'
```

Then put the command that runs it after `--`:

```sh
npx hangup -- node agent.js
```

Hangup runs the command once with nothing broken, then once for each fault, all at the same time. The clock starts when the tool call breaks and stops when your command ends. A command that only looks stuck because of its total time runs again, alone, since commands that share a model or a database can keep each other waiting. What your command usually does after the call, such as asking the model for the next step, is not counted. If it fails and skips that work, all of the time counts. If it ends well but skips part of that work, Hangup can't always tell why, and the row says for how long it may have been stuck, unless it took about as long as usual.

It comes with a small MCP server that has one tool, `echo`. To test with your own tools, put Hangup in front of your server. It passes everything along except the calls it breaks, and those never reach your server:

```sh
npx hangup --target http://localhost:3000/mcp -- node agent.js
```

Your command has to make at least one tool call and then exit. It works with any language, because all it needs is the address.

## What it breaks

| Fault        | What happens                              |
| ------------ | ----------------------------------------- |
| `end`        | The stream ends without an answer         |
| `cut`        | The connection drops mid-stream           |
| `silent`     | The stream stays open, saying nothing     |
| `keep-alive` | The stream only sends keep-alive comments |
| `stall`      | The server never responds                 |
| `reset`      | The connection resets before an answer    |
| `http-500`   | The server fails with a 500               |
| `bad-json`   | The answer is cut in half                 |
| `wrong-id`   | The answer is for another request         |

## How popular clients do

How long each client stayed stuck, with default options:

| Fault        | [TypeScript SDK v1][v1] | [TypeScript SDK v2][v2] |   [AI SDK][ai] | [Python SDK][py] |  [FastMCP][fm] |
| ------------ | ----------------------: | ----------------------: | -------------: | ---------------: | -------------: |
| `end`        |                **60 s** |                **60 s** |      under 1 s |        under 1 s |      under 1 s |
| `cut`        |                **60 s** |                **60 s** |      under 1 s |        under 1 s |      under 1 s |
| `silent`     |                **60 s** |                **60 s** |      **5 min** |        **5 min** | **over 6 min** |
| `keep-alive` |                **60 s** |                **60 s** | **over 6 min** |   **over 6 min** | **over 6 min** |
| `stall`      |                **60 s** |                **60 s** |      **5 min** |        **5 min** | **over 6 min** |
| `reset`      |               under 1 s |               under 1 s |      under 1 s |        under 1 s |      under 1 s |
| `http-500`   |               under 1 s |               under 1 s |      under 1 s |        under 1 s |      under 1 s |
| `bad-json`   |               under 1 s |               under 1 s |      under 1 s |        under 1 s |      under 1 s |
| `wrong-id`   |                **60 s** |                **60 s** |      under 1 s |   **over 6 min** | **over 6 min** |

Measured on December 23, 2026 with `@modelcontextprotocol/sdk` 1.32.3, `@modelcontextprotocol/client` 2.6.0, `@ai-sdk/mcp` 2.0.121, `mcp` 2.4.1 and `fastmcp` 4.2.11, on Node.js 24 and Python 3.15, except for `keep-alive`, measured on December 26 with the same versions of the clients on Python 3.13. "Over 6 min" means that the client was still waiting when the test stopped it. The programs are in [examples](https://github.com/marden-melo/hangup/tree/main/examples), and the [Clients workflow](https://github.com/marden-melo/hangup/actions/workflows/clients.yml) runs them all again.

[v1]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v1.js
[v2]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v2.js
[ai]: https://github.com/marden-melo/hangup/blob/main/examples/ai-sdk.js
[py]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-python.py
[fm]: https://github.com/marden-melo/hangup/blob/main/examples/fastmcp-client.py

<a id="fix"></a>

## My agent got stuck. Now what?

Give each tool call a limit that fits the tool. With these, all five clients let go after about 5 seconds at most, in every fault.

```js
// TypeScript SDK v1
await client.callTool(params, undefined, { timeout: 5000 })

// TypeScript SDK v2
await client.callTool(params, { timeout: 5000 })

// AI SDK
await generateText({ model, tools, prompt, timeout: { toolMs: 5000 } })
```

```python
# Python SDK
await client.call_tool("search", {"query": "mcp"}, read_timeout_seconds=5)

# FastMCP
await client.call_tool("search", {"query": "mcp"}, timeout=5)
```

## Does it recover?

Letting go is half of it. With `--times 1` only the first call breaks and the next ones are answered, as when a server restarts:

```sh
npx hangup --times 1 -- node agent.js
```

An agent that tries again ends as usual. One that crashes shows its exit code next to the fault, and with `--fail-on-crash` it makes Hangup exit with 1 too, so a build can check that your agent recovers.

## Keep it fixed

Hangup exits with 1 when your agent was stuck for longer than `--max`, so it can fail a build:

```yaml
- run: npx hangup --max 5s -- node agent.js
```

It exits with 2 when it could not test, for example because your command never called a tool or your `--target` could not be reached.

In GitHub Actions, `--markdown` puts the results on the page of the run:

```yaml
- run: npx hangup --markdown -- node agent.js >> "$GITHUB_STEP_SUMMARY"
```

## Break an agent you run yourself

For an editor, a chat app or anything else that keeps running:

```sh
npx hangup serve --fault silent --target http://localhost:3000/mcp
```

Add the address it prints to the app and use it as usual. Hangup tells you when a call breaks and when the app gives up on it. With faults that close the connection, such as `end`, it only knows that if the app cancels the call, so watch the app too.

## Your agent runs in a container

Say what this computer is called in there with `--host`, and pass the address on:

```sh
npx hangup --host host.docker.internal -- docker run --rm -e HANGUP_URL my-agent
```

On Linux, `host.docker.internal` needs `--add-host host.docker.internal:host-gateway` in `docker run`, and Hangup has to listen where the container can reach it, such as `--listen 172.17.0.1`, the usual address of Docker. Only use `--listen 0.0.0.0` in a network that you trust: anyone in it can reach Hangup, and your `--target` through it.

When Hangup stops a stuck command, it stops `docker run` and not the container, which may stay behind. Look for it with `docker ps`.

## Options

| Option            | Default      |                                                              |
| ----------------- | ------------ | ------------------------------------------------------------ |
| `--fault <name>`  | all of them  | Only this fault. Can be repeated                             |
| `--target <url>`  |              | Break the calls to your own MCP server                       |
| `--method <name>` | `tools/call` | The call to break, such as `initialize` or `tools/list`      |
| `--times <n>`     | all of them  | Break only the first calls and answer the next ones          |
| `--max <time>`    | `10s`        | Longer than this is stuck                                    |
| `--wait <time>`   | `70s`        | Stop measuring after this. Never less than `--max`           |
| `--fail-on-crash` |              | Exit with 1 also when your command fails after a broken call |
| `--jobs <n>`      | all of them  | Commands at the same time. Use 1 if yours cannot overlap     |
| `--host <name>`   |              | Another name of this computer, for an agent in a container   |
| `--listen <ip>`   | `127.0.0.1`  | The address to listen on                                     |
| `--port <n>`      | `4870`       | Port for `hangup serve`                                      |
| `--json`          |              | Print the results as JSON                                    |
| `--markdown`      |              | Print the results as a Markdown table                        |
| `--verbose`       |              | Print what your command printed                              |

If your agent calls a paid model, each run costs what one run of your agent costs: ten in total, or two with a single `--fault`. Each fault that has to run again, alone, adds one.

## Use it in your tests

```js
import { startHangup } from 'hangup'

const hangup = await startHangup({ fault: 'silent' })
await assert.rejects(myAgent({ mcpUrl: hangup.url }))
await hangup.close()
```

`runFaults` does the same as the command line and returns the results.

## Limits

- It needs Node.js 22.18 or newer. Your agent can be written in anything.
- It covers MCP over Streamable HTTP. Servers that run over stdio are not covered yet.
- It is tested on macOS, Linux and Windows.

## Contributing

A new fault is a few lines in one file, and measuring another client is a single example. [CONTRIBUTING.md](https://github.com/marden-melo/hangup/blob/main/CONTRIBUTING.md) shows how, and the [good first issues](https://github.com/marden-melo/hangup/labels/good%20first%20issue) are ready to be picked up.

## Support

Hangup is free and will stay free. If it saved you some time, you can [support it on GitHub Sponsors](https://github.com/sponsors/marden-melo), from any country, or [through Mercado Pago](https://link.mercadopago.com.br/hangup) if you are in Brazil, or give it a star so that more people find it.

## About the phone booth

<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/logo.svg" alt="" width="96" align="right">

It is an orelhão, "big ear", the public phone that the architect Chu Ming Silveira designed for Brazilian streets in 1971. You knew right away when the line dropped.

## License

[MIT](https://github.com/marden-melo/hangup/blob/main/LICENSE)
