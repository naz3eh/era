# JSON Patch

`era apply` also accepts a JSON array of edits, based on [RFC 6902](https://www.rfc-editor.org/rfc/rfc6902). Prefer [slice ops](slice-ops.md): in Era's own comparison, 10 edits took 549 tokens as slice ops and 1,881 as JSON Patch. Use JSON Patch for the few fields that slice ops cannot set.

```sh
cp -R examples/todo my-app
cd my-app
era apply app.era
```

```json title="edit.json"
[
  { "op": "add", "path": "/domains/tasks/entity/label", "value": { "fields": [{ "name": "text", "type": "str", "required": true }] } },
  { "op": "add", "path": "/domains/tasks/policy/label_policy", "value": { "target": "label", "who": "any", "ops": ["list"] } },
  { "op": "add", "path": "/domains/tasks/action/labels", "value": { "op": "list", "entity": "label", "route": "/api/labels", "method": "GET" } },
  { "op": "add", "path": "/domains/tasks/screen/labels-page", "value": { "route": "/labels", "title": "Labels", "blocks": [{ "type": "list", "action": "labels" }] } },
  { "op": "replace", "path": "/domains/tasks/domain.json", "value": { "purpose": "Personal tasks" } },
  { "op": "remove", "path": "/domains/tasks/accept/todo-ownership" }
]
```

```sh
era apply edit.json
era map
```

```text output
applied 6 ops -> rev 2
rev:2
domains:
  auth () exports:[user,user_policy,signup,login] imports:[-] nodes:5 {e1 p1 a2 h1}
  tasks (Personal tasks) exports:[task,task_policy,list,create,update,delete,tasks] imports:[auth] nodes:12 {e2 p2 a5 s2 a1}
```

## Paths

| Path | Edits |
| :--- | :--- |
| `/domains/<domain>/<kind>/<name>` | One node |
| `/domains/<domain>/domain.json` | The domain's `exports`, `imports` and `purpose` |

Paths cannot go inside a node.

## Operations

- `add` and `replace` do the same thing: they write the whole node. `value` is its spec, as listed in [Node kinds and fields](nodes.md).
- For `domain.json`, only the keys you include change.
- `remove` deletes a node and fails if it does not exist. So a patch with `remove` cannot be applied twice.
- `move`, `copy` and `test` are not supported.

Input that starts with `[` is read as JSON Patch. Use `--format` to be explicit.
