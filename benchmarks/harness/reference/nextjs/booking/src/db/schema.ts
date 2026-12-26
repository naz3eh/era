import { sqliteTable, integer, text, real } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull(),
  pass: text('pass').notNull(),
  role: text('role').notNull().default('user'),
});

export const services = sqliteTable('services', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  duration: integer('duration').notNull().default(30),
  price: real('price').notNull().default(0),
});

export const bookings = sqliteTable('bookings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  service: integer('service').notNull(),
  customer: text('customer').notNull(),
  date: text('date').notNull(),
  slot: text('slot').notNull(),
  status: text('status').notNull().default('confirmed'),
  owner: integer('owner').notNull(),
});
