# Return HTTP errors

Return `ctx.fail(status, code, message)` from a handler to send an error. This guide adds a "rename task" action that rejects bad input.

```sh
cp -R examples/todo my-app
cd my-app
```

Save this as `handlers/rename.ts`:

```ts title="handlers/rename.ts"
export async function handle(input, ctx) {
  const title = String(input.title ?? '').trim();
  if (!title) return ctx.fail(400, 'E_TITLE', 'title is required');

  const task = ctx.db.get('SELECT * FROM tasks_task WHERE id = ?', [Number(input.id)]);
  if (!task) return ctx.fail(404, 'E_NO_TASK', 'no such task');
  if (task.owner !== ctx.user.id) return ctx.fail(403, 'E_NOT_YOURS', 'not your task');

  ctx.db.run('UPDATE tasks_task SET title = ? WHERE id = ?', [title, task.id]);
  return { id: task.id, title };
}
```

`return` matters: `ctx.fail` builds a response and does not stop the function.

Connect it, and test each case. `=> status N` checks the status of the call before it:

```sh
cat >> app.era <<'ERA'
handler renameImpl file=handlers/rename.ts effects=db.read,db.write
action rename handler=renameImpl route=/api/tasks/rename method=POST policy=auth
accept rename-task: call auth.signup email="r@x.com" pass="pw" as u ; user $u ;
  call tasks.create title="Old" as t ;
  call tasks.rename id=$t.id => status 400 ;
  call tasks.rename id=999 title="New" => status 404 ;
  call tasks.rename id=$t.id title="New" => status 200 ;
  => tasks.list has title="New"
ERA
era apply app.era
era verify
```

```text output
applied 19 ops -> rev 1
PASS tasks.rename-task (1.5ms)
PASS tasks.todo-flow (0.7ms)
PASS tasks.todo-ownership (0.2ms)
3/3 receipts pass verify=9.2ms
```

## What the caller sees

```sh serve
era serve --port 3000
```

```sh
curl -s -X POST localhost:3000/api/signup -H 'content-type: application/json' -d '{"email":"ada@example.com","pass":"pw"}' > /dev/null
curl -s -w ' (%{http_code})' -X POST localhost:3000/api/tasks/rename -H 'content-type: application/json' -H 'x-user-email: ada@example.com' -d '{"id":1}'
```

```text output
{"error":"E_TITLE","message":"title is required"} (400)
```

## Other ways to respond

- For a success status other than 200, return `{ status: 201, body: {...} }`.
- A plain value is sent with status 200. Don't give a plain object a numeric `status` field, because Era reads that as the HTTP status.
- A thrown error becomes status 500 with the code `E_HANDLER`, and the caller sees its message. Return `ctx.fail` for anything you expect.

Era's own codes start with `E_`. Yours can be any text. The [error reference](../reference/errors.md#errors-from-a-running-app) lists Era's.
