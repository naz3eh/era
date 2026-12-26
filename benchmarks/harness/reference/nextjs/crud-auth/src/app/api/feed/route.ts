import { NextResponse } from 'next/server';
import { db } from '../../../db';
import { posts } from '../../../db/schema';

export async function GET() {
  const rows = db.select().from(posts).all();
  return NextResponse.json({ rows, count: rows.length });
}
