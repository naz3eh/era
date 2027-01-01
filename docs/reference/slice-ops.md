# Slice-op syntax

An `.era` file is a list of edits, one per line. `era apply` runs them in order.

```text
domain <name> [exports=a,b] [imports=c,d] [purpose="..."]
entity <name> <field>:<type>[!][=default] ... [ | <who> ]
action <name> [op=<op>] [entity=<entity>] [handler=<handler>] [compute=<json>]
              [route=<route>] [method=GET|POST] [policy=<who>]
screen <name> @<route> [+ text "..."] [+ list <action> [fields=a,b]]
              [+ detail <action>]
              [+ form <name> action=<action> [fields=a:str!,b:int] [submit="..."]]
policy <name> on <target> who=<who> ops=<op,op>
accept <name>: <step> ; <step> ...
handler <name> file=<path> [entry=<function>] [inputs=<json>] [outputs=<json>] [effects=a,b]
loop <name> [domain=<domain>] [turns=<n>] [tokens=<n>]
delete <kind> <name>
```

The syntax above is wrapped to fit. In a file, each directive must be on one line, except `accept`. [Node kinds and fields](nodes.md) explains what each part means.

## Rules

- **Names** are unique within a domain across all kinds. An action and a handler cannot both be `login`.
- **Each line replaces the whole node.** To change one field of an entity, write the full `entity` line again. Nodes you don't mention stay as they are.
- **`domain` sets the domain** for the lines after it. Lines before the first `domain` line go into `app`. Writing `exports=` or `imports=` replaces that list.
- **References** are `name` or `domain.name`. A bare name is looked up in the current domain first, then in the whole app if it is unique there.
- **Comments** start with `#` at the beginning of a line. They cannot follow other text, and are not stored in the graph.
- **Values with spaces** need quotes: `purpose="Team notes"`. Entity defaults cannot contain spaces.
- **Unknown options are ignored,** so a typo such as `polcy=auth` does not cause an error. Check what you wrote.
- **`+` always starts a new screen block,** even inside quotes.
- **`;` and `=>` always separate acceptance steps,** even inside quotes.
- `ok` is another way to write `accept`.

## Example

```era
# A public guestbook
domain book purpose="Guestbook"
entity entry name:str! message:text! rating:int=5 | any
action list op=list entity=entry route=/api/entries method=GET
action sign op=create entity=entry route=/api/entries method=POST
action average compute={"source":"entry","aggregate":[{"fn":"avg","field":"rating","as":"rating"}]} route=/api/average method=GET
screen guestbook @/ + text "Guestbook" + list list fields=name,message + form sign-form action=sign fields=name:str!,message:text! submit="Sign it"
accept sign-guestbook: call sign name="Ada" message="Hello" rating=4 => status 201 ;
  => list has name="Ada" ;
  => average has rating=4 ;
  view / contains "Hello"
```

## Acceptance steps

An `accept` can span several lines. It continues until the next line that starts with a directive.

| Step | What it does |
| :--- | :--- |
| `call <action> [k=v ...] [as <name>]` | Runs an action. It fails on a status of 400 or more, unless the next step checks the status |
| `=> status <n>` | Checks the status of the last call |
| `=> <action> has k=v ...` | Runs the action and checks that one row matches every value |
| `=> <action> count <n>` | Runs the action and checks how many rows it returns |
| `=> <action> empty` | The same as `count 0` |
| `=> <action> with k=v ... has k=v` | Passes input to the action first. Also works with `count` and `empty` |
| `user <id or email>` | Makes the following steps run as this user, who must already exist |
| `view <route> contains "<text>"` | Checks the page at that route |
| `view <route> form <name> fields a,b` | Checks that the page has this form with these inputs |
| `view <route> link <text>` | Checks that the page has a link to this address or mentions it, such as a form's target |

`as u` saves a response. Use `$u` for its `id`, or `$u.email` for a field. Every criterion starts signed out, until a `user` step runs.

This example uses most of them:

```sh
era init steps-app
cd steps-app
```

```era title="app.era"
domain app
entity user email:str! | any
entity task title:str! done:bool=false owner:user | owner
action signup op=create entity=user route=/api/signup method=POST
action list op=list entity=task route=/api/tasks method=GET
action create op=create entity=task route=/api/tasks method=POST
screen tasks @/tasks + text "Tasks" + list list fields=title + form newTask action=create fields=title:str!
accept flow: call list => status 403 ;
  call signup email="a@x.com" as u ; user $u ;
  => list empty ;
  call create title="Ship it" as t => status 201 ;
  => list has id=$t.id title="Ship it" done=false ;
  => list with title="Other" count 0 ;
  user a@x.com ;
  view /tasks contains "Ship it" ;
  view /tasks form newTask fields title ;
  view /tasks link /api/tasks
```

```sh
era apply app.era
era verify
```

```text output
applied 9 ops -> rev 1
PASS app.flow (4.0ms)
1/1 receipts pass verify=7.5ms
```

Criteria in an app run in order of their full names (`domain.name`) and share one database, which starts empty. Give each one its own users so they do not affect each other.

## See also

- [JSON Patch](json-patch.md), the other edit format
- [Error codes](errors.md#errors-when-applying-an-edit)
