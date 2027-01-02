# Era: An agent-first language and full-stack web framework

**Author:** Nazeeh Vahora (@naz3eh)
**Date:** December 2026
**Version:** Architecture White Paper v0.1
**Status:** Architecture specification and falsifiable benchmark design. A v0.1 implementation exists, and Section 7 reports its first live benchmark runs. Performance figures for Era elsewhere in this paper are pre-build targets and hypotheses. Sections 3 to 5 describe the full design, and a status line at the top of each part says whether v0.1 has it: Built, Partial, or Planned.

---

## Abstract

Conventional web frameworks assume a human reads source files, remembers implicit conventions, and edits separate database, API, and UI layers. Coding-agent logs show why bolting skills or `AGENTS.md` files onto those stacks fails: input tokens outnumber output tokens by roughly 800 to 1, reading and search take 46.5% of tokens, context grows 5.3x across turns, and pass rates drop 27 to 30 percentage points as rules accumulate.

This paper specifies Era, an agent-first language and full-stack web framework designed for AI coding agents as the primary developers. Era stores an application as a sharded, versioned domain graph with one file per node. Agents query O(1) manifests and `--budget N` context packs, apply typed operations, receive `--since <rev>` deltas, delegate routine fixes to `fix --apply`, and verify changes with browser-free accessibility-tree proof receipts and shadow-gated loops. All performance targets (at least 50% fewer tokens than Next.js 16 with Drizzle, at least 25% lower cost than ArtScript, and flat cost from 10 to 1,000 screens) were set as pre-build hypotheses. Section 7 reports the first measured cost results: v0.1 met the ArtScript target with one of two agents and missed the Next.js target with both.

---

## 1. Why human-first stacks fail coding agents

Human-oriented web frameworks optimize for human file navigation, expressive abstractions, and ecosystem breadth. Coding agents experience those same properties as structural failure modes. Empirical studies from 2026 isolate five recurring defects when agents build and maintain applications on human-first stacks.

### 1.1 Implicit conventions and constraint decay

Conventional frameworks encode critical behavior in directory layouts, file-naming rules, middleware order, and ORM conventions that live outside any single file. The Constraint Decay study (arXiv 2605.06445) measured agent accuracy as structural rules accumulate across schema definitions, ORM mappings, authorization checks, and API contracts. Agent pass rates dropped 27 to 30 percentage points as constraints piled up, and convention-heavy frameworks started 25 to 32 percentage points behind more explicit baselines. When rules live in prose or convention rather than a checked graph, every added requirement increases the chance that an edit silently violates an earlier invariant.

### 1.2 Patching the wrong layer

Web applications split a single user requirement across database migrations, model types, server actions, API routes, client state, and UI components. Beyond Resolution Rates (arXiv 2604.02547) found that top coding agents located the right file yet patched the wrong architectural layer on 10 of 12 never-solved tasks. The same study reported a +0.50 correlation between validation effort and task success. Without a single typed representation that links data, access rules, handlers, and screens, agents frequently apply a local fix that compiles in isolation while breaking an adjacent layer.

### 1.3 Version drift and ignored agent skills

Fast-moving JavaScript ecosystems outpace model training cutoffs. Adding external skill files or prompt libraries does not reliably fix this gap. In January 2026, Vercel evaluated coding agents on Next.js 16 tasks and found that agents never opened available skill files in 56% of cases. Replacing optional skills with a compact, inline documentation index raised Next.js 16 pass rates from 53% to 100%. The implication for framework design is direct: anything an agent must remember to look up will often be skipped, and any third-party dependency introduces version drift against model weights.

### 1.4 Frontend-backend drift and flaky UI verification

In standard full-stack applications, validation schemas, transport types, API clients, and rendered views live in separate files. Agents routinely update a backend field while leaving a form input or client query stale. Verifying the UI then requires booting a real browser, waiting on hydration and network timing, and inspecting screenshots. Browser runs introduce timing flakes and heavy visual token bills, encouraging agents to skip end-to-end UI checks altogether.

### 1.5 Unbounded codebase growth

Human engineering teams rely on architectural taste, code review, and periodic refactoring to keep a repository navigable. Coding agents write code far faster than humans review it, and they tend to add new helpers, routes, and fields without deleting dead ones. Without machine-enforced module boundaries and automated reachability checks, agent-written repositories accumulate circular imports, duplicate logic, and sprawling context graphs that degrade every subsequent task.

### 1.6 Limits of current agent-oriented tools

Recent projects have attacked individual parts of this problem, yet none close the full loop from agent edit to full-stack verification and scale governance. As of December 19, 2026, `agentlanguages.dev` tracked 74 agent-oriented languages, most targeting systems or general-purpose programming rather than full-stack web applications. On December 1 and 2, 2026, Laravel shipped beta releases of Laravel Rust (built on Axum and Tokio) and Laravel Go (built on `net/http` and goroutines), reaching v0.4.0 on December 16. Taylor Otwell framed the shift directly in the Laravel Rust announcement:

> "Laravel Rust is built with the forward-looking perspective that humans will increasingly neither write nor manually read application code at scale."

Laravel Rust and Laravel Go improve backend runtime speed and compile-time safety and bundle agent skills, yet they leave the frontend in React, Vue, or Svelte via Inertia, keep human-readable files as the source of truth, and provide no context governor, repair engine, or native loop runner. Table 1 summarizes how adjacent projects map onto the problem space.

