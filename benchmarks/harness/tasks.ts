// Benchmark task definitions (whitepaper 6.1). The prompt is IDENTICAL
// across all three stacks and describes behavior only — wire format
// (routes, auth mechanism, response envelopes, status codes) is each
// stack's own convention, documented in that stack's setupDoc and bound
// to the held-back suite via acceptance/routes/<stack>/<task>.json.
// Agents never see the acceptance files.
export interface Expect {
  status?: number | number[]; // exact code, or set of acceptable codes (e.g. [401,403] = rejected)
  jsonHas?: unknown;        // deep subset match (arrays: each expected elem matches some actual elem)
  count?: number;           // body.count ?? body.rows.length ?? array length
  contains?: string;        // raw response text substring
  notContains?: string;
}
export type Step =
  | { do: 'call'; op: string; args?: Record<string, unknown>; as?: string; capture?: Record<string, string>; expect?: Expect }
  | { do: 'expect'; expect: Expect };

export interface Task {
  id: string;
  title: string;
  prompt: string;           // identical across stacks
  acceptance: string;       // path to held-back step file, relative to harness dir
}

// Stack-neutral behavioral contract shared by all four prompts. The
// per-stack setupDoc (prepended to this prompt for live agents) maps each
// operation to that stack's idiomatic HTTP surface.
const BEHAVIOR = `
Behavioral contract (identical on every stack; the held-back suite verifies behavior, not wire format):
- Accounts: signup with email+password returns the created user; login verifies credentials and returns the user; bad credentials are rejected. Signup requires no fields beyond those listed and has no password-strength rules — any non-empty password is accepted.
- Caller identity: the suite authenticates as a specific account and expects that account's private data only. Each stack's setup notes describe how sessions/identity work there.
- Collections: list returns the caller-visible rows; create returns the created row; update returns the updated row; delete removes the row and reports the deletion.
- Rejections: anonymous or unauthorized calls to protected operations must be rejected (any 4xx).
- Pages: the listed routes must be server-rendered HTML containing the specified text; interactive behavior beyond rendering is not tested.
- Data: the store starts completely empty — do not pre-seed demo or example rows anywhere; the suite creates every row itself.`;

export const TASKS: Task[] = [
  {
    id: 'todo',
    title: 'Task manager with owner-scoped items',
    prompt: `Build a full-stack task manager web app.

Features:
- User accounts: signup with email+password; login verifies credentials and returns the user.
- Tasks: each user owns their tasks. Fields: title (required string), done (boolean, default false), owner (the owning user, set automatically from the caller).
- Required operations (expose each over HTTP using this stack's conventions — the stack setup notes name the exact surface):
  - signup {email, pass} -> created user
  - login {email, pass} -> user; reject bad credentials
  - tasks.list -> caller's tasks only; anonymous rejected
  - tasks.create {title, done?} -> created task owned by caller
  - tasks.update {id, title?, done?} -> updated task
  - tasks.delete {id} -> deletes caller's task
- UI: a page at /tasks server-rendered containing the text "My tasks", listing the caller's tasks, with an HTML form for creating a task (fields: title, done).
${BEHAVIOR}
Implement this in the stack configured in this workspace.`,
    acceptance: 'acceptance/todo.json',
  },
  {
    id: 'booking',
    title: 'Service booking with slot availability',
    prompt: `Build a full-stack service-booking web app.

Features:
- User accounts: signup with email+password; login verifies credentials.
- Services catalog: fully public — anonymous callers can list AND create services, no auth needed. Fields: name (required), duration minutes (int, default 30), price (float, default 0).
- Bookings: owner-scoped per user. Fields: service (reference to a service), customer name, date (string YYYY-MM-DD), slot (string like "10:00"), status (default "confirmed"), owner (set automatically).
- Required operations:
  - signup {email, pass} -> created user
  - services.list -> public list of services
  - services.create {name, duration?, price?} -> created service
  - bookings.list -> caller's bookings only; anonymous rejected
  - bookings.create {service, customer, date, slot} -> created booking owned by caller
  - bookings.cancel {id, status} -> updates the booking (used with status="cancelled")
  - slots.query {date} -> availability rows grouped by slot with a "booked" count, e.g. rows like {"slot":"10:00","booked":1}; the booked count includes every booking at that slot regardless of status (cancelled bookings still count)
- UI: /services lists services (public); /bookings shows the caller's bookings including status; /book renders a booking form (service, customer, date, slot).
${BEHAVIOR}
Implement this in the stack configured in this workspace.`,
    acceptance: 'acceptance/booking.json',
  },
  {
    id: 'dashboard',
    title: 'Sales analytics dashboard',
    prompt: `Build a full-stack sales analytics dashboard.

Features:
- Sales records: public read/write for this demo. Fields: item (required), qty (int), amount (float), region (string).
- Computed analytics (all return row lists):
  - totals -> one row: {"revenue": sum(amount), "orders": count, "units": sum(qty)} across all sales
  - byRegion -> rows grouped by region: {"region","revenue","orders"}; accepts an optional region filter applied before aggregating
  - recent -> the most recent sales rows (up to 5)
- Required operations:
  - sales.list -> all sales
  - sales.create {item, qty, amount, region} -> created sale
  - totals.query, byRegion.query {region?}, recent.query -> the analytics above
- UI: / renders an HTML dashboard containing the text "Sales dashboard" and showing totals, per-region revenue/orders, and recent sales — the page must include the literal labels "revenue" and "orders".
${BEHAVIOR}
Implement this in the stack configured in this workspace.`,
    acceptance: 'acceptance/dashboard.json',
  },
  {
    id: 'crud-auth',
    title: 'Multi-entity CRUD with role-scoped access',
    prompt: `Build a full-stack community posts app with role-scoped access.

Features:
- User accounts: signup with email+password+optional role (default "user"); login verifies credentials.
- Posts: fields title (required), body (required text), owner (auto), status (default "published").
- Access rules:
  - Anyone (including anonymous) can read the public feed of all posts.
  - A user can list/create/update only their own posts.
  - Only users with role "admin" can delete posts.
- Required operations:
  - signup {email, pass, role?} -> created user (role honored when provided)
  - login {email, pass} -> user; reject bad credentials
  - feed.list -> all posts, public (no auth needed)
  - posts.list -> caller's own posts only; anonymous rejected
  - posts.create {title, body, status?} -> created post owned by caller
  - posts.update {id, title?, body?, status?} -> updated post
  - posts.delete {id} -> deletes a post; admin role required (non-admin and anonymous rejected)
- UI: /posts renders the public feed HTML (contains post titles); /new renders a create-post form (title, body, status).
${BEHAVIOR}
Implement this in the stack configured in this workspace.`,
    acceptance: 'acceptance/crud-auth.json',
  },
];
