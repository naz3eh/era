import { db } from '../db';
import { sales } from '../db/schema';

export const dynamic = 'force-dynamic';

export default function DashboardPage() {
  const all = db.select().from(sales).all();
  const revenue = all.reduce((a, s) => a + s.amount, 0);
  const orders = all.length;
  const units = all.reduce((a, s) => a + s.qty, 0);
  const regions = [...new Set(all.map(s => s.region))];
  const byRegion = regions.map(r => {
    const rs = all.filter(s => s.region === r);
    return { region: r, revenue: rs.reduce((a, s) => a + s.amount, 0), orders: rs.length };
  });
  const recent = [...all].sort((a, b) => b.id - a.id).slice(0, 5);
  return (
    <main>
      <h1>Sales dashboard</h1>
      <section>
        <h2>Totals</h2>
        <p>revenue: {revenue} orders: {orders} units: {units}</p>
      </section>
      <section>
        <h2>By region</h2>
        <ul>{byRegion.map(r => <li key={r.region}>{r.region}: revenue {r.revenue} orders {r.orders}</li>)}</ul>
      </section>
      <section>
        <h2>Recent sales</h2>
        <ul>{recent.map(s => <li key={s.id}>{s.item} qty {s.qty} ${s.amount} ({s.region})</li>)}</ul>
      </section>
      <h2>Add sale</h2>
      <form method="post" action="/api/sales">
        <input name="item" placeholder="item" required />
        <input name="qty" type="number" placeholder="qty" />
        <input name="amount" type="number" step="0.01" placeholder="amount" />
        <input name="region" placeholder="region" />
        <button type="submit">Add</button>
      </form>
    </main>
  );
}
