# Compute

`compute=` takes a JSON object and returns `{"rows": [...], "count": n}`.

| Field | Meaning |
| :--- | :--- |
| `source` | An entity, or a list or compute action |
| `filter` | Keeps rows where each field equals the value |
| `groupBy` | One field. Returns one row per distinct value |
| `aggregate` | List of `{"fn", "field", "as"}`. `as` names the result |
| `limit` | Keeps the first n rows of the result |

`fn` is one of:

| `fn` | Result |
| :--- | :--- |
| `count` | Number of rows. Needs no `field` |
| `sum`, `avg`, `min`, `max` | Over `field`. Missing values and text count as 0 |

## Order of steps

1. Read every row of the source. An entity's rows come in `id` order, whoever owns them. An action runs as the same caller with its own policies, so an owner-filtered list stays filtered. The default limit of 100 does not apply.
2. Apply `filter` and the caller's inputs. Each input, such as a query parameter, is an equality filter. It overrides a `filter` value for the same field, so `filter` is not a security boundary. `id` is ignored.
3. Group and aggregate. Rows then contain only the `groupBy` field and the `as` names.
4. Apply `limit`.

Without `groupBy` or `aggregate`, you get the source rows. There is no sorting, and groups appear in the order they are first seen.

## Example

```sh
era init compute-app
cd compute-app
```

```era title="app.era"
domain shop
entity order item:str! qty:int! status:str=open | any
action add op=create entity=order route=/api/orders method=POST
action open compute={"source":"order","filter":{"status":"open"},"groupBy":"item","aggregate":[{"fn":"sum","field":"qty","as":"units"},{"fn":"count","as":"orders"}]} route=/api/open method=GET
action first compute={"source":"order","limit":1} route=/api/first method=GET
accept open-orders: => open empty ;
  call add item="pen" qty=2 ; call add item="pen" qty=3 ; call add item="cup" qty=1 status="done" ;
  => open count 1 ; => open has item="pen" units=5 orders=2 ;
  => open with status="done" has item="cup" units=1 ;
  => first has item="pen" qty=2
```

```sh
era apply app.era
era verify
```

```text output
applied 6 ops -> rev 1
PASS shop.open-orders (0.8ms)
1/1 receipts pass verify=2.7ms
```

## Limits in v0.1

- Era reads the whole table on every call.
- With an entity as its source, the action ignores row ownership. It is public unless it has a policy. See [Policies](policies.md#what-owner-does).
