import { NextResponse } from 'next/server';
import { sqlite } from '../../../../db';
import { caller, input } from '../../../../lib';

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const id = Number(body.id);
  const status = String(body.status ?? 'cancelled');
  if (!id) return NextResponse.json({ error: 'E_UPDATE_ID' }, { status: 400 });
  const cur = sqlite.prepare('SELECT * FROM bookings WHERE id = ? AND owner = ?').get(id, u.id) as Record<string, unknown> | undefined;
  if (!cur) return NextResponse.json({ error: 'E_NOT_FOUND', id }, { status: 404 });
  sqlite.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
  const row = sqlite.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  return NextResponse.json(row);
}
