// The command table. `era help` prints `usage`; the CLI reference in docs/ is
// generated from the whole table, and a test checks that `flags` matches what
// cli.ts reads for each command.
export interface Flag { flag: string; value?: string; about: string }
export interface Command {
  name: string;
  usage: string[];        // lines as printed by `era help`
  about: string;
  flags: Flag[];          // --root is global and left out
  exit?: string;          // when the exit code is not 0
  examples: string[];     // run by the docs test, from the root of a fresh clone
}

export const COMMANDS: Command[] = [
  {
    name: 'init', usage: ['era init [dir]                      scaffold an app'],
    about: 'Creates an app with one empty domain, `app`. Uses the current directory when `dir` is left out. It ignores `--root`.',
    flags: [], examples: ['era init my-app'],
  },
  {
    name: 'map', usage: ['era map [--root D]                  L0 root map (~200-400 tokens)'],
    about: 'Lists every domain with its exports, imports and node counts. The letters in braces count nodes by kind: `e` entity, `p` policy, `a` action, `s` screen, `h` handler, `l` loop. A second `a` counts accept nodes.',
    flags: [{ flag: 'json', about: 'Also print the token count as JSON, after the map.' }],
    examples: ['era map --root examples/todo'],
  },
  {
    name: 'domain', usage: ['era domain <name>                   L1 domain manifest'],
    about: 'Lists every node in one domain, one line each. An unknown domain prints an error but still exits 0.',
    flags: [{ flag: 'json', about: 'Also print the token count as JSON, after the listing.' }],
    examples: ['era domain tasks --root examples/todo'],
  },
  {
    name: 'context', usage: ['era context <target> [--budget N] [--since REV]'],
    about: 'Shows a node, what it refers to, what refers to it, and the acceptance criteria that touch it, one line each. An unknown target prints an error but still exits 0.',
    flags: [
      { flag: 'budget', value: 'N', about: 'Token budget, 2000 by default. Drops the least important sections until the output fits. The target line is always kept, so a very small budget can be exceeded.' },
      { flag: 'since', value: 'REV', about: 'List every node changed after this revision instead. `<target>` is then ignored. REV is a plain number, such as `12`.' },
      { flag: 'json', about: 'Also print the token count and cursor as JSON.' },
    ],
    examples: ['era context tasks.create --budget 1200 --root examples/todo'],
  },
  {
    name: 'apply', usage: ['era apply <file|-> [--format slice|jsonpatch] [--domain D] [--no-check]'],
    about: 'Applies a file of edits to the graph, then checks the result. `-` reads stdin. Valid edits are written even when the check then finds errors. A file that cannot be parsed, or that uses one name for two kinds of node, changes no nodes.',
    flags: [
      { flag: 'format', value: 'slice|jsonpatch', about: 'Input format. By default, input that starts with `[` is JSON Patch and anything else is slice ops.' },
      { flag: 'domain', value: 'D', about: 'Domain for lines that come before the first `domain` line. `app` by default.' },
      { flag: 'no-check', about: 'Skip the check.' },
    ],
    exit: '1 if the edit is rejected or the check finds an error.',
    examples: ['era apply examples/todo/app.era --root examples/todo'],
  },
  {
    name: 'check', usage: ['era check [--since REV] [--packets]'],
    about: 'Checks the graph for errors. Every code is in the [error reference](errors.md).',
    flags: [
      { flag: 'since', value: 'REV', about: 'Check only nodes changed after this revision, and the nodes they refer to.' },
      { flag: 'packets', about: 'Print each error as a failure packet, with a counterexample and a suggested fix.' },
      { flag: 'json', about: 'Print packets, then the errors as JSON.' },
    ],
    exit: '1 if there are errors.',
    examples: ['era check --packets --root examples/todo'],
  },
  {
    name: 'impact', usage: ['era impact <ref> [ref...]'],
    about: 'Lists everything that depends on the given nodes, directly or indirectly, as JSON. A ref is `domain.name`, `kind.name` or a unique bare name. Unknown refs are skipped silently, so check that `changed` is not empty.',
    flags: [], examples: ['era impact auth.user --root examples/todo'],
  },
  {
    name: 'fix', usage: ['era fix [--apply]'],
    about: 'Without `--apply`, prints the failure packets. With it, repairs what it can in both the graph and the files you applied.',
    flags: [{ flag: 'apply', about: 'Make the repairs.' }],
    exit: '1 if any error remains.',
    examples: ['era fix --apply --root examples/todo'],
  },
  {
    name: 'verify', usage: ['era verify [--since REV] [--json]'],
    about: 'Runs the acceptance criteria against an empty in-memory database with the clock fixed at 2026-01-01T00:00:00Z. Your app\'s own database is not touched.',
    flags: [
      { flag: 'since', value: 'REV', about: 'Run only criteria affected by changes after this revision.' },
      { flag: 'json', about: 'Print every receipt and step as JSON instead of text.' },
    ],
    exit: '1 if a criterion fails, or if none ran.',
    examples: ['era verify --root examples/todo'],
  },
  {
    name: 'stats', usage: ['era stats [--json]'],
    about: 'Totals the tokens printed by `map`, `domain` and `context`, plus loop runs. Other commands are not logged.',
    flags: [{ flag: 'json', about: 'Print the totals as JSON instead of text.' }],
    examples: ['era stats --root examples/todo'],
  },
  {
    name: 'build', usage: ['era build [--out dist]'],
    about: 'Checks the app, then writes a `server.mjs` that starts it. The file points at this app and this copy of Era by absolute path, so it only runs on the machine that built it.',
    flags: [
      { flag: 'out', value: 'DIR', about: 'Output directory, `dist` in the current directory by default.' },
      { flag: 'port', value: 'N', about: 'Port to write into `server.mjs`, 3000 by default.' },
      { flag: 'host', value: 'H', about: 'Host to write into `server.mjs`, `127.0.0.1` by default.' },
    ],
    exit: '1 if the check finds an error. It does not run `era verify`.',
    examples: ['era build --root examples/todo --out todo-dist'],
  },
  {
    name: 'serve', usage: ['era serve [--port N] [--host H]'],
    about: 'Serves the app: pages, JSON actions and `POST /mcp`. Data is kept in `.era/app.db`. It reads the graph and handlers once, so restart it after a change.',
    flags: [
      { flag: 'port', value: 'N', about: '3000 by default.' },
      { flag: 'host', value: 'H', about: '`127.0.0.1` by default.' },
    ],
    examples: ['era serve --root examples/todo --port 3000'],
  },
  {
    name: 'mcp', usage: ['era mcp                            stdio MCP server (graph + action tools)'],
    about: 'Starts an MCP server on stdin and stdout. It offers `era_map`, `era_domain`, `era_context`, `era_apply`, `era_check`, `era_impact` and `era_verify`, which work like the commands, and one tool per action in the app. `era_apply` takes the edit as text in `source`. A tool that fails sets `isError`. See [limitations](../limitations.md#mcp).',
    flags: [], examples: ['echo \'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"era_domain","arguments":{"domain":"auth"}}}\' | era mcp --root examples/todo'],
  },
  {
    name: 'loop', usage: ['era loop list | run [--domain D] [--budget N] [--turns N] [--agent-cmd CMD] [--dry-run]'],
    about: '`list` prints the loop nodes as JSON. `run` repeats agent, apply, check and verify until the criteria pass or a limit is hit. See [Run a loop](../guides/loop.md).',
    flags: [
      { flag: 'domain', value: 'D', about: 'Give the agent this domain\'s listing instead of the whole map.' },
      { flag: 'budget', value: 'N', about: 'Token budget, 50000 by default.' },
      { flag: 'turns', value: 'N', about: 'Turn limit, 5 by default.' },
      { flag: 'agent-cmd', value: 'CMD', about: 'Shell command that prints edits to stdout.' },
      { flag: 'dry-run', about: 'Check and verify once, with no agent.' },
      { flag: 'json', about: 'Print the review card as JSON instead of text.' },
    ],
    exit: '1 unless every criterion passes.',
    examples: ['era loop run --dry-run --root examples/todo'],
  },
  {
    name: 'tokens', usage: ['era tokens <text|@file>'],
    about: 'Counts tokens with Era\'s built-in approximation, which is the count `--budget` uses. It is not a real model tokenizer.',
    flags: [], examples: ['era tokens "hello world"', 'era tokens @examples/todo/app.era'],
  },
];
