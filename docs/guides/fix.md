# Fix errors with era fix --apply

`era fix --apply` repairs routine mistakes for you. It changes both the graph and the files you applied, so applying them again does not bring the mistake back.

## Repair an app

This app has three mistakes: a screen and an action are both named `feed`, `totals` has two modes, and `posts` uses `user` without importing its domain.

```sh
era init broken-app
cd broken-app
```

```era title="app.era"
domain auth
entity user email:str! | any
domain posts
entity post title:str! owner:user | any
action feed op=list entity=post route=/api/feed method=GET
action totals op=list entity=post compute={"source":"post","aggregate":[{"fn":"count","as":"posts"}]} route=/api/totals method=GET
screen feed @/posts + text "Feed" + list posts.feed fields=title
```

Applying it fails on the repeated name, and nothing from the file is added:

```sh exit=1
era apply app.era
```

```text output
E_DUP_NAME: posts.feed: "feed" collides with the existing action node in posts; a screen node cannot reuse it — names are unique per domain across kinds
  fix: rename the screen node to a distinct name and update refs to it, or run era fix --apply
```

Repair it:

```sh
era fix --apply
```

```text output
fixed E_DUP_NAME posts.feed: renamed screen "feed" to "feedScreen"
fixed E_NOT_EXPORTED posts.post: exported "user" from auth
fixed E_ACTION_MODE posts.totals: dropped extra mode(s), kept compute
fixed E_NOT_IMPORTED posts.post: added import "auth" to posts
updated app.era
ok all repaired (4 fix(es))
```

See what changed in the source:

```sh
grep -E 'domain|totals|screen' app.era
```

```text output
domain auth exports=user
domain posts imports=auth
action totals entity=post compute={"source":"post","aggregate":[{"fn":"count","as":"posts"}]} route=/api/totals method=GET
screen feedScreen @/posts + text "Feed" + list posts.feed fields=title
```

Applying the file again stays clean:

```sh
era apply app.era
era check
```

```text output
applied 9 ops -> rev 3
ok 7 node(s) checked
```

## What it repairs

| Mistake | Repair |
| :--- | :--- |
| A node uses another domain's node that is not exported | Adds it to `exports=` |
| A node uses a domain that is not imported | Adds it to `imports=` |
| An action has more than one mode | Keeps `compute=`, then `handler=`, and removes the rest |
| Two kinds of node share a name | Renames one. A handler gets `Impl` and a screen gets `Screen`, and references are updated |

It leaves everything else for you. Two cases people expect it to handle:

- An unknown field type (`E_FIELD_TYPE`).
- An entity and an action that share a name. Policies can point at either, so a rename could change who has access.

## When errors remain

It exits with 1 and prints each remaining error as a *failure packet*: the code, the node, what is wrong, the value that caused it (`ce`), and a suggested fix.

```era title="bad.era"
domain posts
entity tag name:string
```

```sh
era apply bad.era || true
```

```text output
applied 1 ops -> rev 4
  E_REF_MISSING: unknown node "string"
  E_FIELD_TYPE: field "name" has unknown type "string"
```

```sh exit=1
era fix --apply
```

```text output
remaining E_REF_MISSING posts.tag: unknown node "string" | ce="string" | fix: create string or fix the reference
remaining E_FIELD_TYPE posts.tag: field "name" has unknown type "string" | ce="string" | fix: use a primitive type or ref:<entity> (did you mean ref:string?)
FAIL 2 unfixable
```

Change `string` to `str` in `bad.era` and apply it again. To see packets without changing anything, run `era fix`.

## Edits it cannot write back to

It updates files you passed to `era apply`, including JSON Patch files, which it reformats. Edits piped in with `era apply -` have no file, so only the graph is repaired.

## See also

- [Error codes](../reference/errors.md)
- [Why Era applies fixes itself](../concepts/fixes.md)
