import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { tasks } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import { caller, input } from '../../../lib';

export async function GET(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const rows = db.select().from(tasks).where(eq(tasks.owner, u.id)).all();
  return NextResponse.json({ rows, count: rows.length });
}

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const title = String(body.title ?? '');
  if (!title) return NextResponse.json({ error: 'E_TASK_TITLE' }, { status: 400 });
  const r = sqlite.prepare('INSERT INTO tasks (title, done, owner) VALUES (?, ?, ?)').run(title, body.done ? 1 : 0, u.id);
  const row = sqlite.prepare('SELECT * FROM tasks WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
