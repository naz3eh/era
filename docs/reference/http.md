# HTTP API

`era serve` answers three kinds of request: action routes with JSON, screen routes with HTML, and `POST /mcp`.

## Who is calling

Era takes the caller from the first of these it finds:

1. The `x-user-email` header
2. The `x-era-user` header
3. The `as` query parameter

The value is an email or a numeric `id`, looked up in the entity named `user`. If there is no match, the request counts as signed out.

**Nothing verifies this value.** Anyone can send any email. See [Limitations](../limitations.md#security).

## Input

- Query parameters, the body and route parameters are merged. Route parameters win, then the body, then the query.
- Send the body as JSON with `content-type: application/json`, or as a form.
- A body that is not valid JSON is treated as empty.
- Inputs that are not fields of the entity are ignored by `op=` actions.

## Responses

| Action | Success | Body |
| :--- | :--- | :--- |
| `list` | 200 | `{"rows": [...], "count": n}` |
| `compute` | 200 | `{"rows": [...], "count": n}` |
| `get` | 200 | The row |
| `create` | 201 | The new row, including `id` |
| `update` | 200 | The updated row |
| `delete` | 200 | `{"deleted": 1}` |
| `handler` | 200, or what it returns | What it returns |

Errors have a code in `error`, and usually a `message`:

| Status | Code | When |
| :--- | :--- | :--- |
| 400 | `E_REQUIRED` | A create or update leaves a required field blank, or gives it a bad number. `fields` lists them |
| 400 | `E_EMPTY_CREATE`, `E_EMPTY_UPDATE`, `E_UPDATE_ID`, `E_DELETE_ID` | The input has no usable fields, or no `id` |
| 403 | `E_POLICY_DENY` | A policy refused the caller, signed in or not |
| 404 | `E_NOT_FOUND` | No such route or row. Deleting a missing row instead returns `{"deleted": 0}` |
| 500 | `E_HANDLER`, `E_SERVER` | Your handler threw, or Era failed |

## Listing rows

`op=list` returns rows in `id` order. Any field works as an equality filter in the query, such as `?done=0`. `limit` sets the maximum, 100 by default. It counts only rows the caller may see.

`op=get` takes `id`. A route such as `/api/tasks/:id` also works.

## Example

```sh
era init http-app
cd http-app
```

```era title="app.era"
domain app
entity city name:str! country:str! | any
action list op=list entity=city route=/api/cities method=GET
action get op=get entity=city route=/api/cities/:id method=GET
action create op=create entity=city route=/api/cities method=POST
action delete op=delete entity=city route=/api/cities/delete method=POST
```

```sh
era apply app.era
```

```sh serve
era serve --port 3000
```

```sh
api=localhost:3000/api/cities
post() { curl -s -w ' %{http_code}\n' -X POST "$api$1" -H 'content-type: application/json' -d "$2"; }
post '' '{"name":"Lyon","country":"fr"}'
post '' '{"name":"Lima","country":"pe"}'
post '' '{}'
curl -s -w ' %{http_code}\n' "$api?country=pe"
curl -s -w ' %{http_code}\n' "$api/1"
curl -s -w ' %{http_code}\n' "$api/9"
post /delete '{"id":1}'
post /delete '{"id":1}'
```

```text output
{"id":1,"name":"Lyon","country":"fr"} 201
{"id":2,"name":"Lima","country":"pe"} 201
{"error":"E_REQUIRED","message":"app.create: missing or invalid required fields: name, country","fields":["name","country"]} 400
{"rows":[{"id":2,"name":"Lima","country":"pe"}],"count":1} 200
{"id":1,"name":"Lyon","country":"fr"} 200
{"error":"E_NOT_FOUND","id":"9"} 404
{"deleted":1} 200
{"deleted":0} 404
```