| Project | Category | Core agent-facing idea | Primary limit for Era's goal |
| :--- | :--- | :--- | :--- |
| Laravel Rust / Go | Compiled backend framework | Strict compiler, Laravel conventions, bundled agent skills | Frontend stays in React/Vue/Svelte via Inertia; file-based source |
| OpenTide | Live-app kernel | App stored as a semantic graph edited via 100+ MCP tools; server-minted evidence | TypeScript, backend-heavy; frontend depth unclear |
| ArtScript | Agent web language | Compact syntax, JSON errors with fixes, `art patch` edits; claims about half the cost of React or Next.js | Agent still writes and edits source files directly |
| Lingot | Declarative Rust web framework | Tables, views, actions, and mandatory policies; errors carry proposed fixes | Early draft (v0.0.1); agent still writes source and HTML templates |
| Mandu | Bun full-stack framework | Single contract generates types, OpenAPI, and tests; runtime Guard; 100+ MCP tools | Still built on React and conventional files |
| Expo Exact | Cross-platform UI framework | Declarative Contract UI, 10 agent operations, agent-controlled clock | UI layer only; no data, auth, or API model |
| Vercel Zero | Systems language | Graph store and JSON diagnostics with typed repair plans | Systems programming, not full-stack web apps |
| Wasp 0.27 | Spec-driven web tool | Single configuration spec and per-worktree databases | Covers wiring only; no full-stack verification loop |
| Builder.io Agent-Native | Action runtime | Define an action once; serve it to UI and end-user agents over MCP, HTTP, and CLI | Targets end-user agents, not coding agents |

Four specific gaps remain open across this ecosystem: no full-stack single graph spans data, auth, API, UI, and acceptance criteria; no framework governs agent context with hard per-command token caps and revision deltas; no graph-based framework is sharded for massive multi-agent codebases; and no framework binds deterministic full-stack proof receipts to shadow-gated native loops.

---

## 2. The token economics of agentic coding

Designing an agent-first language requires measuring where coding agents actually spend tokens and money. A common assumption is that shrinking output syntax solves agent cost. Empirical telemetry from 2026 shows the opposite: input context dominates cost, and naive compression can reduce task accuracy.

### 2.1 Empirical breakdown of agent token spend

Seven reported measurements anchor Era's architecture:

1. **Input dwarfs output.** Klarlabs (July 3, 2026) analyzed coding-agent execution logs and measured roughly 800 input tokens for every 1 output token; model prose accounted for 0.12% of total tokens. Bai et al. (arXiv 2604.22750, April 2026) similarly found that input tokens dominate total session cost, and that token spend on identical tasks varies up to 30x with no corresponding gain in accuracy.
2. **Reading and searching consume nearly half of all tokens.** Both Klarlabs session logs and FastContext (arXiv 2606.14066, June 2026) put file reading and repository search at approximately 46.5% of agent tokens, with shell and bash output accounting for another 26.6% in Klarlabs' breakdown.
3. **Context is re-sent on every turn.** Re-Reading Is Not Free (arXiv 2611.20873) measured multi-turn coding sessions and found that cached-context reads accounted for 94.8% of API-reported tokens, while total context size grew 5.3x over the course of a session. Even with prompt caching discounts, bloated tool outputs compound across every subsequent turn.
4. **Over-compressing syntax hurts pass rates.** The token minification study (arXiv 2606.01326) compressed source representations to cut input tokens by 42%, yet task resolution dropped by 12 percentage points. Cutting *what* an agent has to read beats mangling readability into cryptic shorthand.
5. **Structured checks beat re-reading.** FlowPlan (arXiv 2611.13241) replaced post-edit file re-reading with deterministic structured checks and reduced token consumption to 0.32 to 0.76x of baseline with zero loss in task accuracy.
6. **Screenshots impose a heavy verification tax.** Yeswelab (October 19, 2026) compared browser verification modes on a 10-step web task and measured 1,991 tokens using the accessibility tree versus 13,650 tokens using screenshots, an 85% token reduction.
7. **Verification rivals generation in token spend.** Lauren Tan (poteto) reported at AI Engineer (November 14, 2026) that roughly 70% of her daily agent tokens go to verification rather than generation. Verification is therefore a first-class cost line in Era, measured separately from edit tokens and attacked with browser-free proof receipts instead of screenshots.

| Cost driver | Empirical finding | Source | Architectural implication for Era |
| :--- | :--- | :--- | :--- |
| Input vs. output ratio | ~800 input tokens per 1 output token; up to 30x variance on same task | Klarlabs (Jul 2026); Bai et al. (arXiv 2604.22750) | Optimize read path and turn count first, not only output syntax |
| Reading and searching | ~46.5% of tokens spent reading files and searching repos; 26.6% on bash output | Klarlabs (Jul 2026); FastContext (arXiv 2606.14066) | Replace repo search with O(1) manifests and exact dependency context packs |
| Multi-turn re-reads | 94.8% of API-reported tokens are cached re-reads; context grows 5.3x per session | Re-Reading Is Not Free (arXiv 2611.20873) | Return small append-only `--since <rev>` deltas and enforce `--budget N` caps |
| Syntax minification | 42% fewer input tokens, but task resolution drops 12 percentage points | Minification study (arXiv 2606.01326) | Benchmark compact syntax against readable JSON Patch on pass rate before locking |
| Post-edit verification | Replacing re-reading with structured checks cuts tokens to 0.32 to 0.76x at equal accuracy | FlowPlan (arXiv 2611.13241) | Return compact proof receipts and deterministic failure packets instead of raw logs |
| UI verification | Accessibility tree uses 1,991 tokens vs. 13,650 for screenshots (85% reduction) | Yeswelab (Oct 2026) | Verify UI headlessly against the accessibility tree with zero screenshot tokens |
| Verification loops | ~70% of daily agent tokens go to verification | Tan, AI Engineer (Nov 2026) | Track verification tokens and wall-clock separately; verify via accessibility-tree receipts instead of screenshots |

### 2.2 Static representation cost

To ground syntax choices before writing the compiler, we tokenized one small full-stack feature (a `task` entity with owner-only read/write access, a `/tasks` screen displaying a list and creation form, and one acceptance check) across six representations on December 20, 2026 using `gpt-tokenizer` (`o200k_base` and `cl100k_base`). We also compared a standard Next.js client-hook error message against a structured Era failure packet.

| Artifact / representation | Characters | `o200k_base` tokens | `cl100k_base` tokens | Relative size vs. Next.js |
| :--- | ---: | ---: | ---: | :--- |
| Next.js sketch (page, server action, Prisma model) | 1,199 | 306 | 298 | 1.00x (baseline) |
| Pretty JSON graph | 403 | 133 | 134 | 0.43x |
| Compact JSON graph | 325 | 90 | 84 | 0.29x |
| TOON-like notation | 277 | 88 | 89 | 0.29x |
| S-expression | 244 | 69 | 70 | 0.23x |
| Compact slice operations (candidate wire form) | 157 | 44 | 45 | 0.14x |
| Next.js `useState` client-hook prose error | 364 | 96 | 95 | 1.00x (error baseline) |
| Era structured failure packet | 122 | 28 | 26 | 0.29x |

