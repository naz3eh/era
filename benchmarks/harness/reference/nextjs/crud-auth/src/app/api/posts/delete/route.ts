import { NextResponse } from 'next/server';
import { sqlite } from '../../../../db';
import { caller, input } from '../../../../lib';

export async function POST(req: Request) {
  const u = caller(req);
  if (!u || u.role !== 'admin') return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const id = Number(body.id);
  if (!id) return NextResponse.json({ error: 'E_DELETE_ID' }, { status: 400 });
  const r = sqlite.prepare('DELETE FROM posts WHERE id = ?').run(id);
  return NextResponse.json({ deleted: r.changes }, { status: r.changes ? 200 : 404 });
}
