# Policies

A policy says who may run an action. Era evaluates policies each time an action is called, from HTTP, a page, a handler, MCP or a criterion.

## Who

| `who` | Allows |
| :--- | :--- |
| `any` | Everyone, signed in or not |
| `auth` | Any signed-in caller |
| `owner` | The caller whose `id` is in the row's `owner` field |
| `role:<name>` | Callers whose `role` field on the `user` entity equals the name |

[Who is calling](http.md#who-is-calling) explains how Era identifies the caller.

## Where a policy can go

- **On an entity**, as `| owner` at the end of the entity line or as a policy node: `policy p on post who=owner ops=read,update`.
- **On an action**, as `policy=role:admin` on the action line or as a policy node whose target is the action.

## Rules

1. **An action's own policy fully replaces the entity's policies for that action.** If an action has an inline policy or a policy node targets it, Era ignores every policy on the entity. `ops` does not matter for a policy that targets an action.
2. Otherwise, the entity policies that list the action's operation apply. `op=get` needs `read`, and the others need their own name.
3. If several policies apply, one that allows the caller is enough.
4. If no policy applies, reads are public and writes are refused. `op=create`, `update` and `delete` count as writes.
5. **Handler and compute actions count as reads.** Without a policy they are public, even on a POST route.

A refused call returns status 403 with the code `E_POLICY_DENY`. Era does not use 401.

## What owner does

| Action | Effect of `owner` |
| :--- | :--- |
| `list` | Returns only the caller's rows, if every policy that applies is `owner` |
| `get` | Refuses a row the caller does not own, if every policy that applies is `owner` |
| `create` | Sets `owner` to the caller. Refuses a different `owner` |
| `update`, `delete` | Refuses a row the caller does not own. An owner can give a row away by updating `owner` |
| Handler, compute | Requires a signed-in caller, and nothing more. Rows are not filtered |

**Never combine `owner` with another policy for `read` or `list`.** The owner filter turns off, and every signed-in caller sees every row. [Set role and owner policies](../guides/policies.md#do-not-add-a-second-read-policy-to-an-owner-entity) shows the problem and the alternative.

## Rule 1 in practice

Posts belong to their owners, the feed is public, and only admins delete:

```sh
era init policy-app
cd policy-app
```

```era title="app.era"
domain blog
entity user email:str! role:str=user | any
entity post title:str! owner:user | owner
action signup op=create entity=user route=/api/signup method=POST
action mine op=list entity=post route=/api/posts method=GET
action create op=create entity=post route=/api/posts method=POST
action feed op=list entity=post route=/api/feed method=GET policy=any
action delete op=delete entity=post route=/api/posts/delete method=POST policy=role:admin
accept rules: call signup email="a@x.com" as a ; call signup email="admin@x.com" role="admin" as admin ;
  call feed => status 200 ;
  call mine => status 403 ;
  user $a ; call create title="Hi" as p ;
  call delete id=$p.id => status 403 ;
  user $admin ; => mine count 0 ; => feed count 1 ;
  call delete id=$p.id => status 200
```

```sh
era apply app.era
era verify
```

```text output
applied 10 ops -> rev 1
PASS blog.rules (2.0ms)
1/1 receipts pass verify=9.6ms
```

The owner cannot delete their own post, because `policy=role:admin` replaced the entity's `owner` policy for that action.