Static token counts favor compact slice operations by roughly 3x over pretty JSON and 7x over the Next.js sketch. However, static token size does not guarantee session savings if a compact grammar causes syntax retries. Because of the minification penalty documented in arXiv 2606.01326, Era treats the wire syntax as an empirical question to settle on Day 1 rather than a dogma.

---

## 3. Core architecture: an agent-first language and runtime

**v0.1 status: Partial.** v0.1 has the graph, context commands, checker, repairs, simulator, and HTTP and MCP serving, but not the loop safety gates, and it runs the graph directly instead of compiling it.

Era treats the framework as the agent's working memory, token governor, static checker, repair engine, and verification runtime. Instead of letting an agent grep a repository, edit raw text files, parse prose stack traces, and guess whether a screen works, Era exposes a typed graph interface over both a CLI and a stdio MCP server.

```
Coding agent(s) (Claude Code, Codex, Devin, any MCP client)
       |
       v
Native loop runner & safety gates
  (shadow mode, trust gate, risk gates, budgets, stop-on-repeat x2)
       |
       v
Context & mutation interface
  (L0/L1/L2 manifest, --budget N, --since <rev>, slice ops, cost ledger)
       |
       v
Sharded domain graph (canonical JSON IR, one small file per node)
  (bounded modules, contracts, entities, auth, actions, screens, accept)
       |
       v
Incremental checker & blast-radius engine
  (subgraph validation, contract boundaries, entropy & pyramid audit)
       |
       +---[errors]---> <150-token failure packet & framework-applied `fix --apply`
       |
       +---[ok]-------> Incremental deterministic build
                         (zero-dep Node 22.18+, native .ts, node:sqlite,
                          dual HTTP + MCP serving, server-rendered HTML/forms)
                               |
                               v
                        Headless full-stack simulator
                         (seeded SQLite, frozen clock, API + a11y-tree checks)
                               |
                               v
                        Proof receipts (tiny pass/fail per criterion)
                               |
                               +---[fail]--> next loop turn (or rollback)
                               +---[pass]--> Review card & Gardener view
```

### 3.1 Sharded domain graph and Day-1 syntax bake-off

**v0.1 status: Partial.** The graph, both edit formats, and the ban on comment prose work, but the bake-off compared only token counts and valid edits, not live agent accuracy or cost.

The canonical source of truth in Era is a typed, versioned domain graph stored on disk as normalized JSON IR, partitioned into bounded modules with one small file per node. Every entity, access policy, action, screen, acceptance criterion, and loop is a first-class graph node with a stable identifier and explicit dependency edges.

To separate storage durability from agent token efficiency, Era distinguishes the canonical JSON storage IR from the agent-facing authoring syntax. A full-stack feature in the compact slice-operation syntax looks like this:

```text
domain tasks
entity user email:str!
entity task title:str! done:bool=false owner:user | owner
action signup op=create entity=user route=/api/signup policy=any
action mine op=list entity=task route=/api/tasks
action create op=create entity=task route=/api/tasks
screen home @/tasks + list mine fields=title,done + form newTask action=create fields=title:str!
ok add-task: call signup email="a@x.com" as u ; user $u ; call create title="Buy milk" => mine has title="Buy milk" ; view /tasks contains "Buy milk"
```

In 128 `o200k` tokens, those eight lines declare the user and task entities, an owner-only read and write access policy, the server routes, the list query, the creation form, and an end-to-end acceptance test. The 44-token candidate form measured in Section 2.2 was a sketch from before the build. It left out the user entity, sign-up, and each action and route, which the real syntax spells out. Common CRUD operations use declared implementations generated directly from the graph with zero hand-written handler boilerplate.

Because arXiv 2606.01326 showed that over-compressed syntax can reduce resolution accuracy, Week 1 Day 1 runs a controlled syntax bake-off before locking the authoring interface. The bake-off pits the compact slice-operation syntax against readable JSON Patch operations on identical full-stack edit tasks, measuring both total session tokens and first-pass accuracy. Era locks whichever representation achieves lower total cost per passing task.

Two v1 design rules keep the graph honest. First, the schema rejects unenforced comment prose: free-text intent cannot be machine-checked, spends tokens on every read, and gives agents an escape hatch for rationalizing shortcuts, so intent must be expressed through checked acceptance criteria instead. Second, the bake-off also scores zero-nuance constructs alongside token count and first-pass accuracy: every construct in the chosen syntax must have exactly one unambiguous correct use, because constructs with several valid readings invite divergent agent interpretations.

### 3.2 Tiered O(1) manifest, dependency context packs, and hard token budgets

**v0.1 status: Partial.** The three views exist as `era map`, `era domain`, and `era context`, but they show one-line summaries instead of full specifications, only `era context` takes `--budget`, and `era stats` does not record input, cached, or output tokens.

Agents in Era do not browse source files or run repository-wide grep. Instead, the framework serves structured views derived directly from the dependency graph:

- **L0 Root Map (~200 to 400 tokens):** Lists module names, one-line purposes, exported symbols, cross-module import edges, and current revision numbers.
- **L1 Module Manifest (~300 to 600 tokens):** Lists the nodes inside one module alongside the exact signatures of imported symbols.
- **L2 Dependency Context Pack:** For any target node or action (`era context tasks.create`), the framework computes the exact 1-hop dependency closure (the action specification, its handler if custom, the entities and access rules it touches, and any failing acceptance criteria).

Every CLI and MCP command enforces a hard `--budget N` token cap. When a response exceeds `N` tokens, the framework drops lowest-priority fields first, guarantees that the required identifiers and errors remain intact, and returns a continuation cursor for the omitted tail. A built-in cost ledger (`era stats`) records input, cached, and output tokens per command, task, and loop run.

