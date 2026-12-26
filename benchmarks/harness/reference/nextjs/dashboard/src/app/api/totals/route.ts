import { NextResponse } from 'next/server';
import { sqlite } from '../../../db';

export async function GET() {
  const row = sqlite.prepare('SELECT COALESCE(SUM(amount),0) AS revenue, COUNT(*) AS orders, COALESCE(SUM(qty),0) AS units FROM sales').get() as Record<string, unknown>;
  return NextResponse.json({ rows: [row], count: 1 });
}
