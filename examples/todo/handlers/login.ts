// Pure TS handler: email+password login. No framework imports; uses the
// declared ctx (db, now, user). Demo-grade: plaintext compare, not for
// production auth.
export async function handle(input: Record<string, unknown>, ctx: { db: { get(sql: string, p?: unknown[]): Record<string, unknown> | undefined } }) {
  const email = String(input.email ?? '');
  const pass = String(input.pass ?? '');
  if (!email || !pass) return { status: 400, body: { error: 'E_LOGIN_INPUT', message: 'email and pass required' } };
  const row = ctx.db.get('SELECT id, email, role FROM auth_user WHERE email = ? AND pass = ?', [email, pass]);
  if (!row) return { status: 401, body: { error: 'E_LOGIN_DENIED', message: 'bad credentials' } };
  return { status: 200, body: { id: row.id, email: row.email, role: row.role } };
}
