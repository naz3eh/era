import { NextResponse } from 'next/server';
import { sqlite } from '../../../../db';
import { caller, input } from '../../../../lib';

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const id = Number(body.id);
  if (!id) return NextResponse.json({ error: 'E_UPDATE_ID' }, { status: 400 });
  const cur = sqlite.prepare('SELECT * FROM posts WHERE id = ? AND owner = ?').get(id, u.id) as Record<string, unknown> | undefined;
  if (!cur) return NextResponse.json({ error: 'E_NOT_FOUND', id }, { status: 404 });
  const title = body.title !== undefined ? String(body.title) : (cur.title as string);
  const postbody = body.body !== undefined ? String(body.body) : (cur.body as string);
  const status = body.status !== undefined ? String(body.status) : (cur.status as string);
  sqlite.prepare('UPDATE posts SET title = ?, body = ?, status = ? WHERE id = ?').run(title, postbody, status, id);
  const row = sqlite.prepare('SELECT * FROM posts WHERE id = ?').get(id);
  return NextResponse.json(row);
}
