export async function input(req: Request): Promise<Record<string, unknown>> {
  const ct = req.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    try { return await req.json(); } catch { return {}; }
  }
  if (ct.includes('form')) {
    const f = await req.formData();
    const out: Record<string, unknown> = {};
    f.forEach((v, k) => { out[k] = v; });
    return out;
  }
  return {};
}
