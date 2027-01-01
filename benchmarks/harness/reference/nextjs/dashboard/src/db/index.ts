import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

const sqlite = new Database(process.env.BENCH_DB ?? 'bench.db');
sqlite.exec(`
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item TEXT NOT NULL,
  qty INTEGER NOT NULL,
  amount REAL NOT NULL,
  region TEXT NOT NULL
);
`);

export const db = drizzle(sqlite, { schema });
export { sqlite };
