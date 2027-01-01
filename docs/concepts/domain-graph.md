# The domain graph

An Era app is a graph. Entities, policies, actions, screens, criteria, handlers and loops are its nodes, and each reference from one to another is an edge. Every node is one small JSON file:

```sh
cd examples/todo
find domains/tasks -type f | sort
```

```text output
domains/tasks/accept/todo-flow.json
domains/tasks/accept/todo-ownership.json
domains/tasks/action/create.json
domains/tasks/action/delete.json
domains/tasks/action/list.json
domains/tasks/action/update.json
domains/tasks/domain.json
domains/tasks/entity/task.json
domains/tasks/policy/task_policy.json
domains/tasks/screen/tasks.json
```

This is what makes the rest of Era work:

- **Changes stay small.** Two agents editing different actions touch different files, and a diff names the node that changed.
- **Mistakes show up early.** Every reference is known, so `era check` can find a screen that uses a missing action before anything runs.
- **Impact is a lookup, not a search.** `era impact auth.user` follows the edges backwards and lists everything that depends on `user`.

## Domains are boundaries

Nodes belong to a domain, such as `auth` or `tasks`. A domain can only use another domain's nodes if that domain exports them and this one imports it. The rule keeps a large app in parts that can be read one at a time.

## You edit text, not the files

The files are output. You write [slice ops](../reference/slice-ops.md) in `app.era`, and `era apply` updates the graph. The text is shorter for an agent to write, and the graph is easier for tools to check.

Each apply raises the graph's revision number. `era context tasks.create --since 3` lists only what changed after revision 3. Revisions are kept in `.era/`, which the repo does not commit, so a fresh clone starts again at 0.

## No comments in the graph

Era rejects free-text notes in a node. A note cannot be checked, so it can quietly become wrong. Write the intent as a policy or an acceptance criterion, which can.

Background: [white paper section 3.1](https://era.naz3eh.com/#31-sharded-domain-graph-and-day-1-syntax-bake-off) and [section 4](https://era.naz3eh.com/#4-scaling-to-massive-agent-written-codebases).
