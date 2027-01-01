# Write a custom handler

Use a handler when `op=` and `compute=` cannot do the job. A handler is a TypeScript function in your app that an action calls. This guide adds a "complete all my tasks" action.

Start from a copy of the example:

```sh
cp -R examples/todo my-app
cd my-app
```

## Write the function

Save this as `handlers/complete-all.ts`:

```ts title="handlers/complete-all.ts"
export async function handle(input, ctx) {
  const result = ctx.db.run(
    'UPDATE tasks_task SET done = 1 WHERE owner = ? AND done = 0',
    [ctx.user.id],
  );
  return { completed: result.changes };
}
```

- Tables are named `<domain>_<entity>`, so the `task` entity in the `tasks` domain is `tasks_task`.
- Always pass values as parameters (`?`), never inside the SQL text.
- A plain return value is sent as JSON with status 200.
- Node runs the file directly. Use TypeScript that only needs its types removed, so no `enum`.
- You cannot import `node:sqlite` or Era's own code. Use [`ctx`](../reference/handler-ctx.md).

## Connect it to an action

Add a `handler` node for the file and an action that uses it. They need different names, so add `Impl` to the handler's name:

```sh
cat >> app.era <<'ERA'
handler completeAllImpl file=handlers/complete-all.ts effects=db.write
action completeAll handler=completeAllImpl route=/api/tasks/complete-all method=POST policy=auth
accept complete-all: call auth.signup email="c@x.com" pass="pw" as u ; user $u ;
  call tasks.create title="One" ; call tasks.create title="Two" ;
  call tasks.completeAll => status 200 ;
  => tasks.list with done=true count 2
accept complete-all-signed-out: call tasks.completeAll => status 403
ERA
```

**Always set `policy=` on a handler action.** Without one, anyone can call it. `policy=auth` requires a signed-in caller, so `ctx.user` is always set here. `policy=owner` means the same as `auth` for a handler, because Era cannot tell which rows your code touches. Filter by owner yourself, as above.

## Apply and verify

```sh
era apply app.era
era verify
```

```text output
applied 20 ops -> rev 1
PASS tasks.complete-all (4.9ms)
PASS tasks.complete-all-signed-out (2.1ms)
PASS tasks.todo-flow (3.6ms)
PASS tasks.todo-ownership (1.7ms)
4/4 receipts pass verify=65.8ms
```

If you change the file while `era serve` is running, restart it.

## See also

- [Handler ctx](../reference/handler-ctx.md)
- [Return HTTP errors](http-errors.md)
