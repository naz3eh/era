# Era benchmark harness (whitepaper §6)

Head-to-head benchmark: the same agent builds four full-stack apps
(`todo`, `booking`, `dashboard`, `crud-auth`) on three stacks —

- **era** — this repo's `packages/era` CLI (`apply` → `check` → `verify` → `serve`)
- **nextjs** — Next.js 16 App Router + Drizzle ORM + better-sqlite3
- **artscript** — ArtScript (`@artscript/core`), `.art` sources → `art build` → `node dist/server.js`

Held-back acceptance suites verify *behavior*, not wire format, so each
stack keeps its own conventions (routes, auth, response shapes).

## Layout

```
tasks.ts            identical stack-neutral prompts + step/expect types
contract.ts         op-based acceptance runner (route binding, sessions,
                    templates, response normalization)
acceptance/<task>.json          held-back behavioral steps (agents never see)
acceptance/routes/<stack>/<task>.json   per-stack op -> HTTP bindings
agents/             scripted (offline replay) + claude (live CLI) agents
stacks/             per-stack adapters: setupDoc/build/verify/start
reference/<stack>/<task>/       canned reference solutions (scripted agent)
results/            run artifacts (gitignored)
```

## How acceptance works

Steps name logical operations (`task.create`, `user.login`, `page.tasks`).
Each stack's route map binds an op to concrete HTTP: method, path with
`$arg` templates, optional `query` params, optional `body` template
(`"$arg"`, `"$arg|fallback"`, nested objects/arrays; unresolved trailing
args are dropped), `emptyTo` for empty success bodies, `normalize` for
bare-array -> `{rows,count}` responses.

Auth is per-stack: `header` stacks get `x-user-email`; `session` stacks
(ArtScript) get the `art_session` cookie captured from signup/login
responses and replayed per identity. `expect.status` accepts a single
code or a set (`[401,403]` = "rejected", `[200,204]` = "deleted").
Assertions themselves are identical across stacks.

## Running

Offline dry-run (no LLM; replays reference solutions, measures the
deterministic pipeline + real HTTP acceptance):

```bash
node --experimental-strip-types benchmarks/harness/runner.ts \
  --stack all --task all --agent scripted --runs 1 \
  --port-base 5100 --out benchmarks/harness/results/dryrun.json
```

Live run (Claude Code CLI builds each app; needs an authenticated
`claude` on PATH — `claude` login or `ANTHROPIC_API_KEY`):

```bash
node --experimental-strip-types benchmarks/harness/runner.ts \
  --stack all --task all --agent claude --runs 3 \
  --port-base 5100 --out benchmarks/harness/results/live.json
```

Flags: `--stack era|nextjs|artscript|all`, `--task <id>|all`,
`--runs N` (spec wants >= 3 per task for published numbers),
`--agent scripted|claude`, `--port-base N`, `--out FILE`,
`--max-turns N`.

## Environment

| Var | Effect |
| --- | --- |
| `ANTHROPIC_API_KEY` / `claude` login | required only for `--agent claude` |
| `CLAUDE_MODEL` | model for live runs (default `claude-sonnet-4-5`) |
| `ERA_AGENT_TIMEOUT_MS` | per-run agent timeout (default 20 min) |
| `ART_SCRIPT_BIN` | override the `art` binary (default: local `npx --no-install art` after `npm install`) |
| `ART_DATA_DIR` | set by the adapter to `<workspace>/data` for ArtScript SQLite |

Notes: Node 22.16+ works (`--experimental-strip-types` for era TS).
ArtScript declares `engines.node >=24` — it runs on 22 with an
EBADENGINE warning only (verified). `next start`/`art build` need npm
registry access on first `npm install`.

## Metrics recorded per run

`metrics.ts`/`pricing.ts`: uncached input, cached input, cache-write,
output tokens, verification tokens + verification wall time (separate
line items per §6.2), turns, context-growth curve, agent/build/verify/
acceptance wall times, pass rate, USD cost at published pricing.
Scripted runs report `null` for LLM fields by design.
