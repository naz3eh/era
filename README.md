# Era (working name): agent-first language and full-stack framework

This repo holds the architecture white paper for Era (working name), a programming language and full-stack web framework designed for AI coding agents as the primary developers.

Read it here:

- **Web reader:** https://era.naz3eh.com/
- **PDF:** [whitepaper.pdf](./whitepaper.pdf) (direct link: https://era.naz3eh.com/whitepaper.pdf)
- **Markdown, easy to feed to your own agent:** [whitepaper.md](./whitepaper.md) (direct link: https://era.naz3eh.com/whitepaper.md)

## What the paper covers

- Why human-first stacks like React and Next.js burn agent tokens: implicit conventions, reading and searching across files, context re-sent every turn, and drift between the database, API, and UI.
- The token economics of agentic coding, drawn from 2026 studies of coding-agent logs.
- The core architecture: a sharded domain graph with one file per node, a tiered O(1) manifest with hard token budgets, append-only revision deltas (`--since <rev>`), compact failure packets with framework-applied repairs (`fix --apply`), browser-free accessibility-tree proof receipts, and a typed TypeScript escape hatch.
- How it scales to large agent-written codebases: bounded modules, exact blast-radius queries, incremental checks, and per-worktree isolation for parallel agents.
- Native software-factory loops with deterministic check ladders, budgets, shadow mode, and risk-based human gates.
- A public benchmark design against Next.js 16 + Drizzle and ArtScript, with explicit hypotheses and the results that would falsify them.

## Status

This is a pre-build architecture specification (v0.1). No runtime benchmarks have been run yet, and every performance figure for Era in the paper is a target or hypothesis to be tested. The codebase build is upcoming.

## Feedback

Issues and critiques on the spec are welcome. If you spot a weak assumption, a missing edge case, or a benchmark that should be designed differently, please [open an issue](https://github.com/naz3eh/era/issues).
