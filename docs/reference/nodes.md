# Node kinds and fields

An app is made of nodes. Each has a kind, a name and a spec, and is stored in `domains/<domain>/<kind>/<name>.json`. Its full name is `<domain>.<name>`.

Field names below are the JSON ones. [Slice ops](slice-ops.md) use the same names unless noted.

## Domain

A domain groups nodes. Its `domain.json` has:

| Field | Meaning |
| :--- | :--- |
| `name` | Must match the directory |
| `purpose` | Short text shown by `era map` |
| `exports` | Node names that other domains may use |
| `imports` | Domains that this one may use |

Using a node from another domain needs both: the other domain exports the node, and yours imports the domain.

## entity

A table. Every entity also gets an integer `id`.

| Field | Meaning |
| :--- | :--- |
| `fields[].name` | Field name. `id` is reserved |
| `fields[].type` | `str`, `text`, `date`, `int`, `float`, `bool`, or the name of an entity |
| `fields[].required` | Written `!`. A create or update that leaves it blank gets a 400 with [`E_REQUIRED`](errors.md#e_required) |
| `fields[].default` | Written `=value`. Used when a create leaves the field out |

- `str`, `text` and `date` are all stored as text. `bool` is stored and returned as 0 or 1, and `true`, `"true"`, `"on"` and 1 all count as 1.
- A field with an entity type, such as `owner:user`, stores that row's `id`.
- A field named `owner` has a special meaning in [policies](policies.md).
- An entity named `user` is where Era looks up [the caller](http.md#who-is-calling). Have only one in the app.
- The table is named `<domain>_<entity>`, and any character other than a letter, digit or `_` becomes `_`.

Ending the line with `| <who>` also creates a policy node named `<entity>_policy` that covers all five operations.

## policy

Who may use an entity or an action. See [Policies](policies.md).

| Field | Meaning |
| :--- | :--- |
| `target` | An entity or action. Written `on <target>` |
| `who` | `any`, `auth`, `owner` or `role:<name>` |
| `ops` | Any of `read`, `create`, `update`, `delete`, `list` |
| `fields` | Accepted but has no effect in v0.1 |

## action

Something a caller can do. It needs exactly one of `op`, `handler` or `compute`.

| Field | Meaning |
| :--- | :--- |
| `op` | `list`, `get`, `create`, `update` or `delete` |
| `entity` | The entity that `op` works on |
| `handler` | A handler node. See [Write a custom handler](../guides/handlers.md) |
| `compute` | A JSON object. See [Compute](compute.md) |
| `route` | HTTP path. Use `:name` for a parameter. Without a route, the action can still be used by screens, handlers, criteria and MCP |
| `method` | `GET` or `POST`. By default, `POST` for `create`, `update` and `delete`, and `GET` for everything else, including handlers |
| `policy` | An inline `who` value, or the name of a policy node |
| `input` | Parameter names and types, shown to MCP clients. JSON Patch only |

## screen

A server-rendered page.

| Field | Meaning |
| :--- | :--- |
| `route` | Path of the page. Written `@/path` |
| `title` | Page title. The screen's name by default. JSON Patch only |
| `blocks` | What the page shows, in order |

| Block | Shows |
| :--- | :--- |
| `text "..."` | A paragraph |
| `list <action> fields=a,b` | A table of the action's rows. Without `fields`, every column except `id` |
| `detail <action>` | The fields of one row. The action is called without input |
| `form <name> action=<action> fields=a:str!,b:int submit="Save"` | A form that sends to the action's route |

Input types follow the field type: `int` and `float` give a number input, and `bool` gives a checkbox. An unticked checkbox is saved as 0. Submitting a form shows the action's JSON response.

## accept

An acceptance criterion, run by `era verify`. Its one field is `steps`. See [Acceptance steps](slice-ops.md#acceptance-steps).

## handler

A TypeScript function. See [Handler ctx](handler-ctx.md).

| Field | Meaning |
| :--- | :--- |
| `file` | Path from the app root |
| `entry` | Exported function to call, `handle` by default |
| `inputs`, `outputs` | Names and types, for readers only. Not checked |
| `effects` | Any of `db.read`, `db.write`, `http`, `clock`. Not enforced |

## loop

Settings for `era loop run`. See [Run a loop](../guides/loop.md).

| Field | Meaning |
| :--- | :--- |
| `domain` | Domain whose listing the agent is given |
| `budget.turns`, `budget.tokens` | Limits. Written `turns=` and `tokens=` |
| `agent` | Command to run when `--agent-cmd` is not given. JSON Patch only |
| `stop` | Which stop conditions to use. JSON Patch only |
