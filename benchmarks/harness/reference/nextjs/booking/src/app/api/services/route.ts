import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { services } from '../../../db/schema';
import { input } from '../../../lib';

export async function GET() {
  const rows = db.select().from(services).all();
  return NextResponse.json({ rows, count: rows.length });
}

export async function POST(req: Request) {
  const body = await input(req);
  const name = String(body.name ?? '');
  if (!name) return NextResponse.json({ error: 'E_SERVICE_NAME' }, { status: 400 });
  const duration = Number(body.duration ?? 30);
  const price = Number(body.price ?? 0);
  const r = sqlite.prepare('INSERT INTO services (name, duration, price) VALUES (?, ?, ?)').run(name, duration, price);
  const row = sqlite.prepare('SELECT * FROM services WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
