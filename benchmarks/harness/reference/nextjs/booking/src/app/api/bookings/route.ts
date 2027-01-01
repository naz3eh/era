import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { bookings } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import { caller, input } from '../../../lib';

export async function GET(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const rows = db.select().from(bookings).where(eq(bookings.owner, u.id)).all();
  return NextResponse.json({ rows, count: rows.length });
}

export async function POST(req: Request) {
  const u = caller(req);
  if (!u) return NextResponse.json({ error: 'E_POLICY_DENY' }, { status: 403 });
  const body = await input(req);
  const service = Number(body.service);
  const customer = String(body.customer ?? '');
  const date = String(body.date ?? '');
  const slot = String(body.slot ?? '');
  if (!service || !customer || !date || !slot) return NextResponse.json({ error: 'E_BOOKING_INPUT' }, { status: 400 });
  const r = sqlite.prepare('INSERT INTO bookings (service, customer, date, slot, status, owner) VALUES (?, ?, ?, ?, ?, ?)').run(service, customer, date, slot, 'confirmed', u.id);
  const row = sqlite.prepare('SELECT * FROM bookings WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
