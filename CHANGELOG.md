# Changelog

The notes of the versions before this file are in the [releases](https://github.com/marden-melo/hangup/releases).

## 0.4.0 (December 29, 2026)

### New

- The built-in server speaks the current version of MCP, 2026-07-28, in which there is no `initialize`. A client that only speaks this one could not connect, and one that tries it first went back to the version of 2025, so that was the one being tested. With `--target`, Hangup already let any version through.

### Fixed

- A command that was still waiting for its call when Hangup killed it could run again, alone, although there was nothing left to find out. With three faults of 70 seconds, that was up to three minutes and a half more, and one more paid run of your agent for each.

## 0.3.2 (December 27, 2026)

### Fixed

- The `echo` tool of the built-in server now says that it only reads and changes nothing, with the four tool annotations of MCP. An agent that asks before calling a tool that could be destructive has no reason to ask here.

## 0.3.1 (December 27, 2026)

### Fixed

- With `--times`, when `--target` stopped answering after the first run and your agent hid the error, Hangup said that the agent had recovered, and `--fail-on-crash` blamed the agent if it crashed. Now it says what happened and exits with 2.
- `--json` also says on stderr why it could not test.

## 0.3.0 (December 26, 2026)

One more fault, results in Markdown, and fewer wrong results.

### New

- `keep-alive`, a fault in which the stream stays open and only sends comments, as when the tool behind a proxy has died. It runs by default, so a full test runs your command ten times instead of nine, and a build can start to fail if your agent waits forever for an answer. The AI SDK and the Python SDK, which let go of a silent stream after 5 minutes, were still waiting after 6.
- `--markdown` prints the results as a table, for the page of a run in GitHub Actions.
- `startHangup` reports an `unreachable` event when your `target` gives no valid answer, and `hangup serve` prints it.

### Fixed

- When `--target` could not be reached and your agent hid the error, Hangup said that everything was ok. Now it says what happened and exits with 2.
- An agent that called again with a new client, and then cancelled, could be reported as stuck since its first call.
- `runFaults` with `jobs: 0` tested nothing and looked like a success. Now it fails.
- `--listen` with an IPv6 address in capitals or in its long form refused every request. `http://[::1]` now counts as this computer, like `localhost`.
- The built-in server answers a batch of one request with a list, as JSON-RPC asks.
- A time just under a second is shown as `1.0 s` and not `1000 ms`.
