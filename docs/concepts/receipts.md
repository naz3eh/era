# Proof receipts

`era verify` runs an app's acceptance criteria and prints a receipt for each: pass or fail, and on failure, the step and what it saw.

```sh
cp -R examples/todo my-app
cd my-app
echo 'accept wrong: call auth.signup email="w@x.com" pass="pw" => status 200' >> app.era
era apply app.era
```

```sh exit=1
era verify
```

```text output
PASS tasks.todo-flow (9.1ms)
PASS tasks.todo-ownership (0.8ms)
FAIL tasks.wrong (0.1ms)
    step 1 expect: status=201 want=200
2/3 receipts pass verify=119.8ms
```

A receipt is short enough for an agent to read after every edit. It also says what happened, 201 rather than 200, so the next step is clear.

## How it runs

- It starts from an empty in-memory database, so your data is not touched.
- The clock is fixed, so results do not depend on the date.
- Steps call actions directly, with the same policies, handlers and SQL that `era serve` uses. No server is started.
- `view` steps render the page on the server and look at its HTML. No browser is involved.

Criteria run in name order and share the database.

## What a receipt does not prove

- It only covers what you wrote. An app with no criteria fails `era verify`, because nothing was proven.
- `view` steps check that a form exists. They do not fill it in or submit it, so they would not catch the [checkbox problem](../limitations.md#data).
- Handlers run for real. If one calls another service, so does `era verify`.
- Nothing forces you to run it. `era build` only runs `era check`.

Write criteria for what must *not* happen too, such as a stranger being refused: `call tasks.list => status 403`.

Background: [white paper section 3.5](https://era.naz3eh.com/#35-browser-free-server-rendered-html-and-headless-accessibility-tree-proof-receipts).
