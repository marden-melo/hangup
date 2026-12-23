# Contributing

Thanks for helping. Issues and pull requests are welcome in English or Portuguese.

## Pick something

- The [good first issues](https://github.com/marden-melo/hangup/labels/good%20first%20issue) say which file to change and what done looks like. Leave a comment so that two people don't do the same work.
- Found a bug or saw a failure in production that Hangup doesn't have? Open an issue.
- For a small fix, open the pull request directly. For a new option or a change in behavior, open an issue first.

## Set up

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io/installation).

```sh
git clone https://github.com/YOUR-NAME/hangup
cd hangup
pnpm install
pnpm run check
```

`pnpm run check` runs the types, the lint and the tests, the same as CI. Node.js runs the TypeScript files directly, so there is nothing to build while you work:

```sh
node src/cli.ts -- node examples/ai-sdk.js
```

## Where things are

| File            | What it does                                         |
| --------------- | ---------------------------------------------------- |
| `src/faults.ts` | Every way to break a call                            |
| `src/server.ts` | The server that breaks calls and forwards the others |
| `src/mcp.ts`    | The built-in MCP server                              |
| `src/run.ts`    | Runs the command once per fault and measures it      |
| `src/cli.ts`    | The command line                                     |
| `src/format.ts` | The rows and times it prints                         |
| `src/live.ts`   | The rows that change while the commands run          |

## Add a fault

1. Add an entry to `src/faults.ts` with a `summary` and an `apply` function that breaks the response. If the connection stays open until the client closes it, set `holds: true`.
2. Add a check for it in `test/server.test.ts`. The types will point you to the place.
3. Add it to the table in `README.md` and `README.pt-BR.md`.

A good fault is something that happens to real servers. Say where you saw it in the pull request.

## Measure another client

1. Add a small program to `examples` that connects to `HANGUP_URL`, calls the `echo` tool once and exits.
2. Run `node src/cli.ts --wait 6m -- <your program>`. It takes a little over six minutes when the client never gives up.
3. Paste the result in the pull request with the versions you used, and add a column to the table in both READMEs. Add your program to `.github/workflows/clients.yml` too, so that anyone can repeat it.

Keep the client's default options. The point is to show what people get without changing anything.

## Pull requests

- One change per pull request.
- Fixing a bug? Add a test that fails without your fix.
- Hangup has no runtime dependencies and should stay that way.

You will get an answer, even if it is a no. If a week goes by in silence, leave a comment on the pull request.
