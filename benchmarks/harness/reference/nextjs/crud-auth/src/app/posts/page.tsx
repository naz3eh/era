import { db } from '../../db';
import { posts } from '../../db/schema';

export const dynamic = 'force-dynamic';

export default function PostsPage() {
  const rows = db.select().from(posts).all();
  return (
    <main>
      <h1>Community feed</h1>
      <ul>
        {rows.map(p => <li key={p.id}><strong>{p.title}</strong> [{p.status}] — {p.body}</li>)}
      </ul>
    </main>
  );
}
