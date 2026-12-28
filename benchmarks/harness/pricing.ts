// Published model list pricing (USD per million tokens) for cost accounting
// (whitepaper 6.2). Rates are Anthropic first-party list prices; override via
// env vars if pricing changes before publication. Cached input is billed at
// the cache-read rate; cache writes are billed per TTL: 5-minute ephemeral at
// 1.25x input, 1-hour ephemeral at 2x input.
export interface ModelPrice {
  input: number;        // uncached input
  output: number;
  cacheRead: number;    // cache read
  cacheWrite5m: number; // 5-minute ephemeral cache write
  cacheWrite1h: number; // 1-hour ephemeral cache write
}

const TABLE: Record<string, ModelPrice> = {
  // most specific names first: matching is substring-based
  'claude-opus-4-5':    { input: 5,  output: 25, cacheRead: 0.50, cacheWrite5m: 6.25,  cacheWrite1h: 10 },
  'claude-opus-4-1':    { input: 15, output: 75, cacheRead: 1.50, cacheWrite5m: 18.75, cacheWrite1h: 30 },
  'claude-sonnet-4-5':  { input: 3,  output: 15, cacheRead: 0.30, cacheWrite5m: 3.75,  cacheWrite1h: 6 },
  'claude-sonnet-4':    { input: 3,  output: 15, cacheRead: 0.30, cacheWrite5m: 3.75,  cacheWrite1h: 6 },
  'claude-haiku-4-5':   { input: 1,  output: 5,  cacheRead: 0.10, cacheWrite5m: 1.25,  cacheWrite1h: 2 },
  // OpenAI standard tier, short context (<=272k input): cache writes map
  // 30m -> cacheWrite5m slot, 12h -> cacheWrite1h slot.
  'gpt-6.3-astra':      { input: 8,  output: 40, cacheRead: 0.40, cacheWrite5m: 10,    cacheWrite1h: 20 },
  'gpt-6.2-sol':        { input: 2,  output: 10, cacheRead: 0.10, cacheWrite5m: 2.50,  cacheWrite1h: 5 },
};

// Returns null for unknown models — callers must surface that as "unpriced"
// rather than silently billing at another model's rates.
export function priceFor(model: string): ModelPrice | null {
  const key = Object.keys(TABLE).find(k => model.includes(k));
  if (!key) return null;
  const p = TABLE[key];
  return {
    input: Number(process.env.ERA_PRICE_INPUT ?? p.input),
    output: Number(process.env.ERA_PRICE_OUTPUT ?? p.output),
    cacheRead: Number(process.env.ERA_PRICE_CACHE_READ ?? p.cacheRead),
    cacheWrite5m: Number(process.env.ERA_PRICE_CACHE_WRITE_5M ?? p.cacheWrite5m),
    cacheWrite1h: Number(process.env.ERA_PRICE_CACHE_WRITE_1H ?? p.cacheWrite1h),
  };
}

export interface Usage {
  uncachedInput: number;
  cachedInput: number;
  cacheWrite5m?: number; // 5-minute ephemeral writes
  cacheWrite1h?: number; // 1-hour ephemeral writes
  cacheWrite?: number;   // unsplit total fallback, billed at the 5m rate
  output: number;
}

// Returns null when the model has no published price — never guesses.
export function costUsd(usage: Usage, model: string): number | null {
  const p = priceFor(model);
  if (!p) return null;
  const cw5 = usage.cacheWrite5m ?? usage.cacheWrite ?? 0;
  const cw1 = usage.cacheWrite1h ?? 0;
  return (usage.uncachedInput * p.input + usage.cachedInput * p.cacheRead
    + cw5 * p.cacheWrite5m + cw1 * p.cacheWrite1h + usage.output * p.output) / 1_000_000;
}
