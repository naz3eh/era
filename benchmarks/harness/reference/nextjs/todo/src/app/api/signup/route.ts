import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { users } from '../../../db/schema';
import { input } from '../../../lib';

export async function POST(req: Request) {
  const body = await input(req);
  const email = String(body.email ?? '');
  const pass = String(body.pass ?? '');
  if (!email || !pass) return NextResponse.json({ error: 'E_SIGNUP_INPUT' }, { status: 400 });
  const r = sqlite.prepare('INSERT INTO users (email, pass, role) VALUES (?, ?, ?)').run(email, pass, String(body.role ?? 'user'));
  const row = sqlite.prepare('SELECT id, email, role FROM users WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
