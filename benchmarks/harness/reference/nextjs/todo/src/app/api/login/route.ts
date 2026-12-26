import { NextResponse } from 'next/server';
import { sqlite } from '../../../db';
import { input } from '../../../lib';

export async function POST(req: Request) {
  const body = await input(req);
  const row = sqlite.prepare('SELECT id, email, role FROM users WHERE email = ? AND pass = ?').get(String(body.email ?? ''), String(body.pass ?? '')) as { id: number; email: string; role: string } | undefined;
  if (!row) return NextResponse.json({ error: 'E_LOGIN_DENIED' }, { status: 401 });
  return NextResponse.json({ id: row.id, email: row.email, role: row.role });
}
