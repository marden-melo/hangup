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

Hangup runs the command once with nothing broken, then once for each fault, all at the same time. The clock starts when the tool call breaks and stops when your command ends.

It comes with a small MCP server that has one tool, `echo`. To test with your own tools, put Hangup in front of your server. It passes everything along except the calls it breaks, and those never reach your server:

```sh
npx hangup --target http://localhost:3000/mcp -- node agent.js
```

Your command has to make at least one tool call and then exit. It works with any language, because all it needs is the address.

## What it breaks

| Fault      | What happens                           |
| ---------- | -------------------------------------- |
| `end`      | The stream ends without an answer      |
| `cut`      | The connection drops mid-stream        |
| `silent`   | The stream stays open, saying nothing  |
| `stall`    | The server never responds              |
| `reset`    | The connection resets before an answer |
| `http-500` | The server fails with a 500            |
| `bad-json` | The answer is cut in half              |
| `wrong-id` | The answer is for another request      |

## How popular clients do

Time until each client gave up, with default options:

| Fault      | [Official SDK v1][v1] | [Official SDK v2][v2] |  [AI SDK][ai] |
| ---------- | --------------------: | --------------------: | ------------: |
| `end`      |              **60 s** |              **60 s** |         0.1 s |
| `cut`      |              **60 s** |              **60 s** |         0.2 s |
| `silent`   |              **60 s** |              **60 s** | **over 75 s** |
| `stall`    |              **60 s** |              **60 s** | **over 75 s** |
| `reset`    |                 0.1 s |                 0.1 s |         0.1 s |
| `http-500` |                 0.1 s |                 0.1 s |         0.2 s |
| `bad-json` |                 0.1 s |                 0.1 s |         0.1 s |
| `wrong-id` |              **60 s** |              **60 s** |         0.1 s |

Measured on December 22, 2026 with `@modelcontextprotocol/sdk` 1.32.3, `@modelcontextprotocol/client` 2.6.0 and `@ai-sdk/mcp` 2.0.121 on Node.js 24. The AI SDK was still waiting when the test stopped it at 75 seconds. Run it yourself with the files in [examples](https://github.com/marden-melo/hangup/tree/main/examples).

[v1]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v1.js
[v2]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v2.js
[ai]: https://github.com/marden-melo/hangup/blob/main/examples/ai-sdk.js

## My agent got stuck. Now what?

Give each tool call a limit that fits the tool. With these limits, all three clients let go after 5 seconds at most, in every fault.

```js
// Official SDK v1
await client.callTool(params, undefined, { timeout: 5000 })

// Official SDK v2
await client.callTool(params, { timeout: 5000 })

// AI SDK
await generateText({ model, tools, prompt, timeout: { toolMs: 5000 } })
```

## Keep it fixed

Hangup exits with 1 when your agent was stuck for longer than `--max`, so it can fail a build:

```yaml
- run: npx hangup --max 5s -- node agent.js
```

It exits with 2 when it could not test, for example because your command never called a tool.

## Break an agent you run yourself

For an editor, a chat app or anything else that keeps running:

```sh
npx hangup serve --fault end --target http://localhost:3000/mcp
```

Add the address it prints to the app and use it as usual. Hangup tells you when a call breaks and when the app gives up on it.

## Options

| Option            | Default      |                                                          |
| ----------------- | ------------ | -------------------------------------------------------- |
| `--fault <name>`  | all of them  | Only this fault. Can be repeated                         |
| `--target <url>`  |              | Break the calls to your own MCP server                   |
| `--method <name>` | `tools/call` | The call to break, such as `initialize` or `tools/list`  |
| `--max <time>`    | `10s`        | Longer than this is stuck                                |
| `--wait <time>`   | `70s`        | Stop measuring after this                                |
| `--jobs <n>`      | all of them  | Commands at the same time. Use 1 if yours cannot overlap |
| `--port <n>`      | `4870`       | Port for `hangup serve`                                  |
| `--json`          |              | Print the results as JSON                                |
| `--verbose`       |              | Print what your command printed                          |

If your agent calls a paid model, each run costs what one run of your agent costs: nine in total, or two with a single `--fault`.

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
- It is tested on macOS and Linux. Windows should work, but nobody has checked.

## Contributing

A new fault is a few lines in one file, and measuring another client is a single example. [CONTRIBUTING.md](https://github.com/marden-melo/hangup/blob/main/CONTRIBUTING.md) shows how, and the [good first issues](https://github.com/marden-melo/hangup/labels/good%20first%20issue) are ready to be picked up.

## About the phone booth

It is an orelhão, "big ear", the public phone that the architect Chu Ming Silveira designed for Brazilian streets in 1971. You knew right away when the line dropped.

## License

[MIT](https://github.com/marden-melo/hangup/blob/main/LICENSE)
