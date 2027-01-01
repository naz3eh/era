# Tiered views and token budgets

Coding agents spend much of their budget reading. Era gives them three views of an app, from wide to narrow, so they can read only what a task needs.

| View | Command | Shows |
| :--- | :--- | :--- |
| Map | `era map` | Each domain, its exports, imports and node counts |
| Domain | `era domain tasks` | Each node in one domain, one line each |
| Context | `era context tasks.create` | One node, what it uses, what uses it, and the criteria that cover it |

```sh
cd examples/todo
era apply app.era > /dev/null
era context tasks.create --budget 1200
```

```text output
context tasks.create rev:1 budget:1200
target:
- tasks.create [action] crud:create rev:1
forward:
- tasks.task [entity] 3 fields rev:1
reverse:
- tasks.tasks [screen] route=/tasks blocks=4 rev:1
accepts:
- tasks.todo-flow [accept] 8 steps rev:1
- tasks.todo-ownership [accept] 8 steps rev:1
```

These views name nodes but don't print their full specs. Read `app.era` or the node's JSON file for those.

## Budgets

`--budget` caps how much `era context` prints. If the output is too long, Era drops the nodes that use the target first, then details, then criteria, and then other nodes. The target itself always stays. A final `# cursor` line means something was left out:

```sh
era context tasks.create --budget 30
```

```text output
context tasks.create rev:1 budget:30
target:
- tasks.create [action] crud:create
# cursor: next:l2 tasks.create --since rev:1
```

The cursor is a marker, not a command. Ask again with a larger budget to see the rest.

`era map` and `era domain` have no budget. The map grows by about one line per domain: in the [scale benchmark](../guides/benchmarks.md#measure-how-it-scales) it took 72 tokens with 2 domains and 666 with 20. Context for the same edits did not grow between 10 and 1,000 screens.

Counts come from Era's built-in approximation, which needs no dependencies. Real model tokenizers give different numbers.

## Only what changed

`--since` narrows three commands to what changed after a revision: `era context`, `era check` and `era verify`. Use it after a small edit to a large app.

Background: [white paper section 3.2](https://era.naz3eh.com/#32-tiered-o1-manifest-dependency-context-packs-and-hard-token-budgets) and [section 3.3](https://era.naz3eh.com/#33-append-only-revision-deltas-since-rev).
