import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { posts } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import { caller, input } from '../../../lib';

export async function GET(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const rows = db.select().from(posts).where(eq(posts.owner, u.id)).all();
  return NextResponse.json({ rows, count: rows.length });
}

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const title = String(body.title ?? '');
  const postbody = String(body.body ?? '');
  if (!title || !postbody) return NextResponse.json({ error: 'E_POST_INPUT' }, { status: 400 });
  const r = sqlite.prepare('INSERT INTO posts (title, body, owner, status) VALUES (?, ?, ?, ?)').run(title, postbody, u.id, String(body.status ?? 'published'));
  const row = sqlite.prepare('SELECT * FROM posts WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
