import { headers } from 'next/headers';
import { db } from '../../db';
import { tasks, users } from '../../db/schema';
import { eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

export default async function TasksPage() {
  const h = await headers();
  const email = h.get('x-user-email');
  const u = email ? db.select().from(users).where(eq(users.email, email)).get() : null;
  const rows = u ? db.select().from(tasks).where(eq(tasks.owner, u.id)).all() : [];
  return (
    <main>
      <h1>My tasks</h1>
      <ul>
        {rows.map(t => <li key={t.id}>{t.done ? '[x] ' : '[ ] '}{t.title}</li>)}
      </ul>
      <form method="post" action={`/api/tasks?as=${encodeURIComponent(email ?? '')}`}>
        <input name="title" placeholder="title" required />
        <label><input type="checkbox" name="done" value="true" /> done</label>
        <button type="submit">Add</button>
      </form>
    </main>
  );
}
