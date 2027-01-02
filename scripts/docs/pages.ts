// Every docs page, in reading order. Descriptions go into llms.txt and the
// HTML meta tags. Pages marked `generated` are written by generate.ts.
export interface Page { path: string; title: string; about: string; generated?: boolean }
export interface Section { title: string; pages: Page[] }

export const SITE = 'https://era.naz3eh.com';

export const SECTIONS: Section[] = [
  { title: 'Start here', pages: [
    { path: 'index', title: 'Era docs', about: 'What Era is, how to read these docs, and the working loop.' },
    { path: 'getting-started', title: 'Getting started', about: 'Install Era, build and serve the todo example, and make a first change.' },
    { path: 'limitations', title: 'Limitations', about: 'What v0.1 does not do safely or at all. Read this before you build anything real.' },
  ] },
  { title: 'How-to guides', pages: [
    { path: 'guides/add-entity', title: 'Add an entity with access, API and screen', about: 'Add a table, its access policy, its HTTP API and a page in one edit.' },
    { path: 'guides/handlers', title: 'Write a custom handler', about: 'Run your own TypeScript behind an action.' },
    { path: 'guides/compute', title: 'Use compute actions', about: 'Return totals, groups and recent rows without writing code.' },
    { path: 'guides/policies', title: 'Set role and owner policies', about: 'Let owners manage their own rows and admins do more, without leaking rows.' },
    { path: 'guides/http-errors', title: 'Return HTTP errors', about: 'Return a status and error code from a handler with ctx.fail.' },
    { path: 'guides/fix', title: 'Fix errors with era fix --apply', about: 'Read failure packets and let Era repair the routine ones.' },
    { path: 'guides/loop', title: 'Run a loop', about: 'Let a coding agent edit an app until its acceptance criteria pass.' },
    { path: 'guides/benchmarks', title: 'Reproduce the benchmarks', about: 'Run the benchmark suites locally without an LLM.' },
  ] },
  { title: 'Reference', pages: [
    { path: 'reference/cli', title: 'CLI', about: 'Every command, flag and exit code.', generated: true },
    { path: 'reference/slice-ops', title: 'Slice-op syntax', about: 'The .era file format, including acceptance steps.' },
    { path: 'reference/json-patch', title: 'JSON Patch', about: 'The JSON form of an edit.' },
    { path: 'reference/nodes', title: 'Node kinds and fields', about: 'The seven node kinds, the domain manifest, and the fields of each.' },
    { path: 'reference/policies', title: 'Policies', about: 'Who can run an action, and how action and entity policies combine.' },
    { path: 'reference/compute', title: 'Compute', about: 'The compute= fields and the order they run in.' },
    { path: 'reference/handler-ctx', title: 'Handler ctx', about: 'What a handler receives and what it can return.' },
    { path: 'reference/http', title: 'HTTP API', about: 'Routes, caller identity, inputs, response shapes and status codes.' },
    { path: 'reference/errors', title: 'Error codes', about: 'Every error code with a real failure packet and whether fix --apply repairs it.', generated: true },
  ] },
  { title: 'Concepts', pages: [
    { path: 'concepts/domain-graph', title: 'The domain graph', about: 'How an app is stored: one JSON file per node, grouped into domains.' },
    { path: 'concepts/context', title: 'Tiered views and token budgets', about: 'How an agent reads only the part of an app it needs.' },
    { path: 'concepts/receipts', title: 'Proof receipts', about: 'How era verify proves an app works without a browser.' },
    { path: 'concepts/fixes', title: 'Framework-applied fixes', about: 'Why Era repairs some errors itself, and where it stops.' },
  ] },
];

export const PAGES: Page[] = SECTIONS.flatMap(s => s.pages);
