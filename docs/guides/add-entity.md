# Add an entity with access, API and screen

One edit can add a table, who may use it, its HTTP API, a page, and a test. This guide adds private notes to the todo example.

Start from a copy of the example:

```sh
cp -R examples/todo my-app
cd my-app
era apply app.era
```

## Write the edit

Save this as `notes.era`:

```era title="notes.era"
domain notes imports=auth exports=note,list,create
entity note title:str! body:text pinned:bool=false owner:user | owner
action list op=list entity=note route=/api/notes method=GET
action create op=create entity=note route=/api/notes method=POST
screen notes @/notes + text "My notes" + list notes.list fields=title,pinned + form newNote action=notes.create fields=title:str!,body:text
accept private-notes: call auth.signup email="n1@x.com" pass="pw" as one ; user $one ;
  call notes.create title="Plan" => notes.list has title="Plan" pinned=false ;
  call auth.signup email="n2@x.com" pass="pw" as two ; user $two ;
  => notes.list count 0 ;
  view /notes form newNote fields title,body
```

What each line does:

- `domain` opens a new domain. `imports=auth` lets it use the `user` entity from the `auth` domain.
- `entity` creates the table. `!` marks a field as required, `=false` sets a default, and `owner:user` points to a user.
- `| owner` at the end is the access policy: signed-in users can create notes, and can only see and change their own.
- `action` lines add the API routes.
- `screen` adds a page with a list and a form.
- `accept` is the test. It checks that a second user cannot see the first user's note.

A field is only marked as required in forms. The API [does not enforce it](../limitations.md#data).

## Apply and verify

```sh
era apply notes.era
era check
era verify
```

```text output
applied 7 ops -> rev 2
ok 20 node(s) checked
PASS notes.private-notes (1.1ms)
PASS tasks.todo-flow (0.3ms)
PASS tasks.todo-ownership (0.9ms)
3/3 receipts pass verify=14.3ms
```

## Try it

```sh serve
era serve --port 3000
```

In a second terminal:

```sh
curl -s -X POST localhost:3000/api/signup -H 'content-type: application/json' -d '{"email":"ada@example.com","pass":"pw"}' > /dev/null
curl -s -X POST localhost:3000/api/notes -H 'content-type: application/json' -H 'x-user-email: ada@example.com' -d '{"title":"Plan"}'
echo
curl -s localhost:3000/api/notes -H 'x-user-email: ada@example.com'
```

```text output
{"id":1,"title":"Plan","body":null,"pinned":0,"owner":1}
{"rows":[{"id":1,"title":"Plan","body":null,"pinned":0,"owner":1}],"count":1}
```

The page is at `/notes?as=ada@example.com`.

## Keep the source in one place

You can keep `notes.era` as its own file or move its lines into `app.era`. Either way, change the file and apply it again, because applying a file overwrites the nodes it defines. Don't edit the JSON under `domains/`.

## See also

- [Node kinds and fields](../reference/nodes.md)
- [Set role and owner policies](policies.md)
- [Acceptance steps](../reference/slice-ops.md#acceptance-steps)
