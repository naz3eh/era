import { NextResponse } from 'next/server';
import { sqlite } from '../../../../db';
import { caller, input } from '../../../../lib';

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const id = Number(body.id);
  if (!id) return NextResponse.json({ error: 'E_UPDATE_ID' }, { status: 400 });
  const cur = sqlite.prepare('SELECT * FROM tasks WHERE id = ? AND owner = ?').get(id, u.id) as Record<string, unknown> | undefined;
  if (!cur) return NextResponse.json({ error: 'E_NOT_FOUND', id }, { status: 404 });
  const title = body.title !== undefined ? String(body.title) : (cur.title as string);
  const done = body.done !== undefined ? (body.done ? 1 : 0) : (cur.done as number);
  sqlite.prepare('UPDATE tasks SET title = ?, done = ? WHERE id = ?').run(title, done, id);
  const row = sqlite.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  return NextResponse.json(row);
}
