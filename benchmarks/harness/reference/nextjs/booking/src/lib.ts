import { db } from './db';
import { users } from './db/schema';
import { eq } from 'drizzle-orm';

export function caller(req: Request) {
  const email = req.headers.get('x-user-email') ?? new URL(req.url).searchParams.get('as');
  if (!email) return null;
  const rows = db.select().from(users).where(eq(users.email, email)).all();
  return rows[0] ?? null;
}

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
