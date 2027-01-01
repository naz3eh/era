# Set role and owner policies

This guide builds a small app where members manage their own documents and admins can see and delete all of them.

```sh
era init docs-app
cd docs-app
```

## Give owners their own rows

Save this as `app.era`:

```era title="app.era"
domain docs
entity user email:str! role:str=user
entity doc title:str! owner:user | owner

action signup op=create entity=user route=/api/signup method=POST policy=any
action list op=list entity=doc route=/api/docs method=GET
action create op=create entity=doc route=/api/docs method=POST
action update op=update entity=doc route=/api/docs/update method=POST
action delete op=delete entity=doc route=/api/docs/delete method=POST

action listAll op=list entity=doc route=/api/admin/docs method=GET policy=role:admin
action deleteAny op=delete entity=doc route=/api/admin/docs/delete method=POST policy=role:admin

accept members: call signup email="a@x.com" as a ; call signup email="b@x.com" as b ;
  user $a ; call create title="A's plan" as d ;
  user $b ; call create title="B's plan" ; => list count 1 ;
  call update id=$d.id title="Changed" => status 403 ;
  call listAll => status 403
accept members-then-admin: call signup email="root@x.com" role="admin" as r ; user $r ;
  => listAll count 2 ; call deleteAny id=1 => status 200 ; => listAll count 1
```

```sh
era apply app.era
era verify
```

```text output
applied 12 ops -> rev 1
PASS docs.members (2.2ms)
PASS docs.members-then-admin (0.5ms)
2/2 receipts pass verify=37.6ms
```

`| owner` on the entity covers all five actions that have no policy of their own. It needs a field named `owner`. Era fills it in with the caller when a row is created.

## Give admins their own actions

`listAll` and `deleteAny` have `policy=role:admin`. **A policy on an action fully replaces the entity's policies for that action.** So admins get in, and owners do not. The caller's role is the `role` field on the `user` entity.

Here anyone can sign up as an admin, because `signup` accepts any field. In v0.1 nothing else prevents it. See [Limitations](../limitations.md#security).

## Do not add a second read policy to an owner entity

It looks natural to add an admin policy to the entity instead. **In v0.1 that exposes every row to every signed-in user.** This version shows it:

```era title="leak.era"
domain docs
policy doc_admin on doc who=role:admin ops=read,list
```

```sh exit=1
era apply leak.era
era verify
```

```text output
applied 1 ops -> rev 2
FAIL docs.members (1.8ms)
    step 6 expect: count=2 want=1 body={"rows":[{"id":1,"title":"A's plan","owner":1},{"id":2,"title":"B's plan","owner":2}],"count":2}
PASS docs.members-then-admin (0.7ms)
1/2 receipts pass verify=12.8ms
```

The second member now gets both documents instead of one. Era only filters rows by owner when every policy that applies is `owner`. Remove the policy to go back:

```sh
echo 'domain docs
delete policy doc_admin' | era apply -
era verify
```

```text output
applied 1 ops -> rev 3
PASS docs.members (1.8ms)
PASS docs.members-then-admin (0.3ms)
2/2 receipts pass verify=11.8ms
```

Update and delete are safe to combine, because Era checks the row's owner for those.

## See also

- [Policy rules](../reference/policies.md)
- [Caller identity](../reference/http.md#who-is-calling)