### 3.3 Append-only revision deltas (`--since <rev>`)

**v0.1 status: Partial.** Every edit raises the revision number, and `--since` narrows `era context`, `era check`, and `era verify`, but it takes a plain number such as `1201`, and edits cannot use it.

Multi-turn coding sessions suffer from compounding context growth (5.3x in arXiv 2611.20873). Every mutation in Era increments a monotonic graph revision number. When an agent queries state or submits an edit with `--since <rev>`, the framework returns only the semantic nodes and receipts that changed after `<rev>`. Replies stay small and append-only, which preserves prefix stability for LLM prompt caches while curbing context growth across turns.

### 3.4 Compact failure packets and framework-applied repairs (`fix --apply`)

**v0.1 status: Partial.** Failure packets work and `era fix --apply` repairs four kinds of error, but the suggested repair is a text hint instead of a typed operation, and the `E_CLIENT_HOOK` packet below is an illustration, not a real v0.1 error.

When a check fails, Era never dumps raw compiler prose or stack traces. It returns a structured failure packet capped below 150 tokens containing four fields: a stable error code, the offending node ID, a minimal counterexample, and a typed repair operation. For example, a 96-token Next.js client-hook error compresses into a 28-token packet:

```text
E_CLIENT_HOOK tasks.form: useState in server node; fix: move interactive part to client node | op: split tasks.form client
```

Because repair operations are typed graph mutations rather than prose hints, routine mechanical repairs can be executed directly by the framework via `era fix --apply`. In v0.1 these are missing exports, missing imports, actions that declare more than one mode, and most cases of one name used for two kinds of node. Missing auth policy defaults, schema-to-form field mismatches, and unused node cleanup are planned. The framework applies the repair and re-runs the checker in a single step, spending zero agent output tokens and avoiding an entire repair turn. Each repair is also written back to the source files the graph was built from, such as `app.era`, so applying them again does not bring the error back. An edit that reuses a name across kinds is rejected before any node is written.

Every diagnostic message and every `fix --apply` repair must target the root cause rather than patch around the symptom. The rule binds the declarative graph and the verified TypeScript escape hatch alike: a repair that quiets a failing check without correcting the node that produced it is rejected.

### 3.5 Browser-free server-rendered HTML and headless accessibility-tree proof receipts

**v0.1 status: Partial.** `era verify` runs API and page checks in memory with a fixed clock and no browser, but the database starts empty, forms are checked for their fields and never submitted, and nothing forces a run before `era build`.

Verification in Era is mandatory, deterministic, and full-stack. Rather than compiling v1 screens to a heavy client-side single-page application that demands a headless browser and screenshots, v1 compiles screens to server-rendered HTML with standard HTML forms.

The built-in headless simulator boots the compiled application in-process against a seeded in-memory SQLite database with a frozen clock. It executes both API assertions and UI flows (opening routes, filling form fields, submitting forms, and inspecting the resulting accessibility tree) directly against the server-rendered output. Each acceptance criterion returns a compact proof receipt (pass/fail status, assertion ID, and a minimal diff on failure) with zero screenshot tokens and zero browser-timing flakes. Real-browser verification remains an optional deeper check, not the inner-loop bottleneck.

### 3.6 Verified pure-TypeScript escape hatch and zero-dependency runtime

**v0.1 status: Partial.** TypeScript handlers run on Node 22.18+ with no dependencies and cannot import framework internals, but their declared inputs, outputs, and effects are not checked against the code.

Declarative graphs hit a ceiling when applications need custom business logic, external API calls, or complex calculations. Era handles custom logic through small, pure TypeScript handler functions referenced by graph nodes. Each handler declares its typed inputs, outputs, and allowed effects (such as database reads, writes, or outbound HTTP) and cannot import framework internals. The checker verifies that the handler matches its graph contract before compilation.

The v1 runtime targets Node 22.18+ using native `.ts` execution and the built-in `node:sqlite` module, with zero external npm dependencies in the core runtime. Zero dependencies eliminate package-version drift against LLM training data and remove build-step latency from the edit-check-verify loop.

### 3.7 Dual HTTP and MCP serving

**v0.1 status: Partial.** `era serve` offers every action as an MCP tool and every action with a route over HTTP, under the same policies, but it does not validate MCP calls against the published schemas.

Applications built with Era serve both human users and end-user AI agents from a single definition. When `era serve` boots a compiled application, every declared action is exposed both as a typed HTTP endpoint (backing the server-rendered UI and standard API clients) and as a schema-validated MCP tool. End-user agents interact with the running app through the same auth policies and invariants that govern human HTTP requests, with no duplicate wrapper layer.

---

## 4. Scaling to massive agent-written codebases

**v0.1 status: Partial.** v0.1 has modules, one file per node, tiered views, blast-radius queries, and scoped checks, but no build cache, agent coordination, or cleanup checks.

Because coding agents generate entities, actions, and screens far faster than human engineering teams, an agent-built application can reach hundreds of entities and thousands of screens in weeks. Both conventional file trees and naive single-file specifications collapse at that scale: flat manifests overflow context windows, global spec files cause merge conflicts between parallel agents, full test suites slow to a crawl, and dead code accumulates unchecked.

Era treats massive-codebase manageability as a core architectural invariant. The goal is O(1) agent cost per change: the tokens and wall time required to modify a feature should depend on the size of the feature's dependency closure, not on the total size of the application.

### 4.1 Bounded modules with enforced public contracts

**v0.1 status: Partial.** Using another module's node without an export and an import is a check error, but modules can depend on each other in a cycle.

The application graph is partitioned into explicit bounded modules (for example, `auth`, `billing`, `tasks`). Each module declares its public exports (entities, actions, events, and types) and its explicit imports from other modules. Reaching into another module's private internal nodes is a compile-time error, and the module dependency graph is checked to stay acyclic.

### 4.2 One small file per node for clean git merges

**v0.1 status: Built.** Each node is its own JSON file, and two branches that add different actions to one module merge cleanly, although the `app.era` source that agents edit is a single file by default.

