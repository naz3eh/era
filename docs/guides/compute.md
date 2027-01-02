# Use compute actions

A compute action returns totals, groups or recent rows from an entity, with no code. This guide uses the dashboard example.

```sh
cp -R examples/dashboard my-app
cd my-app
```

## Add one

This action returns the average and largest sale in each region. Add it to the `analytics` domain, which is the last one in the file:

```sh
cat >> app.era <<'ERA'
action saleSize compute={"source":"sale","groupBy":"region","aggregate":[{"fn":"avg","field":"amount","as":"average"},{"fn":"max","field":"amount","as":"largest"}]} route=/api/saleSize method=GET
accept sale-size: => analytics.saleSize with region="west" has average=24.975 largest=29.97
ERA
era apply app.era
era verify
```

```text output
applied 14 ops -> rev 1
PASS analytics.dashboard-flow (3.2ms)
PASS analytics.sale-size (0.1ms)
PASS shop.seed-sales (0.1ms)
3/3 receipts pass verify=19.4ms
```

Write the JSON without spaces, or wrap it in single quotes: `compute='{"source": "sale"}'`.

The new criterion adds no sales of its own. Criteria run in name order and share one database, so it sees the sales that `dashboard-flow` created.

## Call it

```sh serve
era serve --port 3000
```

In a second terminal:

```sh
for sale in '{"item":"Widget","qty":2,"amount":20,"region":"west"}' \
            '{"item":"Widget","qty":1,"amount":10,"region":"west"}' \
            '{"item":"Gadget","qty":1,"amount":49,"region":"east"}'; do
  curl -s -X POST localhost:3000/api/sales -H 'content-type: application/json' -d "$sale" > /dev/null
done
curl -s localhost:3000/api/saleSize
```

```text output
{"rows":[{"region":"west","average":15,"largest":20},{"region":"east","average":49,"largest":49}],"count":2}
```

## Read the response

Compute actions and list actions both return `{"rows": [...], "count": n}`. `count` is the number of rows returned, not the number of source rows. An aggregate without `groupBy` returns one row, or no rows when the source is empty.

## Filter with query parameters

Each query parameter keeps only rows where that field equals the value. It applies to the source rows, before grouping:

```sh
curl -s 'localhost:3000/api/saleSize?region=west'
```

```text output
{"rows":[{"region":"west","average":15,"largest":20}],"count":1}
```

A parameter that is not a field of the source matches nothing, so you get no rows.

## Mind who can see the numbers

A compute action is public unless you add a policy, and with an entity as its source it reads every row, whoever owns it. Put `policy=role:admin` on the action when only admins should see the totals.

To give each user totals over their own rows, use a list action as the source. It runs as the caller, so its owner filter still applies:

```era
domain shop
entity user email:str!
entity order item:str! qty:int! owner:user | owner
action signup op=create entity=user policy=any
action add op=create entity=order
action list op=list entity=order
action myTotals compute={"source":"list","aggregate":[{"fn":"sum","field":"qty","as":"units"}]} policy=auth
accept own-totals: call signup email="a@x.com" as a ; call signup email="b@x.com" as b ;
  user $a ; call add item="pen" qty=2 ; user $b ; call add item="pen" qty=5 ;
  => myTotals has units=5 ; user $a ; => myTotals has units=2
```

With `"source":"order"` and no policy, anyone could read those totals. `era check` reports that as [`E_POLICY_UNSAFE`](../reference/errors.md#e_policy_unsafe).

## See also

- [Compute reference](../reference/compute.md)
- [Policy rules](../reference/policies.md)
