# Era docs

Era is a language and full-stack web framework built for coding agents. You describe an app in short lines. Era turns them into a database, access rules, an HTTP API and pages, then proves the app works without a browser.

This is one feature, from table to test:

```era
domain notes
entity note title:str! | any
action list op=list entity=note route=/api/notes method=GET
action create op=create entity=note route=/api/notes method=POST
screen notes @/notes + text "Notes" + list list fields=title + form newNote action=create fields=title:str!
accept add-note: call create title="Hello" => list has title="Hello" ; view /notes contains "Hello"
```

**v0.1 is not safe to deploy publicly.** The server trusts whatever email a caller sends. Read [Limitations](limitations.md) first.

## The working loop

1. `era map` shows the domains in the app.
2. `era context tasks.create` shows one node and what it touches.
3. Edit `app.era`, then run `era apply app.era`.
4. `era check` reports errors. `era fix --apply` repairs the routine ones.
5. `era verify` runs the acceptance criteria.

## Where to go

- New to Era: [Getting started](getting-started.md).
- Doing a task: start with [Add an entity with access, API and screen](guides/add-entity.md).
- Looking something up: [slice-op syntax](reference/slice-ops.md), [CLI](reference/cli.md), [error codes](reference/errors.md).
- Wondering why it works this way: [The domain graph](concepts/domain-graph.md).

## For agents

- Every page is also plain Markdown. Replace `.html` with `.md` in its URL.
- [llms.txt](https://era.naz3eh.com/llms.txt) lists every page with a one-line description.
- [llms-full.txt](https://era.naz3eh.com/llms-full.txt) has all pages in one file.
- [AGENTS.md](https://github.com/naz3eh/era/blob/main/AGENTS.md) is the short version of how to work on an Era app.

## How these docs stay correct

The repo's tests run the commands and compare the output shown here with the real output. The CLI and error pages are generated from the source code. Two things are not run automatically: the benchmark command that downloads npm packages, and live benchmarks that need an LLM.

These docs describe what v0.1 does. The [white paper](https://era.naz3eh.com/) also describes features that are planned but not built.
