# Handler ctx

Era calls a handler with two arguments: `handle(input, ctx)`. It can be `async` or not.

## input

One object, made from the query parameters, the body and the route parameters. Later ones win, so a route parameter overrides the body. It is the same object as `ctx.input`.

Era does not validate it. Query and form values are always text. Check and convert what you use.

## ctx

| Name | What it is |
| :--- | :--- |
| `ctx.input` | The same as `input` |
| `ctx.user` | The caller as `{ id, role, entity }`, or `null`. `entity` is the full name of the user entity |
| `ctx.now()` | The current time as a `Date`. In `era verify` it is always 2026-01-01T00:00:00Z |
| `ctx.db.get(sql, params)` | The first row as an object, or `undefined` |
| `ctx.db.all(sql, params)` | All rows as an array |
| `ctx.db.run(sql, params)` | Runs a write. Returns `{ changes, lastInsertRowid }` |
| `ctx.callAction(name, input)` | Runs another action as the same caller, with its policies. Returns a promise of `{ status, body }` |
| `ctx.fail(status, code, message)` | Builds an error response for you to return |
| `ctx.app` | The loaded graph |

`ctx.db` runs raw SQL on the app's SQLite database and skips all policies. `params` is an array. Table names are `<domain>_<entity>`.

Always `await ctx.callAction(...)`. The `ctx.db` functions are not async.

## Return value

| You return | Caller gets |
| :--- | :--- |
| An object with a numeric `status` | That status, with `body` as JSON |
| `ctx.fail(400, 'E_X', 'why')` | Status 400 and `{"error":"E_X","message":"why"}` |
| Any other value | Status 200 and the value as JSON |
| Nothing | Status 200 and `{"ok":true}` |
| A thrown error | Status 500 and `{"error":"E_HANDLER","message":"..."}` |

## Example

This handler uses most of `ctx`:

```sh
cp -R examples/todo my-app
cd my-app
```

```ts title="handlers/start-day.ts"
export async function handle(input, ctx) {
  const title = `Plan for ${ctx.now().toISOString().slice(0, 10)}`;
  const seen = ctx.db.get('SELECT id FROM tasks_task WHERE owner = ? AND title = ?', [ctx.user.id, title]);
  if (seen) return ctx.fail(409, 'E_STARTED', 'already started today');

  const created = await ctx.callAction('tasks.create', { title });
  if (created.status >= 400) return created;

  const open = ctx.db.all('SELECT id FROM tasks_task WHERE owner = ? AND done = 0', [ctx.user.id]);
  return { status: 201, body: { id: created.body.id, title, open: open.length } };
}
```

```sh
cat >> app.era <<'ERA'
handler startDayImpl file=handlers/start-day.ts effects=db.read,db.write,clock
action startDay handler=startDayImpl route=/api/start-day method=POST policy=auth
accept start-day: call auth.signup email="s@x.com" pass="pw" as u ; user $u ;
  call tasks.startDay => status 201 ;
  => tasks.list has title="Plan for 2026-01-01" ;
  call tasks.startDay => status 409
ERA
era apply app.era
era verify
```

```text output
applied 19 ops -> rev 1
PASS tasks.start-day (104.9ms)
PASS tasks.todo-flow (85.8ms)
PASS tasks.todo-ownership (5.2ms)
3/3 receipts pass verify=236.3ms
```

## Rules the checker enforces

- The file exists and exports the function named by `entry=`, which is `handle` by default.
- It does not import `node:sqlite` or Era's own code.
- `effects=` uses only `db.read`, `db.write`, `http` and `clock`.

It does not check that the code matches the declared inputs, outputs or effects.
