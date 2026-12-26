import { NextResponse } from 'next/server';
import { db, sqlite } from '../../../db';
import { sales } from '../../../db/schema';
import { input } from '../../../lib';

export async function GET() {
  const rows = db.select().from(sales).all();
  return NextResponse.json({ rows, count: rows.length });
}

export async function POST(req: Request) {
  const body = await input(req);
  const item = String(body.item ?? '');
  if (!item) return NextResponse.json({ error: 'E_SALE_ITEM' }, { status: 400 });
  const r = sqlite.prepare('INSERT INTO sales (item, qty, amount, region) VALUES (?, ?, ?, ?)').run(
    item, Number(body.qty ?? 0), Number(body.amount ?? 0), String(body.region ?? ''));
  const row = sqlite.prepare('SELECT * FROM sales WHERE id = ?').get(r.lastInsertRowid);
  return NextResponse.json(row, { status: 201 });
}
