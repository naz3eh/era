# Framework-applied fixes

Some mistakes have one obvious correction. If `tasks` uses `auth.user` and `auth` does not export it, the answer is to export it. Making an agent work that out costs a turn, so `era fix --apply` does it.

## Packets

Each error is a short *failure packet* rather than a stack trace:

```text
E_NOT_EXPORTED team.notes: team.notes references app.note, but app does not export "note" | ce="app.note" | fix: add "note" to domains/app/domain.json exports
```

It has a stable code, the node to change, the value that caused the error (`ce`), and a suggested fix. Era shortens packets that exceed 140 tokens by its own count.

## Where it stops

Era repairs a mistake only when it can do so without guessing. It will not choose between an entity and an action that share a name, because a policy might then protect the wrong one. It will not guess what `title:string` should be. Those go back to you with a packet.

Repairs change the cause. Nothing is suppressed, and Era checks the graph again after each round.

## The source changes too

Era remembers which files you applied and writes each repair back to them. Otherwise, the next `era apply app.era` would bring the mistake back.

To use it, see [Fix errors with era fix --apply](../guides/fix.md). The [error reference](../reference/errors.md) shows which codes it repairs.

Background: [white paper section 3.4](https://era.naz3eh.com/#34-compact-failure-packets-and-framework-applied-repairs-fix-apply).
