import { NextResponse } from 'next/server';
import { sqlite } from '../../../db';

export async function GET(req: Request) {
  const region = new URL(req.url).searchParams.get('region');
  const rows = (region
    ? sqlite.prepare('SELECT region, SUM(amount) AS revenue, COUNT(*) AS orders FROM sales WHERE region = ? GROUP BY region').all(region)
    : sqlite.prepare('SELECT region, SUM(amount) AS revenue, COUNT(*) AS orders FROM sales GROUP BY region').all()) as Record<string, unknown>[];
  return NextResponse.json({ rows, count: rows.length });
}
