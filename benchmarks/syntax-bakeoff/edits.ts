// Representative full-stack edits for the Day-1 syntax bake-off.
// Each edit expresses the SAME semantic change twice: once as compact
// slice ops and once as readable JSON Patch (RFC 6902 subset over
// /domains/<d>/<kind>/<name>). run.ts applies each to a fresh copy of
// fixture/, checks validity, and diffs the resulting graphs for
// equivalence.
export interface BakeoffEdit {
  id: string;
  title: string;
  slice: string;
  patch: string;                       // JSON Patch array, compact
  files?: Record<string, string>;      // extra app files the edit needs (e.g. .ts handlers)
}

export const EDITS: BakeoffEdit[] = [
  {
    id: 'e01-entity-field',
    title: 'add a field to an existing entity',
    slice: `domain catalog
entity book title:str! author:str isbn:str year:int genre:str available:bool=true`,
    patch: `[{"op":"replace","path":"/domains/catalog/entity/book","value":{"fields":[{"name":"title","type":"str","required":true},{"name":"author","type":"str"},{"name":"isbn","type":"str"},{"name":"year","type":"int"},{"name":"genre","type":"str"},{"name":"available","type":"bool","default":true}]}}]`,
  },
  {
    id: 'e02-entity-crud-bundle',
    title: 'new domain: entity + auto policy + two CRUD actions',
    slice: `domain reviews imports=catalog exports=review,review_policy,listReviews,createReview
entity review book:book! rating:int! text:text | auth
action listReviews op=list entity=review route=/api/reviews method=GET
action createReview op=create entity=review route=/api/reviews method=POST`,
    patch: `[{"op":"add","path":"/domains/reviews/domain.json","value":{"name":"reviews","purpose":"","exports":["review","review_policy","listReviews","createReview"],"imports":["catalog"]}},{"op":"add","path":"/domains/reviews/entity/review","value":{"fields":[{"name":"book","type":"book","required":true},{"name":"rating","type":"int","required":true},{"name":"text","type":"text"}]}},{"op":"add","path":"/domains/reviews/policy/review_policy","value":{"target":"review","who":"auth","ops":["read","create","update","delete","list"]}},{"op":"add","path":"/domains/reviews/action/listReviews","value":{"op":"list","entity":"review","route":"/api/reviews","method":"GET"}},{"op":"add","path":"/domains/reviews/action/createReview","value":{"op":"create","entity":"review","route":"/api/reviews","method":"POST"}}]`,
  },
  {
    id: 'e03-screen-new',
    title: 'new screen with text + bound list',
    slice: `domain catalog
screen browse @/browse + text "Browse books" + list catalog.list fields=title,author,year,available`,
    patch: `[{"op":"add","path":"/domains/catalog/screen/browse","value":{"route":"/browse","blocks":[{"type":"text","content":"Browse books"},{"type":"list","action":"catalog.list","fields":["title","author","year","available"]}]}}]`,
  },
  {
    id: 'e04-policy-new',
    title: 'new role policy on an entity',
    slice: `domain loans
policy loan_admin on loan who=role:admin ops=delete`,
    patch: `[{"op":"add","path":"/domains/loans/policy/loan_admin","value":{"target":"loan","who":"role:admin","ops":["delete"]}}]`,
  },
  {
    id: 'e05-accept-flow',
    title: 'multi-step acceptance flow across three domains',
    slice: `domain loans
ok loan-return-flow: call members.signup name="Bo" email="b@x.com" as m ; user $m ; call catalog.create title="Dune" author="Herbert" as b ; call loans.create book=$b.id borrower="Bo" due="2026-03-01" as l => loans.list has borrower="Bo" status="active" ; call loans.close id=$l.id status="returned" => loans.list has borrower="Bo" status="returned" ; => loans.list count 1 ; view /loans contains "returned"`,
    patch: `[{"op":"add","path":"/domains/loans/accept/loan-return-flow","value":{"steps":[{"do":"call","action":"members.signup","with":{"name":"Bo","email":"b@x.com"},"as":"m"},{"do":"user","user":"$m"},{"do":"call","action":"catalog.create","with":{"title":"Dune","author":"Herbert"},"as":"b"},{"do":"call","action":"loans.create","with":{"book":"$b.id","borrower":"Bo","due":"2026-03-01"},"as":"l"},{"do":"expect","action":"loans.list","where":{"borrower":"Bo","status":"active"}},{"do":"call","action":"loans.close","with":{"id":"$l.id","status":"returned"}},{"do":"expect","action":"loans.list","where":{"borrower":"Bo","status":"returned"}},{"do":"expect","action":"loans.list","count":1},{"do":"expect","view":"/loans","contains":"returned"}]}}]`,
  },
  {
    id: 'e06-cross-domain-screen',
    title: 'screen in members domain listing catalog books (new import)',
    slice: `domain members imports=catalog
screen memberCatalog @/member-catalog + list catalog.list fields=title,author,year`,
    patch: `[{"op":"replace","path":"/domains/members/domain.json","value":{"name":"members","purpose":"","exports":["member","member_policy","signup"],"imports":["catalog"]}},{"op":"add","path":"/domains/members/screen/memberCatalog","value":{"route":"/member-catalog","blocks":[{"type":"list","action":"catalog.list","fields":["title","author","year"]}]}}]`,
  },
  {
    id: 'e07-compute-action',
    title: 'declarative compute action (no handler)',
    slice: `domain loans
action stats compute={"source":"loan","groupBy":"status","aggregate":[{"fn":"count","as":"n"}]}`,
    patch: `[{"op":"add","path":"/domains/loans/action/stats","value":{"compute":{"source":"loan","groupBy":"status","aggregate":[{"fn":"count","as":"n"}]}}}]`,
  },
  {
    id: 'e08-handler-bundle',
    title: 'TS escape hatch: handler node + action + handler file',
    slice: `domain members
handler resetHandler file=handlers/reset.ts inputs={"email":"str"} effects=db.read,db.write
action reset handler=resetHandler route=/api/reset method=POST`,
    patch: `[{"op":"add","path":"/domains/members/handler/resetHandler","value":{"file":"handlers/reset.ts","inputs":{"email":"str"},"effects":["db.read","db.write"]}},{"op":"add","path":"/domains/members/action/reset","value":{"handler":"resetHandler","route":"/api/reset","method":"POST"}}]`,
    files: {
      'handlers/reset.ts': `export async function handle(input: Record<string, unknown>, ctx: { db: { get(sql: string, p?: unknown[]): Record<string, unknown> | undefined } }) {
  const email = String(input.email ?? '');
  const row = ctx.db.get('SELECT id, email FROM members_member WHERE email = ?', [email]);
  return { status: row ? 200 : 404, body: row ? { id: row.id, email: row.email } : { error: 'E_NOT_FOUND' } };
}
`,
    },
  },
  {
    id: 'e09-delete-node',
    title: 'delete an exported action (needs manifest exports fix)',
    slice: `domain catalog exports=book,book_policy,list,create
delete action get`,
    patch: `[{"op":"replace","path":"/domains/catalog/domain.json","value":{"name":"catalog","purpose":"","exports":["book","book_policy","list","create"],"imports":[]}},{"op":"remove","path":"/domains/catalog/action/get"}]`,
  },
  {
    id: 'e10-update-route',
    title: 'change an action route (full node replace)',
    slice: `domain loans
action close op=update entity=loan route=/api/loans/close-v2 method=POST`,
    patch: `[{"op":"replace","path":"/domains/loans/action/close","value":{"op":"update","entity":"loan","route":"/api/loans/close-v2","method":"POST"}}]`,
  },
];