Rather than storing the entire application in one monolithic `era.json` file, Era serializes the graph as one small canonical file per node under its owning module directory. Storing one node per file produces three practical benefits at scale: git diffs read as changes to named semantic nodes rather than noisy line offsets, standard git merges stay clean without custom merge drivers, and two agents editing different actions in the same module rarely touch the same file.

### 4.3 Tiered O(1) progressive manifest

**v0.1 status: Partial.** All three views work, but the root map is not constant in size: it measured 72, 171, and 666 tokens at 2, 5, and 20 modules in the scale benchmark.

Context loading never scales linearly with repository size. An agent starting a task reads only the L0 Root Map (~200 to 400 tokens, even in a 500-entity or 10,000-node app), expands the L1 manifest of the single module it needs (~300 to 600 tokens), and requests a budgeted L2 dependency context pack for the target node:

```text
# L0 Root Map (stays ~250 tokens even in a 500-entity app)
domains:
  auth     [exports: User, session.verify]                     rev:412
  billing  [imports: auth.User | exports: Plan, charge.create] rev:889
  tasks    [imports: auth.User | exports: Task, tasks.mine]    rev:1204

# Agent zooms into one module + exact dependency pack (--budget 1200)
$ era context tasks.create --budget 1200 --since rev:1201
```

### 4.4 Exact blast-radius queries (`era impact`)

**v0.1 status: Built.** `era impact` lists every node that depends on the ones you name, and picks out the affected screens and acceptance criteria.

Before changing a shared entity field, access policy, or exported action signature, an agent runs `era impact <node>`. Because every reference is a typed edge in the graph, the framework returns the exact downstream subgraph of affected modules, actions, screens, and acceptance criteria. Agents know the exact blast radius of a breaking change before making it, eliminating brittle repo-wide text searches.

### 4.5 Incremental subgraph check, compile, and verify

**v0.1 status: Partial.** `era check --since` and `era verify --since` cover only the affected nodes, but nodes are not content-addressed, results are not cached, and there is no compile step.

Every node in Era is content-addressed by its normalized definition and its dependency hashes. When a change touches a node, type-checking, code generation, and headless proof-receipt verification execute only on the affected subgraph. Untouched modules are served from cache at zero wall-time cost and zero token cost.

### 4.6 Per-worktree isolation and parallel agents

**v0.1 status: Partial.** Each worktree has its own local database and `era verify` runs in memory, but agents cannot claim modules and stale writes are not rejected.

