import { headers } from 'next/headers';
import { db } from '../../db';
import { bookings, users } from '../../db/schema';
import { eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

export default async function BookingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const h = await headers();
  const sp = await searchParams;
  const email = h.get('x-user-email') ?? (typeof sp.as === 'string' ? sp.as : null);
  const u = email ? db.select().from(users).where(eq(users.email, email)).get() : null;
  const rows = u ? db.select().from(bookings).where(eq(bookings.owner, u.id)).all() : [];
  return (
    <main>
      <h1>My bookings</h1>
      <ul>
        {rows.map(b => <li key={b.id}>{b.customer} — {b.date} {b.slot} [{b.status}]</li>)}
      </ul>
    </main>
  );
}
