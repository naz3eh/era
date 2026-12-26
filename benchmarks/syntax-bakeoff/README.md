# Syntax bake-off (whitepaper 3.1, Week-1 Day-1)

Compares the two `era apply` wire formats on 10 representative
full-stack edits against `fixture/` (a 3-domain library app):

- **slice ops** — the compact declarative grammar documented in
  `packages/era/src/ops.ts`
- **JSON Patch** — RFC 6902 subset over `/domains/<d>/<kind>/<name>`

## Method

`run.ts` materializes the fixture once, then for every edit x format:

1. copies the pristine graph to a temp dir
2. writes any edit-supplied extra files (e.g. `.ts` handlers)
3. runs `applySource` and `checkApp`
4. records deterministic `countTokens` of the wire text, mutation op
   count, first-pass validity (apply ok AND zero check errors), and
   wall time
5. diffs the resulting graphs (stable stringify over all node specs +
   domain manifests) to prove the two encodings are equivalent

Winner rule (pre-registered): fewest total tokens across edits that
are both first-pass valid and graph-equivalent.

## Results (measured, `results.json`)

| edit | slice tok | patch tok | ratio |
|---|---|---|---|
| e01 entity field | 33 | 171 | 5.2x |
| e02 entity+CRUD bundle | 96 | 447 | 4.7x |
| e03 screen | 39 | 125 | 3.2x |
| e04 policy | 21 | 69 | 3.3x |
| e05 accept flow (9 steps) | 154 | 441 | 2.9x |
| e06 cross-domain screen | 36 | 189 | 5.3x |
| e07 compute action | 58 | 90 | 1.6x |
| e08 handler bundle | 59 | 152 | 2.6x |
| e09 delete + manifest | 22 | 116 | 5.3x |
| e10 route update | 31 | 81 | 2.6x |
| **total** | **549** | **1881** | **3.4x** |

First-pass validity: 10/10 for both formats. Graph equivalence: 10/10.
Apply wall time: ~1.3–3.8ms both formats (IO-bound, format-independent).

## Verdict: slice ops is the default wire format

Slice ops win on every edit, by 1.6x–5.3x, for three structural reasons:

1. **No JSON punctuation tax.** Every spec key, brace, bracket, quote,
   and comma costs a token. Slice ops encode the same semantics in
   `key=value` pairs and positional grammar.
2. **Node-granular replaces are still cheap.** JSON Patch cannot patch
   a single field — e01 resent all six entity fields as nested JSON
   (171 tok). The slice `entity` line resends them compactly (33 tok).
3. **Accept flows stay linear.** Nine accept steps cost 154 tok as
   `;`-separated steps vs 441 tok as nested JSON objects.

### Zero-nuance assessment (Day-1 criterion)

Slice grammar has exactly one correct form per construct — the header
grammar in `ops.ts` is the whole language, and `parseSlice` rejects
anything else (`E_SLICE_*`). JSON Patch is also unambiguous but forces
a coarser granularity: whole-node `replace` values, meaning agents must
author complete specs and cannot express "change one field". That is
not ambiguity, but it is more room for transcription error at scale.

JSON Patch remains supported (`era apply` auto-detects a leading `[`)
for interoperability and for edits that are genuinely array-shaped.

## Caveats

- `countTokens` is Era's deterministic approximation (whitespace = 0,
  punctuation = 1). It is used for relative comparison only; a real
  o200k count would likely widen the gap, since JSON carries more
  punctuation per semantic unit.
- "First-pass validity" here measures whether a correct encoding
  applies cleanly — agent error rates require the live LLM runs in
  `benchmarks/harness/`.
