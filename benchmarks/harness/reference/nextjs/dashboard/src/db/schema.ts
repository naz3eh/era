import { sqliteTable, integer, text, real } from 'drizzle-orm/sqlite-core';

export const sales = sqliteTable('sales', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  item: text('item').notNull(),
  qty: integer('qty').notNull(),
  amount: real('amount').notNull(),
  region: text('region').notNull(),
});
