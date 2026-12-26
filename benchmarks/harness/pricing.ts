// Published model list pricing (USD per million tokens) for cost accounting
// (whitepaper 6.2). Rates are Anthropic first-party list prices; override via
// env vars if pricing changes before publication. Cached input is billed at
// the cache-read rate; cache writes at 1.25x input.
export interface ModelPrice { input: number; output: number; cacheRead: number; cacheWrite: number }

const TABLE: Record<string, ModelPrice> = {
  'claude-sonnet-4-5':  { input: 3,  output: 15, cacheRead: 0.30, cacheWrite: 3.75 },
  'claude-sonnet-4':    { input: 3,  output: 15, cacheRead: 0.30, cacheWrite: 3.75 },
  'claude-opus-4-1':    { input: 15, output: 75, cacheRead: 1.50, cacheWrite: 18.75 },
  'claude-opus-4-5':    { input: 15, output: 75, cacheRead: 1.50, cacheWrite: 18.75 },
  'claude-haiku-4-5':   { input: 1,  output: 5,  cacheRead: 0.10, cacheWrite: 1.25 },
};

export function priceFor(model: string): ModelPrice {
  const key = Object.keys(TABLE).find(k => model.includes(k)) ?? 'claude-sonnet-4-5';
  const p = TABLE[key];
  return {
    input: Number(process.env.ERA_PRICE_INPUT ?? p.input),
    output: Number(process.env.ERA_PRICE_OUTPUT ?? p.output),
    cacheRead: Number(process.env.ERA_PRICE_CACHE_READ ?? p.cacheRead),
    cacheWrite: Number(process.env.ERA_PRICE_CACHE_WRITE ?? p.cacheWrite),
  };
}

export interface Usage { uncachedInput: number; cachedInput: number; cacheWrite?: number; output: number }

export function costUsd(usage: Usage, model: string): number {
  const p = priceFor(model);
  return (usage.uncachedInput * p.input + usage.cachedInput * p.cacheRead + (usage.cacheWrite ?? 0) * p.cacheWrite + usage.output * p.output) / 1_000_000;
}
