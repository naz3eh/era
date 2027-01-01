# Run a loop

`era loop run` lets a command edit an app until its acceptance criteria pass. Each turn it runs your command, applies the edits the command prints, then checks and verifies.

```sh
cp -R examples/todo my-app
cd my-app
era apply app.era
```

## Check the setup first

`--dry-run` checks and verifies once, without an agent:

```sh
era loop run --dry-run
```

```text output
loop implicit domain=- stop=dry run turns=1 ctxTokens=86
  turn 1: ops=0 checkErr=0 verify=2/2 sig=clean
```

## Add a failing criterion

Describe what you want as an acceptance criterion. This one needs an `urgent` action that does not exist yet, so `era apply` reports errors:

```sh
cat >> app.era <<'ERA'
accept urgent-tasks: call auth.signup email="u@x.com" pass="pw" as u ; user $u ;
  call tasks.create title="Call bank" ; => tasks.urgent count 1
ERA
era apply app.era || true
```

```text output
applied 17 ops -> rev 2
  E_REF_MISSING: tasks: unknown node "tasks.urgent"
  E_REF_MISSING: step 3 action "tasks.urgent" unresolved
```

## Run the loop

The command must print slice ops or JSON Patch to stdout, and nothing else. It runs in the app's directory with these variables:

| Variable | Contents |
| :--- | :--- |
| `ERA_CONTEXT` | The output of `era map`, or of `era domain` when you pass `--domain` |
| `ERA_APP_ROOT` | Path to the app |
| `ERA_BUDGET` | Tokens left in the budget |

`ERA_CONTEXT` does not include errors. An agent should run `era check --packets` and `era verify` itself to see what is failing.

To keep this example repeatable, a short script stands in for the agent. Its first attempt is wrong and its second is right:

```sh
cat > agent.sh <<'SH'
if era check > /dev/null; then exit 0; fi
if era check | grep -q E_ACTION_OP; then mode=list; else mode=lst; fi
echo "domain tasks"
echo "action urgent op=$mode entity=task route=/api/tasks/urgent method=GET"
SH
era loop run --agent-cmd 'sh agent.sh'
```

```text output
loop implicit domain=- stop=all receipts pass turns=2 ctxTokens=232
  turn 1: ops=1 checkErr=1 verify=0/0 sig=E_ACTION_OP@tasks.urgent
  turn 2: ops=1 checkErr=0 verify=3/3 sig=clean
```

Each line is one turn: the edits applied, the errors left, the criteria passed out of those run, and the error signature.

## When it stops

| Reason | Meaning |
| :--- | :--- |
| `all receipts pass` | The check is clean and every criterion passes. Exits 0 |
| `same failure x2` | Two turns in a row left exactly the same check errors, including none while a criterion still fails |
| `budget hit` | It reached the turn limit (5) or the token budget (50000) |
| `agent error` | The command failed, ran for more than five minutes, or was not given |

After any reason except the first, Era restores the graph to how it was before the loop and exits 1. Use `--turns` and `--budget` to change the limits. The budget counts only the context given to the command and the edits it prints, using Era's approximate count. It does not see what your agent spends.

If the command prints something Era cannot read, the run stops with that error and does **not** restore the graph.

## Copy the result into app.era

**The loop changes the graph, not `app.era`.** Applying `app.era` again overwrites any node it also defines. Copy the edits you want to keep into it:

```sh
era domain tasks | grep urgent
echo 'action urgent op=list entity=task route=/api/tasks/urgent method=GET' >> app.era
era apply app.era
```

```text output
- tasks.urgent [action] crud:list
- tasks.urgent-tasks [accept] 4 steps
applied 18 ops -> rev 5
```

## Save the settings in the app

A `loop` node stores a domain and limits. `era loop run` uses the first loop node it finds, and flags override it:

```sh
echo 'loop tidy domain=tasks turns=3 tokens=20000' >> app.era
era apply app.era
era loop run --dry-run
```

```text output
applied 19 ops -> rev 6
loop tasks.tidy domain=tasks stop=dry run turns=1 ctxTokens=184
  turn 1: ops=0 checkErr=0 verify=3/3 sig=clean
```

The domain only chooses what the agent is shown. It does not limit what it can edit.

Loops only run when you start them. Triggers, shadow mode and approval gates are [planned](https://era.naz3eh.com/#5-native-software-factory-loops), not built.
