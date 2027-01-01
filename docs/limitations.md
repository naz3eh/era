# Limitations

**Do not deploy a v0.1 app publicly.** Anyone who can reach the server can act as any user. Use it on your own machine, with data you can afford to lose.

## Security

- **The server trusts the caller's email.** Identity comes from the `x-user-email` header or the `?as=` parameter, and nothing verifies it. There are no sessions or tokens.
- **The examples store passwords as plain text,** and their signup response includes the password. Their public signup also accepts a `role`, so anyone can sign up as an admin.
- **Combining an owner policy with another policy exposes every row.** If `list` or `read` on an entity has `who=owner` and also `who=role:admin`, every signed-in user can read every row. Use a [separate admin action](guides/policies.md) instead.
- **Compute actions ignore row ownership.** They read every row of the source entity. Without a policy, anyone can call them.
- **Handler actions are public unless you add a policy,** even for POST.
- **Forms have no CSRF protection,** and the server has no rate limits.

## Data

- **Required fields are not enforced.** `title:str!` marks the form input as required, but the API accepts a create without it and stores null.
- **Types are converted, not validated.** A bad number becomes null, and `date` accepts any text.
- **Send booleans as `true`, `false`, `1` or `0` in JSON.** The text `"true"` is stored as 0. HTML checkboxes send the text `on`, so a ticked checkbox in an Era form is also stored as 0.
- **Lists return at most 100 rows by default.** The limit applies before the owner filter, so an owner can miss rows in a larger table. Pass a higher `limit`.
- **Schema changes only add.** New fields become new columns. Renaming or removing a field leaves the old column behind.

## MCP

Use the CLI. MCP is not ready for coding agents in v0.1:

- `era mcp` lists tools for reading and editing the graph, but ignores the arguments sent to them. `era_apply`, for example, reports success and changes nothing.
- `POST /mcp` on a served app does run the app's actions. It trusts the caller the same way the HTTP API does, and the live benchmarks did not test it.

## Repairs

- **`era fix --apply` never repairs `E_FIELD_TYPE`,** the error for an unknown field type. Fix the type yourself. The setup notes given to agents in the benchmark still say otherwise. They are unchanged so that new runs stay comparable.
- It repairs exports, imports, extra action modes and most duplicate names. The [error reference](reference/errors.md) marks each code.

## Features

- **A compute action cannot use another action as its source.** `era check` accepts it, but calling it fails. Use an entity.
- **Compute cannot sort.**
- **Declared handler inputs, outputs and effects are not enforced** when the handler runs.
- **`era serve` does not reload.** Restart it after changing the graph or a handler.
- **Loop edits go to the graph, not to `app.era`.** See [Run a loop](guides/loop.md).
- **`era build` output only runs on the machine that built it.**

The [white paper](https://era.naz3eh.com/#8-roadmap-and-open-design-questions) lists what is planned.