Multiple coding agents can work concurrently on the same Era repository without colliding on global state. Each agent claims a module scope, submits revision-checked operations that reject stale writes if the target node moved, and runs verification against an isolated per-worktree SQLite database (building on the isolation pattern popularized by Wasp and OpenTide's task forks).

### 4.7 Automated growth hygiene and dead-node loops

**v0.1 status: Planned.** v0.1 has no hygiene checks.

Agents frequently add new code without removing superseded paths. Era includes built-in structural hygiene checks that flag unreachable nodes, unused entity fields, duplicate actions sharing identical inputs, outputs, and effects, oversized modules exceeding a configurable node limit, and rules still enforced only in prose. Each hygiene finding carries a typed repair operation (merge, delete, or split) so a scheduled cleanup loop can keep large agent-written repositories compact over time.

---

## 5. Native software-factory loops

**v0.1 status: Partial.** v0.1 has a basic loop that a person starts, with budgets, stop conditions, and rollback, but no triggers, trust gates, or human review.

External automation tools such as Warp Factories, Claude Code routines, and Devin run coding loops outside the application, treating the repository as an opaque folder of files. Era makes the software-factory loop a first-class node declared inside the application graph, governed by the same checker, budgets, and proof receipts as application code.

This design follows Lauren Tan (poteto)'s December 11, 2026 engineering stream with Matt Palmer ("Software factories, the future of engineering, and mindset"). Tan defines a factory plainly at 0:48:22:

> "That's really a factory. It's just it's just a trigger."

Her core warning is that quality must precede throughput. Wiring an automated trigger onto a low-trust loop produces "a thousand pull requests that are all crap" and burns tokens without shipping reliable software. The path to reliable automation is moving engineering rules out of prose (`AGENTS.md`, skills, human review comments) up into deterministic checks enforced by the codebase itself.

### 5.1 Declared loops

**v0.1 status: Partial.** A loop node stores a module, budgets, stop conditions, and an agent command, and `era loop` has only `list` and `run`, which checks and verifies each turn without fuzzing.

A loop node inside the Era graph declares its module scope, trigger, context pack, pluggable coding agent, verification ladder, merge gate, token and turn budgets, stop conditions, and rollback behavior:

```text
loop fix-tasks
  domain  tasks
  trigger manual | on:test.failed
  context pack:failing --budget 2000
  agent   pluggable (claude, codex, mcp)
  verify  check > receipts > fuzz(200)
  gate    auto:[spec, handler] | human:[auth, schema, contract]
  budget  6 turns | 40k tokens
  stop    all receipts pass | budget hit | same failure x2
  mode    shadow (enable requires >=10 runs @ >=90% pass)
  on-stop checkpoint rollback on fail + review card
```

The CLI drives loops with `era loop run`, `era loop replay`, and `era loop stats`. The verification ladder always executes cheap deterministic checks first (graph check, then incremental compile, then subgraph proof receipts, then schema-based property fuzzing) so expensive checks run only on candidates that pass cheaper gates.

### 5.2 Shadow mode and the 10-run / 90% trust gate

**v0.1 status: Planned.** v0.1 has no shadow mode, and `era loop run` edits the graph directly.

Every newly declared loop starts in shadow mode. In shadow mode, the loop runs on triggers, generates patches, executes the full verification ladder, and logs an evidence bundle, yet applies nothing to the repository. Running `era loop enable` is rejected by the framework until the loop meets its configured trust bar: by default, at least 10 shadow runs with a 90% or higher pass rate. Automation must earn write access through measured reliability.

### 5.3 Risk-based human gates

**v0.1 status: Planned.** v0.1 has no approval gates or review inbox.

Not every change carries the same blast radius. Era attaches risk-based gates to loop outputs:

- **Auto-apply tier:** Low-risk specification and pure handler fixes that pass all checks, proof receipts, and property tests apply automatically without blocking on a human.
- **Human-approval tier:** Changes touching authentication policies, database entity schemas, or exported cross-module contracts always pause in a review inbox with an evidence bundle (semantic diff, proof receipts, fuzzing summary, and token cost).

### 5.4 Stop-on-repeat and checkpoint rollback

**v0.1 status: Partial.** Turn limits, token budgets, stop-on-repeat, and rollback work, but agent output that Era cannot parse ends the run without a rollback.

Autonomous loops waste the most money when an agent gets stuck oscillating on the same error. Era enforces hard turn caps, hard token budgets, and a stop-on-repeat rule: if a loop hits the identical failure packet code and node twice (`same failure x2`), the runner halts immediately, rolls the graph back to the last passing checkpoint revision, and emits a compact review card explaining the blocker.

### 5.5 Rule enforcement audit (`era pyramid`)

**v0.1 status: Planned.** v0.1 has no `era pyramid` command and does not track how rules are enforced.

To operationalize Tan's rule-enforcement pyramid, Era tracks engineering rules in the graph alongside the layer that enforces each rule: prose, agent verification, deterministic check, or codebase design. Running `era pyramid` lists every rule still enforced only by prose, calculates the recurring token cost of injecting that prose into agent prompts, and suggests the deterministic check or schema constraint that can replace it.

The audit also pushes repeated failures up the enforcement ladder. When a loop stops on the same failure packet twice under the stop-on-repeat rule or a human rejects the same change pattern twice in the gate inbox, Era drafts a deterministic check for that failure and queues it for human approval; once approved, it sweeps existing violations with `fix --apply`. Legacy anti-patterns get repaired once instead of being copied forward by future agents.

### 5.6 Read-mostly Gardener view (`/_era/garden`)

**v0.1 status: Planned.** v0.1 does not serve `/_era/garden`.

Humans remain on the loop without reading raw generated source files. Era serves a built-in read-mostly dashboard at `/_era/garden` displaying the L0 module map, check and proof-receipt health, the `era pyramid` prose-rule audit, active and shadow loop statistics, the token cost ledger, and the human gate inbox. Two projections are generated automatically from the graph with no extra authoring: a user-POV feature map derived from screens, routes, and acceptance criteria that lets agents resolve vague requests to exact node IDs, and auto-drawn screen and flow statecharts that give humans a faster review surface. The dashboard permits only governance writes: approving or rejecting gated changes and toggling loops.

---

## 6. Public benchmark and falsification criteria

Architecture arguments do not count until measured against real baselines. Before expanding Era beyond its core MVP, Week 1 concludes with a locked, reproducible public benchmark. Every performance target listed below is an **unmeasured pre-build hypothesis** designed to be falsified if Era fails to beat existing stacks.

### 6.1 Baselines and benchmark suite

Era will be benchmarked head-to-head against two baselines:

1. **Next.js 16 + Drizzle ORM:** The dominant human-first full-stack TypeScript baseline.
2. **ArtScript:** The closest compact-syntax agent-oriented web baseline, which already claims roughly half the token cost of React or Next.js.

The same coding agent (Claude Code, pinned to a single model version) will build and modify 4 to 6 standard full-stack applications across all three stacks, with at least 3 independent runs per task to account for LLM variance:

- A task manager (to-do list with owner-scoped items and status toggles)
- A booking form (validated date/slot submission, conflict checks, and confirmation state)
- A small analytics dashboard (filtered queries, summary aggregates, and detail views)
- A multi-entity CRUD application with authentication and role-scoped access rules

All implementations will be graded against identical held-back acceptance tests that the coding agent never sees during development.

### 6.2 Cache-aware cost accounting

Because cached reads represent 94.8% of API-reported tokens in multi-turn sessions (arXiv 2611.20873), reporting a single blended token count hides real dollar cost. The benchmark runner will record and publish raw logs containing:

- Uncached input tokens
- Cached input tokens
- Output tokens
- Total USD cost computed from published model pricing
- Number of agent turns
- Context growth curve across turns
- Wall-clock time
- Verification tokens (tracked separately)
- Verification wall-clock time
- Held-back acceptance test pass rate

### 6.3 Scale benchmark (10 / 100 / 1,000 screens)

To test Era's large-codebase architecture directly, the benchmark includes a synthetic scale suite. The runner generates valid applications at three sizes: 10 screens, 100 screens, and 1,000 screens. It then applies the same 5 feature and bug-fix changes at each scale and measures tokens per change and check/verify wall time.

### 6.4 Explicit hypotheses and falsification criteria

Table 2 states the projected mechanism for each cost driver and the exact pre-build targets that define success or failure in Week 1.

| Dimension | Projected mechanism in Era | Unmeasured pre-build hypothesis / Week-1 target | Falsification condition |
| :--- | :--- | :--- | :--- |
| Cost vs. Next.js 16 + Drizzle | O(1) manifest, context packs, slice ops, `fix --apply`, browser-free receipts | At least 50% fewer total tokens and lower USD cost at equal or higher pass rate | Fails if token reduction is below 50% or pass rate drops below Next.js baseline |
| Cost vs. ArtScript | Graph-owned context budgets, revision deltas, framework-applied repairs, headless receipts | At least 25% lower USD cost per working app at equal or higher pass rate | Fails if USD cost is not at least 25% below ArtScript at equal pass rate |
| Large-codebase scaling | Bounded modules, one file per node, L0/L1/L2 manifest, incremental subgraph checks | Flat tokens per change and bounded check time across 10, 100, and 1,000 screens | Fails if tokens per change climb meaningfully with screen count |
| Authoring syntax | Day-1 bake-off: compact slice ops vs. readable JSON Patch | Lower total cost per passing task without incurring a minification pass-rate drop | If slice ops hurt pass rate, fall back to readable JSON Patch immediately |

If Era misses these bars in Week 1, the raw logs and failure analysis will be published alongside the code rather than hidden.

---

## 7. Early measured results (v0.1)

This section reports the first live runs of the Section 6 benchmark against the v0.1 implementation. Era cost less than both baselines with both agents. It met the ArtScript cost target with one agent and missed the Next.js target with both.

### 7.1 Setup

Each agent built four full-stack apps (`todo`, `booking`, `dashboard`, and `crud-auth`) on Era, Next.js 16 + Drizzle, and ArtScript, with three runs per app on each stack. That is 36 runs per agent. The two agents were Claude Opus 4.5 through Claude Code and GPT-6.3-Astra through Codex.

The task prompts are stack-neutral and identical across stacks. Each stack also gets its own setup notes covering its conventions and required routes. A run passes only if every step of a held-back HTTP acceptance test passes, and the agent never sees that test. Cost is computed from recorded token usage at published model prices.

The raw results are on GitHub: [live-codex.json](https://github.com/naz3eh/era/blob/f8b7c6a/benchmarks/harness/results/live-codex.json) and [live.json](https://github.com/naz3eh/era/blob/f8b7c6a/benchmarks/harness/results/live.json) (Claude).

### 7.2 Results by stack

**GPT-6.3-Astra (Codex)**

| Stack | Runs passed | Total cost | Runs with cost data | Mean cost per run with data | Mean agent time | Median agent time | Mean verify time |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Era | 12/12 | $4.52 | 11 | $0.41 | 229s | 115s | 165ms |
| Next.js | 11/12 | $6.93 | 10 | $0.69 | 369s | 255s | 1,705ms |
| ArtScript | 11/12 | $7.95 | 10 | $0.79 | 369s | 246s | 196ms |

Five Codex runs ended without reporting token usage, so the cost totals leave them out. Three of them, one per stack, hit the agent timeout, although the apps they left behind passed acceptance. The other two are the only Codex failures: Next.js and ArtScript `dashboard` run 3 both stopped when the Codex account reached its usage limit, 10 seconds into the ArtScript run and 51 seconds into the Next.js run. The unfinished apps then failed every acceptance step. The gap between 12/12 and 11/12 therefore reflects an account limit, not a failure of either stack. The timeouts also inflate the mean times, which is why the table includes medians.

**Claude Opus 4.5 (Claude Code)**

| Stack | Runs passed | Total cost | Mean agent time | Mean verify tokens per run | Mean verify time |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Era | 7/12 | $8.61 | 143s | 172k | 141ms |
| Next.js | 7/12 | $12.74 | 183s | 389k | 1,518ms |
| ArtScript | 9/12 | $11.26 | 164s | 442k | 205ms |

Verify tokens are all the tokens used in agent turns that ran a check, build, test, or HTTP probe command. Verify time is one run of the stack's own command after the agent finishes: `era verify`, `next build`, or `art check`. These commands do different amounts of work.

### 7.3 Runs passed by task

| Task | Codex: Era | Codex: Next.js | Codex: ArtScript | Claude: Era | Claude: Next.js | Claude: ArtScript |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| todo | 3/3 | 3/3 | 3/3 | 2/3 | 2/3 | 3/3 |
| booking | 3/3 | 3/3 | 3/3 | 0/3 | 0/3 | 0/3 |
| dashboard | 3/3 | 2/3 | 2/3 | 3/3 | 2/3 | 3/3 |
| crud-auth | 3/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 |

### 7.4 Results against the Section 6 targets

Section 6.4 set two cost targets: at least 50% below Next.js, stated there as total tokens alongside lower USD cost, and at least 25% below ArtScript in USD cost. Both require an equal or higher pass rate.

| Target | Agent | Total cost vs. baseline | Runs passed (Era vs. baseline) | Outcome |
| :--- | :--- | :--- | :--- | :--- |
| 50% below Next.js | Codex | 34.8% lower | 12 vs. 11 | Missed |
| 50% below Next.js | Claude | 32.4% lower | 7 vs. 7 | Missed |
| 25% below ArtScript | Codex | 43.2% lower | 12 vs. 11 | Met |
| 25% below ArtScript | Claude | 23.5% lower | 7 vs. 9 | Missed |

Comparing mean cost over only the Codex runs with cost data, Era was 40.7% below Next.js and 48.3% below ArtScript, which leaves both Codex outcomes unchanged. Measured in tokens, the Next.js target was also missed: Era used 42.2% fewer total tokens with Claude and 17.6% fewer tokens per run with data on Codex.

### 7.5 Caveats

- **Small sample.** Three runs per app, stack, and agent is too few to treat small differences as real.
- **Tuned on the same tasks.** An earlier 36-run round on these four apps was used to clarify the task prompts and fix gaps in Era before the runs reported here, so these results do not show how Era performs on tasks it was not tuned on.
- **ArtScript passed more Claude runs than Era,** 9 to 7. Era tied with Next.js.
- **`era verify` did not pass in any of the 12 Claude runs,** including the 7 that passed acceptance. The harness cut off the command output and deleted the workspaces, so most of the causes cannot be recovered. One is known: in `crud-auth` run 3, Era rejected `app.era` for using one name twice, which left no app to verify. While investigating, we found and fixed a bug in `era verify`. Acceptance criteria that expected a rejection, such as a 401 for a bad password, always failed, and expected status codes were never compared. That bug may explain some of the other failures, but we cannot confirm it, and the runs were not repeated after the fix. The 141ms figure measures how long the command took, not how long a passing check takes.
- **A second Era bug may have caused some of the 6 failed Era builds on Claude.** `era fix --apply` repaired the graph but not `app.era`, and the harness applied `app.era` again after the agent finished, which brought the repaired errors back. The saved output does not show which builds this affected, if any, and the `crud-auth` run 3 build failed because of the reused name instead. Both the command and the harness are now fixed, and the runs were not repeated.
- **Codex has no verify-token or context-curve data.** Its CLI does not report usage per turn, so the verify-token comparison rests on Claude alone.
- **Agents used Era only through its CLI.** These runs do not test the MCP interface.

---

## 8. Roadmap and open design questions

Era follows a three-phase plan that tests the core economic hypothesis before investing in full factory automation or production adapters. Phase 1 has produced the v0.1 implementation and the first benchmark results in Section 7. The day-by-day list below is the original Phase 1 plan. Phases 2 and 3 are not part of v0.1.

### 8.1 Phased build plan

- **Phase 1: Lean Week-1 MVP and public benchmark (Days 1 to 7).**
  - *Day 1:* Define the sharded domain-graph IR (one file per node, with unenforced comment prose rejected at the schema level), explicit module contracts, and L0/L1/L2 manifest. Run the Day-1 syntax bake-off comparing compact slice operations against readable JSON Patch on token count, first-pass accuracy, and zero-nuance construct clarity.
  - *Days 2 to 3:* Build the incremental subgraph checker, `era impact` blast-radius analyzer, `<150`-token failure packets, `era fix --apply` restricted to root-cause repairs (including inside the TypeScript escape hatch), and the deterministic compiler emitting a zero-dependency Node 22.18+ and `node:sqlite` full-stack app (HTTP, server-rendered HTML/forms, and MCP tool serving).
  - *Day 4:* Expose CLI and stdio MCP tools with hard `--budget N` caps, `--since <rev>` append-only deltas, declared CRUD implementations, and the `era stats` cost ledger.
  - *Day 5:* Build the incremental headless full-stack simulator (seeded SQLite, frozen clock, API and accessibility-tree assertions) returning compact proof receipts.
  - *Day 6:* Implement the minimal manual-trigger native loop (module scope, turn/token budgets, stop-on-repeat x2, checkpoint rollback, review card) and execute the 10 / 100 / 1,000-screen scale stress test.
  - *Day 7:* Run the locked benchmark against Next.js 16 + Drizzle and ArtScript across the 4 to 6 full-stack apps (>=3 runs per task) and publish raw logs and results.
- **Phase 2: Safe software factory and Gardener UI (post-benchmark).** Add shadow-mode trust gates (10 runs at >=90% pass rate), risk-based human gates, schema-based property fuzzing, the `era pyramid` prose-rule audit with promoted deterministic checks for repeated failures, automated dead-node and duplicate-action hygiene loops, per-worktree parallel agent SQLite isolation, the read-mostly `/_era/garden` dashboard with an auto-generated user-POV feature map and auto-drawn screen/flow statecharts, and `fix --apply` sweeps of legacy violations once a promoted check is approved.
- **Phase 3: Production scale and runtime portability.** Add real authentication (sessions, sign-in providers, and role-based policies declared in the graph), richer client-side interactive components still verified through the accessibility tree, a PostgreSQL adapter with one-command deployments, structured runtime observability triggers (action errors, failed invariants, and slow actions feeding reproduction loops), and an optional Go runtime port compiling the same canonical graph for higher runtime throughput and a stricter backend compiler.

### 8.2 Open design questions

Three questions remain open after v0.1:

1. **Authoring syntax lock.** Compact slice operations won the Day-1 bake-off on token count, using 549 tokens against 1,881 for JSON Patch across 10 scripted edits. How the two compare on pass rate when live agents write the edits is still unmeasured.
2. **Human visibility boundary.** Beyond `/_era/garden` and generated readable projections of the graph, how much visual specification tooling humans need when agents author almost all edits.
3. **Cross-module transaction semantics.** How multi-module writes compose cleanly without violating strict module boundary encapsulation when Phase 3 introduces PostgreSQL.

---

## References

1. Bai et al. (April 2026). *How do AI agents spend your money?* arXiv:2604.22750. https://arxiv.org/abs/2604.22750
2. *Beyond Resolution Rates* (April 2026). arXiv:2604.02547. https://arxiv.org/abs/2604.02547
3. *Constraint Decay* (May 2026). arXiv:2605.06445. https://arxiv.org/abs/2605.06445
4. *Reducing token usage of state-in-context agents using minification* (June 2026). arXiv:2606.01326. https://arxiv.org/abs/2606.01326
5. *FastContext: training efficient repository explorer for coding agents* (June 2026). arXiv:2606.14066. https://arxiv.org/abs/2606.14066
6. *FlowPlan: reducing the token cost of coding agents* (November 2026). arXiv:2611.13241. https://arxiv.org/abs/2611.13241
7. *Re-Reading Is Not Free* (November 2026). arXiv:2611.20873. https://arxiv.org/abs/2611.20873
8. Klarlabs (July 3, 2026). *800 to 1: where AI coding tokens actually go.* https://klarlabs.de/writing/where-ai-coding-tokens-actually-go/
9. Yeswelab (October 19, 2026). *Browser agents: accessibility tree vs screenshots tokens.* https://yeswelab.com/en/experiments/browser-agents-accessibility-tree-vs-screenshots-tokens/
10. Vercel (January 2026). *AGENTS.md outperforms skills in our agent evals.*
11. Otwell, Taylor (December 1, 2026). *Introducing Laravel for Rust.* Laravel Blog. https://laravel.com/blog/introducing-laravel-for-rust/
12. Laravel (December 2, 2026). *Introducing Laravel for Go.* Laravel Blog. https://laravel.com/blog/introducing-laravel-for-go
13. Tan, Lauren (poteto) & Palmer, Matt (December 11, 2026). *Software factories, the future of engineering, and mindset with Lauren Tan.* YouTube. https://youtu.be/7_kbBlaCQ9k
14. Tan, Lauren (poteto) (November 14, 2026). *All Code Is Slop (Except Mine).* AI Engineer, YouTube. https://youtu.be/O_zcc6Xl12g
15. OpenTide. *Agent-native web framework.* https://opentide.ai/
16. ArtScript. *Agent web language.* https://artscript.dev/
17. Lingot. *Web framework for AI agents.* https://lingot.run/
18. Mandu. *Agent-native fullstack framework.* https://mandujs.com/en
19. Genc, Deniz (November 10, 2026). *Expo launches Exact, a cross-platform UI framework built for AI agents.* https://deniz.in/expo-launches-exact-a-cross-platform-ui-framework-built-for-ai-agents
20. InfoQ (August 6, 2026). *Vercel Labs ships Zero for AI.* https://www.infoq.com/news/2026/08/vercel-ships-zero-ai/
21. Wasp (December 2026). *Web frameworks in 2026: year in review* and Wasp 0.27 release notes.
22. Builder.io. *Agent-Native architecture and README.*
