# Era: agent-first language and full-stack framework

This repo holds the architecture white paper and the v0.1 implementation of Era, a programming language and full-stack web framework designed for AI coding agents as the primary developers.

Read the white paper:

- **Web reader:** https://era.naz3eh.com/
- **PDF:** [whitepaper.pdf](./whitepaper.pdf) (direct link: https://era.naz3eh.com/whitepaper.pdf)
- **Markdown, easy to feed to your own agent:** [whitepaper.md](./whitepaper.md) (direct link: https://era.naz3eh.com/whitepaper.md)

Read the docs:

- **Web:** https://era.naz3eh.com/docs/
- **For coding agents:** [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt) (index) and [llms-full.txt](./llms-full.txt) (all docs in one file). Every docs page is also plain Markdown in [docs/](./docs/index.md).

## Try Era

You need Node 22.18 or later. Era has no npm dependencies, so there is nothing to install. Run everything below from the root of a clone of this repo.

Set up a shell alias for the CLI and list its commands:

```sh
alias era="node $PWD/packages/era/src/cli.ts"
era help
```

Build, check, and serve the todo example:

```sh
era apply examples/todo/app.era --root examples/todo
era check --root examples/todo
era verify --root examples/todo
era serve --root examples/todo --port 3000
```

Then open http://localhost:3000/tasks. To create an account and a task, run these in a second terminal:

```sh
curl -X POST localhost:3000/api/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","pass":"pw"}'
curl -X POST localhost:3000/api/tasks -H 'content-type: application/json' \
  -H 'x-user-email: ada@example.com' -d '{"title":"Buy milk"}'
```

The task shows up at http://localhost:3000/tasks?as=ada@example.com.

Don't deploy v0.1 apps publicly. The server trusts whatever email the caller sends, and the examples store passwords as plain text.

### Main commands

Each command works on the app in the current directory, or on the one you pass with `--root`.

| Command | What it does |
| :--- | :--- |
| `era map` | Lists every domain with its exports, imports, and node counts |
| `era domain tasks` | Lists the nodes in one domain |
| `era context tasks.create --budget 1200` | Shows a node and its direct dependencies within a token budget |
| `era apply app.era` | Applies a file of edits to the app graph |
| `era check` | Checks the graph for errors |
| `era fix --apply` | Repairs routine errors, such as a missing export or a reused name, in the graph and in the files you applied |
| `era verify` | Runs the app's acceptance criteria without a browser |
| `era serve --port 3000` | Serves the app's pages, JSON actions, and MCP endpoint |
| `era stats` | Summarizes logged commands and their token counts |
| `era loop run --dry-run` | Runs one check-and-verify pass of the loop without an agent |

To run the loop with an agent, replace `--dry-run` with `--agent-cmd CMD`. Era applies whatever edits that command prints, then checks and verifies the result.

There are four example apps in [examples/](./examples/README.md).

## Reproduce the benchmarks

This dry run needs no LLM. It builds reference solutions for four apps on Era, Next.js, and ArtScript, then runs the acceptance tests against each one. It downloads npm packages for the Next.js and ArtScript apps.

```sh
node benchmarks/harness/runner.ts --stack all --task all --agent scripted --runs 1 \
  --port-base 5100 --out benchmarks/harness/results/dryrun.json
```

The syntax and scale benchmarks also run locally. Each one overwrites its committed `results.json`.

```sh
node benchmarks/syntax-bakeoff/run.ts
node benchmarks/scale/run.ts
```

To run the framework tests:

```sh
cd packages/era && npm test
```

Live runs use a paid coding agent. The [harness README](./benchmarks/harness/README.md) covers how they work, and the raw results are in [live-codex.json](./benchmarks/harness/results/live-codex.json) (GPT-6.3-Astra) and [live.json](./benchmarks/harness/results/live.json) (Claude Opus 4.5).

## What the paper covers

- Why human-first stacks like React and Next.js burn agent tokens: implicit conventions, reading and searching across files, context re-sent every turn, and drift between the database, API, and UI.
- The token economics of agentic coding, drawn from 2026 studies of coding-agent logs.
- The core architecture: a sharded domain graph with one file per node, a tiered O(1) manifest with hard token budgets, append-only revision deltas (`--since <rev>`), compact failure packets with framework-applied repairs (`fix --apply`), browser-free accessibility-tree proof receipts, and a typed TypeScript escape hatch.
- How it scales to large agent-written codebases: bounded modules, exact blast-radius queries, incremental checks, and per-worktree isolation for parallel agents.
- Native software-factory loops with deterministic check ladders, budgets, shadow mode, and risk-based human gates.
- A public benchmark design against Next.js 16 + Drizzle and ArtScript, with explicit hypotheses and the results that would falsify them.
- Early measured results for v0.1, including the targets it missed.

## Status

Era is an early v0.1. In the first live benchmark, it cost less than Next.js and ArtScript with both agents tested. It met the paper's 25% cost target against ArtScript with one agent and missed the 50% target against Next.js with both. With Claude, ArtScript passed more runs than Era (9 of 12 against 7). Each app was run only three times per stack and agent, so treat these as early numbers. Section 7 of the paper has the full results and caveats.

## Feedback

Issues and critiques on the spec are welcome. If you spot a weak assumption, a missing edge case, or a benchmark that should be designed differently, please [open an issue](https://github.com/naz3eh/era/issues).
