# Set role and owner policies

This guide builds a small app where members manage their own documents and admins can see and delete all of them.

```sh
era init docs-app
cd docs-app
```

## Write the policies

Save this as `app.era`:

```era title="app.era"
domain docs
entity user email:str! role:str=user
entity doc title:str! owner:user | owner
policy doc_admin on doc who=role:admin ops=read,list,delete

action signup op=create entity=user route=/api/signup method=POST policy=any
action list op=list entity=doc route=/api/docs method=GET
action create op=create entity=doc route=/api/docs method=POST
action update op=update entity=doc route=/api/docs/update method=POST
action delete op=delete entity=doc route=/api/docs/delete method=POST

accept members: call signup email="a@x.com" as a ; call signup email="b@x.com" as b ;
  user $a ; call create title="A's plan" as d ;
  user $b ; call create title="B's plan" ; => list count 1 ;
  call update id=$d.id title="Changed" => status 403 ;
  call delete id=$d.id => status 403
accept members-then-admin: call signup email="root@x.com" role="admin" as r ; user $r ;
  => list count 2 ; call delete id=1 => status 200 ; => list count 1
```

```sh
era apply app.era
era check
era verify
```

```text output
applied 11 ops -> rev 1
ok 11 node(s) checked
PASS docs.members (0.7ms)
PASS docs.members-then-admin (0.1ms)
2/2 receipts pass verify=6.0ms
```

- `| owner` lets signed-in users create documents, and see and change only their own. It needs a field named `owner`, which Era fills in with the caller.
- `doc_admin` lets admins read, list and delete every document. It does not list `update`, so admins can change only documents they own.

Both groups use the same routes. A caller who is not an admin gets in only as an owner, so Era shows them only their own rows.

The caller's role is the `role` field on the `user` entity. Here anyone can sign up as an admin, because `signup` accepts any field. In v0.1 nothing else prevents it. See [Limitations](../limitations.md#security).

## Make one action different

A policy on an action fully replaces the entity's policies for that action. Use it when one action needs its own rule, such as a public feed of every document:

```era title="feed.era"
domain docs
action feed op=list entity=doc route=/api/feed method=GET policy=any
accept public-feed: call feed => status 200
```

```sh
era apply feed.era
era verify
```

```text output
applied 2 ops -> rev 2
PASS docs.members (0.7ms)
PASS docs.members-then-admin (0.1ms)
PASS docs.public-feed (0.4ms)
3/3 receipts pass verify=6.5ms
```

## Avoid policies that cancel out

One matching policy is enough to get in. So adding `who=auth` to an owner entity would let every signed-in user see every row, and the owner rule would do nothing. Era rejects that:

```era title="mistake.era"
domain docs
policy doc_members on doc who=auth ops=list
```

```sh exit=1
era apply mistake.era
```

```text output
applied 1 ops -> rev 3
  E_POLICY_UNSAFE: who=role:admin on docs.doc list has no effect, because docs.doc_members allows who=auth
```

Remove the policy to go back:

```sh
echo 'domain docs
delete policy doc_members' | era apply -
era check
```

```text output
applied 1 ops -> rev 4
ok 13 node(s) checked
```

## See also

- [Policy rules](../reference/policies.md)
- [Caller identity](../reference/http.md#who-is-calling)
