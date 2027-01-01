import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';

export default async function BookPage() {
  const h = await headers();
  const email = h.get('x-user-email');
  return (
    <main>
      <h1>Book a service</h1>
      <form method="post" action={`/api/bookings?as=${encodeURIComponent(email ?? '')}`}>
        <input name="service" type="number" placeholder="service id" required />
        <input name="customer" placeholder="customer" required />
        <input name="date" placeholder="YYYY-MM-DD" required />
        <input name="slot" placeholder="10:00" required />
        <button type="submit">Book</button>
      </form>
    </main>
  );
}
