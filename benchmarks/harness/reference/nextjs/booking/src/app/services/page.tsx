import { db } from '../../db';
import { services } from '../../db/schema';

export const dynamic = 'force-dynamic';

export default function ServicesPage() {
  const rows = db.select().from(services).all();
  return (
    <main>
      <h1>Services</h1>
      <ul>
        {rows.map(s => <li key={s.id}>{s.name} — {s.duration}min ${s.price}</li>)}
      </ul>
      <h2>Add service</h2>
      <form method="post" action="/api/services">
        <input name="name" placeholder="name" required />
        <input name="duration" type="number" placeholder="duration" />
        <input name="price" type="number" step="0.01" placeholder="price" />
        <button type="submit">Add</button>
      </form>
    </main>
  );
}
