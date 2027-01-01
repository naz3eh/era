import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';

export default async function NewPostPage() {
  const h = await headers();
  const email = h.get('x-user-email');
  return (
    <main>
      <h1>New post</h1>
      <form method="post" action={`/api/posts?as=${encodeURIComponent(email ?? '')}`}>
        <input name="title" placeholder="title" required />
        <textarea name="body" placeholder="body" required></textarea>
        <input name="status" placeholder="status" value="published" />
        <button type="submit">Post</button>
      </form>
    </main>
  );
}
