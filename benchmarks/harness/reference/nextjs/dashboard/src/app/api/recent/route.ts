import { NextResponse } from 'next/server';
import { sqlite } from '../../../db';

export async function GET() {
  const rows = sqlite.prepare('SELECT * FROM sales ORDER BY id DESC LIMIT 5').all() as Record<string, unknown>[];
  return NextResponse.json({ rows, count: rows.length });
}
