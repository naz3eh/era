import { NextResponse } from 'next/server';
import { sqlite } from '../../../db';

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get('date') ?? '';
  const rows = sqlite.prepare('SELECT slot, COUNT(*) AS booked FROM bookings WHERE date = ? GROUP BY slot ORDER BY slot').all(date) as Record<string, unknown>[];
  return NextResponse.json({ rows, count: rows.length });
}
