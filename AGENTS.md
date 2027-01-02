# Working on an Era app

Era is a full-stack framework where the whole app is a checked graph. You edit `app.era`, apply it, and prove the result with `era verify`. Needs Node 22.18 or later. Install the CLI from this repo with `npm install --global ./packages/era`.

Run commands from the app's directory, or add `--root <app>`.

## The loop

```sh
cd examples/todo
era apply app.era                          # build the graph after a fresh clone
era map                                    # 1. domains, exports, imports
era context tasks.create --budget 1200     # 2. one node and what it touches
```

3. Edit `app.era`. Each line replaces a whole node, so write the full line. Add an `accept` line for the behavior you want.

```sh
era apply app.era                          # 4. update the graph
era check --packets                        # 5. errors, with suggested fixes
era fix --apply                            # 6. repair routine errors, in app.era too
era verify                                 # 7. run the acceptance criteria
```

Repeat from 3 until `era check` and `era verify` both exit 0.

## Rules

- Edit `app.era` or the files you apply, never the JSON in `domains/`. After an edit made with `era apply -`, copy it into the source file.
- Names are unique in a domain across all kinds. Name a handler for the action `login` `loginImpl`.
- Each action has exactly one of `op=`, `handler=` and `compute=`.
- To use another domain's node, that domain must export it and yours must import the domain.
- Put `policy=` on every handler and compute action. Without one, anyone can call it.
- A policy on an action replaces the entity's policies for that action.
- To let admins see every row of an entity with `who=owner`, add `policy <name> on <entity> who=role:admin ops=read,list`. Owners still see only their own.
- Fix every `E_POLICY_UNSAFE`. It means a rule has no effect, or that private rows may be public.
- Test refusals too: `call tasks.list => status 403`.
- Don't deploy v0.1 publicly. The server trusts the email a caller sends.
- `era mcp` offers map, domain, context, apply, check, impact and verify as tools, but not fix. `era_apply` does not edit `app.era`, so copy the edit there.

## Reference

Every page is plain Markdown in `docs/`, and at https://era.naz3eh.com/docs/.

- [Slice-op syntax](docs/reference/slice-ops.md): how to write `app.era`
- [Node kinds and fields](docs/reference/nodes.md)
- [Policies](docs/reference/policies.md)
- [Compute](docs/reference/compute.md)
- [Handler ctx](docs/reference/handler-ctx.md)
- [Error codes](docs/reference/errors.md): look up any `E_` code
- [CLI](docs/reference/cli.md)
- [Limitations](docs/limitations.md)
- [llms.txt](llms.txt): all pages, with descriptions

## Changing Era itself

- The framework is in `packages/era`. Run `npm test` there.
- After changing a command, an error code or a page in `docs/`, run `node scripts/docs/build.ts` from the repo root. The tests fail if the built docs are out of date, or if an example in the docs stops working.
- `docs/reference/cli.md` comes from `packages/era/src/commands.ts`, and `docs/reference/errors.md` from `scripts/docs/errors.ts`. Don't edit either page by hand.
