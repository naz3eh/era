# Getting started

Install Era, run the todo example, and make a first change. You need [Node](https://nodejs.org) 22.18 or later, npm and git.

## Install

```sh
git clone https://github.com/naz3eh/era.git
cd era
npm install --global ./packages/era
```

This links the `era` command to your clone, so keep the folder. Era has no dependencies to download.

Check that it works:

```sh
era tokens "hello world"
```

```text output
4
```

Node may print an `ExperimentalWarning` about SQLite or type stripping. It is harmless, and you can hide it with `export NODE_NO_WARNINGS=1`. The output in these docs leaves it out.

## Build the todo example

Work on a copy, so the original stays as it is:

```sh
cp -R examples/todo my-todo
cd my-todo
era apply app.era
```

```text output
applied 16 ops -> rev 1
```

`app.era` is the source you edit. `era apply` turns it into the graph, one JSON file per node under `domains/`. An *op* is one edit, and *rev* is a number that goes up each time the graph changes.

Check the graph, then run the app's acceptance criteria:

```sh
era check
era verify
```

```text output
ok 14 node(s) checked
PASS tasks.todo-flow (2.3ms)
PASS tasks.todo-ownership (0.6ms)
2/2 receipts pass verify=31.9ms
```

## Serve it

```sh serve
era serve --port 3000
```

In a second terminal, sign up and add a task:

```sh
curl -s -X POST localhost:3000/api/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","pass":"pw"}'
echo
curl -s -X POST localhost:3000/api/tasks -H 'content-type: application/json' \
  -H 'x-user-email: ada@example.com' -d '{"title":"Buy milk"}'
```

```text output
{"id":1,"email":"ada@example.com","pass":"pw","role":"user"}
{"id":1,"title":"Buy milk","done":0,"owner":1}
```

Open [http://localhost:3000/tasks?as=ada@example.com](http://localhost:3000/tasks?as=ada@example.com) to see it. The `as` parameter says who you are. Nothing checks it, which is why v0.1 [must not be deployed publicly](limitations.md).

## Make your first change

Give tasks a due date. In `my-todo/app.era`, add `due:date` to the `entity task` line:

```era part
domain tasks
entity task title:str! done:bool=false owner:user due:date | owner
```

Edit the line by hand, or run this in `my-todo`:

```sh
sed -i.bak 's/owner:user | owner/owner:user due:date | owner/' app.era
```

Add an acceptance criterion at the end of the file, so Era can prove the change works:

```sh
cat >> app.era <<'ERA'
accept due-date: call auth.signup email="d@x.com" pass="pw" as u ; user $u ;
  call tasks.create title="Pay rent" due="2027-02-01"
  => tasks.list has title="Pay rent" due="2027-02-01"
ERA
```

Apply, check and verify:

```sh
era apply app.era
era check
era verify
```

```text output
applied 17 ops -> rev 2
ok 15 node(s) checked
PASS tasks.due-date (1.5ms)
PASS tasks.todo-flow (1.4ms)
PASS tasks.todo-ownership (1.5ms)
3/3 receipts pass verify=13.9ms
```

Stop and restart `era serve` to use the change. It adds the new column and keeps your data.

If `era check` reports an error, run [`era fix --apply`](guides/fix.md), or look the code up in the [error reference](reference/errors.md).

## Next steps

- [Add an entity with access, API and screen](guides/add-entity.md)
- [Write a custom handler](guides/handlers.md)
- [Slice-op syntax](reference/slice-ops.md)
