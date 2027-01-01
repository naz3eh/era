// Deterministic token counter used for all Era token accounting and the
// syntax bake-off. This is a documented approximation of o200k-style BPE
// tokenization, chosen because it is dependency-free and fully
// reproducible. It is used for RELATIVE comparisons between representations,
// which is what the bake-off and --budget enforcement require.
//
// Rules (applied left to right over the input):
//   - maximal runs of [A-Za-z_] and digits/._- inside words count as one
//     lexical unit each, priced at max(1, ceil(len / 4)) tokens
//   - every other non-whitespace character counts as 1 token
//   - whitespace counts as 0 tokens
// Examples: "tasks" -> 1, "verification" -> 3, "a=b" -> 3, "  x  " -> 1

const WORD = /[A-Za-z0-9_]+(?:[.'-][A-Za-z0-9_]+)*/y;

export function countTokens(text: string): number {
  let i = 0, n = text.length, total = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue; }
    WORD.lastIndex = i;
    const m = WORD.exec(text);
    if (m && m.index === i) {
      const len = m[0].length;
      total += Math.max(1, Math.ceil(len / 4));
      i += len;
    } else {
      total += 1;
      i++;
    }
  }
  return total;
}

export function countJson(value: unknown): number {
  return countTokens(JSON.stringify(value));
}
