# Limitations

**Do not deploy a v0.1 app publicly.** Anyone who can reach the server can act as any user. Use it on your own machine, with data you can afford to lose.

## Security

- **The server trusts the caller's email.** Identity comes from the `x-user-email` header or the `?as=` parameter, and nothing verifies it. There are no sessions or tokens.
- **The examples store passwords as plain text,** and their signup response includes the password. Their public signup also accepts a `role`, so anyone can sign up as an admin.
- **Compute over an entity reads every row,** whoever owns it. `era check` reports `E_POLICY_UNSAFE` if that would make private rows public, but a `policy=` you add yourself is taken at its word. To keep each caller to their own rows, [use a list action as the source](guides/compute.md#mind-who-can-see-the-numbers).
- **Handler actions are public unless you add a policy,** even for POST.
- **Forms have no CSRF protection,** and the server has no rate limits.

## Data

- **Types are converted, not validated.** A bad number becomes null unless the field is required, and `date` accepts any text.
- **Lists return at most 100 rows by default.** Pass a higher `limit` to get more. There is no paging.
- **Schema changes only add.** New fields become new columns. Renaming or removing a field leaves the old column behind.

## MCP

- **`era mcp` keeps the handler code it loaded first.** Its app action tools run that version until you restart it. `era_verify` always runs the current code.
- **It has no tool for `era fix --apply`.** Use the CLI for that.
- **`era_apply` changes the graph, not `app.era`.** Copy the edit into the file yourself, or the next `era apply app.era` may undo it.
- No live benchmark has tested an agent working through MCP. The published results used the CLI.

## Repairs

- **`era fix --apply` never repairs `E_FIELD_TYPE`,** the error for an unknown field type. Fix the type yourself. The setup notes given to agents in the benchmark still say otherwise. They are unchanged so that new runs stay comparable.
- It repairs exports, imports, extra action modes and most duplicate names. The [error reference](reference/errors.md) marks each code.

## Features

- **Compute cannot sort.**
- **Declared handler inputs, outputs and effects are not enforced** when the handler runs.
- **`era serve` does not reload.** Restart it after changing the graph or a handler.
- **Loop edits go to the graph, not to `app.era`.** See [Run a loop](guides/loop.md).
- **`era build` output only runs on the machine that built it.**

The [white paper](https://era.naz3eh.com/#8-roadmap-and-open-design-questions) lists what is planned.
