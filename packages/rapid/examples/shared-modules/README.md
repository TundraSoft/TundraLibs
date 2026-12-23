# Shared modules

A small shop, and every way to reach it. The business rules are
`@tundralibs/modulator` classes in `shared/`. They know nothing about HTTP. Two
web apps, a command line, an endpoint for AI agents and a jobs process use the
same classes; the web apps map paths to operations in a `routes.ts` table from
`@tundralibs/rapid/bridge`. Two tenants, `north` and `south`, share one SQLite
database.

```text
shared/
  models/      the norm tables
  ports.ts     what modules inject: tenants, sender, files, payment secret
  catalog/     Pricing, Products, Stock
  sales/       Orders, Payments
  platform/    Audit, Notifications, Reports
  host.ts      mounts the modules, the same way in every process
  database.ts  the connection, the unit of work and the job lock
apps/
  console/     47530  staff: pages, and JSON under /api
  partners/    47531  partners by key: JSON only, and a module of its own
  notes/       47532  no sign-in: one module and a table, in one file
  notes-fn/    47533  the same app in function-style routes, no module
  agents/      47534  the commands as tools for an AI agent
  storage/     47535  stands in for an object store
  jobs/               runs the schedules; start as many as you like
  cli/                every command, on the command line
migrations/    written by `setup.ts snapshot`, applied by `setup.ts`
tests/         one test for each scenario below
```

## Run it

From the repository root. `setup.ts` deletes `.data/` and makes it again;
`start.ts` starts all six web apps and two jobs runners, and Ctrl-C stops them.

```bash
deno run -A packages/rapid/examples/shared-modules/setup.ts
deno run -A packages/rapid/examples/shared-modules/start.ts
```

Both also run on Bun, `bun <file>`, and on Node, `node --import tsx <file>`.
Give the entry file of a web app the argument `routes`, and it prints what it
serves instead of starting: what `rapid routes <file>` prints.

The tests, on each runtime:

```bash
deno run -A packages/rapid/examples/shared-modules/test.ts
bun test packages/rapid/examples/shared-modules/
node --import tsx --test 'packages/rapid/examples/shared-modules/tests/*.test.ts'
```

`test.ts` is there because the repository's Deno configuration leaves
`examples/` out of `deno test`.

## Scenarios

Each table names the code and the test. The block under it holds the commands
and what they printed, from one run in this order right after `setup.ts`; ids
and times will differ. They need `curl` and `jq`, and these names:

```text
$ C=http://localhost:47530/api P=http://localhost:47531 A=http://localhost:47534/mcp
$ post() { curl -s -H content-type:application/json "$@"; }
$ code() { curl -s -o /dev/null -w '%{http_code}\n' "$@"; }
$ head_of() { curl -s -o /dev/null -D - "$@"; }
$ shop() { deno run -A packages/rapid/examples/shared-modules/apps/cli/main.ts "$@"; }
$ ID=$(curl -s "$C/products?search=CHAIR-01" -H x-user:ada | jq -r '.[0].id')
```

### Reading

| Scenario                       | Code                    | Test in `tests/`                                                     |
| ------------------------------ | ----------------------- | -------------------------------------------------------------------- |
| one record                     | `Products.view`         | `reading`: one record                                                |
| a paged list                   | `Products.list`         | `reading`: a paged list, with a size above the maximum lowered to it |
| sort, filter and search        | `Products.list`         | `reading`: sort, filter and search                                   |
| the whole list as a stream     | `Products.everything`   | `reading`: a whole list as a stream                                  |
| a different shape for each app | `PartnerCatalog.offers` | `reading`: a different shape for another app                         |

```text
one record
$ curl -s $C/products/$ID -H x-user:ada | jq -c .
{"id":"ffd1758d-404d-4ab6-9c1c-da2adb1b101c","sku":"CHAIR-01","name":"Chair number 1","note":null,"price":10,"status":"active","version":1}

a paged list
$ head_of "$C/products?page=3" -H x-user:ada | grep '^x-[pt]'
x-page-number: 3
x-page-size: 5
x-total-rows: 12

sort, filter, search
$ curl -s "$C/products?status=active&sort=price:desc&limit=2" -H x-user:ada | jq -c '.[] | [.sku, .price]'
["CHAIR-11",35]
["CHAIR-10",32.5]
$ curl -s "$C/products?search=number%2011" -H x-user:ada | jq -c '.[] | [.sku, .name]'
["CHAIR-11","Chair number 11"]

the whole list as a stream
$ curl -s $C/products.ndjson -H x-user:ada | tail -1
{"id":"0871ae53-2261-4367-b592-87fa24a1a739","sku":"CHAIR-12","name":"Chair number 12","note":null,"price":37.5,"status":"draft","version":1}

a different shape for another app
$ curl -s $P/offers -H x-partner-key:demo-acme | jq -c '.[0]'
{"sku":"CHAIR-01","name":"Chair number 1","price":10}
```

### Changing

| Scenario                                    | Code                                                   | Test in `tests/`                                                          |
| ------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| create, with its address                    | `Products.create`; the row sets `location`             | `changing`: create, with the address of what was made                     |
| partial edit; not sent differs from empty   | `Products.edit`                                        | `changing`: a partial edit tells a field left out from one set to nothing |
| version conflict                            | `Products.edit`                                        | `changing`: a version conflict                                            |
| remove, with a question on the command line | `Products.remove`, `effect: 'remove'`                  | `changing`: remove asks first on the command line                         |
| bulk change with a result for each item     | `Products.import`                                      | `changing`: a bulk change answers for each item                           |
| duplicate                                   | `Products.create`                                      | `changing`: a duplicate is a conflict on its field                        |
| bad input, by field                         | the schemas; `Pricing.quote`                           | `changing`: bad input names every field that is wrong                     |
| one unit of work across two modules         | `Orders.place`; `transactions` in `shared/database.ts` | `changing`: one unit of work across modules is undone whole               |

```text
create, with its address
$ post -i $C/products -H x-user:ada -d '{"sku":"stool-1","name":"Stool","price":12.5}' | grep '^HTTP\|^location'
HTTP/1.1 201 Created
location: /api/products/02bc553f-7042-4904-976f-14c507a0b3b2

a partial edit: a note set, left out, cleared
$ post -X PATCH $C/products/$ID -H x-user:ada -d '{"note":"Oak"}' | jq -c '[.name, .note, .price, .version]'
["Chair number 1","Oak",10,2]
$ post -X PATCH $C/products/$ID -H x-user:ada -d '{"price":11}' | jq -c '[.name, .note, .price, .version]'
["Chair number 1","Oak",11,3]
$ post -X PATCH $C/products/$ID -H x-user:ada -d '{"note":null}' | jq -c '[.name, .note, .price, .version]'
["Chair number 1",null,11,4]

a version conflict
$ post -X PATCH $C/products/$ID -H x-user:ada -d '{"price":12,"version":1}' | jq -c '[.details.code, .message]'
["PRODUCT_CHANGED","CHAIR-01 is at version 4 now. Look at it again"]

remove asks first; here nobody can answer
$ shop north catalog.products.remove --id $ID < /dev/null
catalog.products.remove removes something: add --yes

a bulk change, item by item
$ post $C/products/import -H x-user:ada -d '{"products":[{"sku":"stool-2","name":"Low stool","price":9},{"sku":"chair-01","name":"Again","price":9}]}' | jq -c '.[] | [.sku, .problem]'
["STOOL-2",null]
["CHAIR-01","CHAIR-01 is taken"]

a duplicate
$ post $C/products -H x-user:ada -d '{"sku":"stool-1","name":"Stool","price":9}' | jq -c .details
{"code":"SKU_TAKEN","fields":{"sku":"Already in use"}}

bad input, and a field nobody declared
$ post $C/products -H x-user:ada -d '{"sku":"x","name":"","price":9}' | jq -c .details.fields
{"sku":"Use 3 to 32 letters, digits or dashes","name":"Give it a name"}
$ post $C/products -H x-user:ada -d '{"sku":"stool-3","name":"Stool","price":9,"nme":1}' | jq -c .details.fields
{"nme":"Not taken"}

one unit of work across two modules: CHAIR-02 was reserved first, and is back
$ post $C/orders -H x-user:ada -d '{"lines":[{"sku":"chair-02","quantity":2},{"sku":"chair-03","quantity":11}]}' | jq -r .message
Only 10 of CHAIR-03 left
$ curl -s $C/stock -H x-user:ada | jq -c '.[1]'
{"sku":"CHAIR-02","onHand":10}
```

The order changes `Stock`, `Orders` and the audit in one SQLite transaction. That
works because no module injects the database: `ShopModule.db` takes it from
`this.unit()`, which is the transaction while one is open and the plain handle
otherwise. A module that kept the plain handle would wait 30 seconds for the
connection the transaction holds; `outsideUnits` in `shared/database.ts` makes
that an error at once.

### Files

| Scenario                     | Code                                    | Test in `tests/`                                                      |
| ---------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| download, made as it is sent | `Products.csv`                          | `files`: a download that is made as it is sent                        |
| upload with limits           | `Products.setPhoto`                     | `files`: an upload is held to its size and type                       |
| shown or downloaded          | `show` in `apps/console/routes.ts`      | `files`: shown in the browser or downloaded, as the row says          |
| link to outside storage      | `Products.photoLink`; `shared/files.ts` | `files`: a link to outside storage, good for a while and for one file |

```text
an export made as it is sent
$ curl -si $C/products.csv -H x-user:ada | grep '^content-disp\|^CHAIR-02'
content-disposition: attachment; filename="products.csv"; filename*=UTF-8''products.csv
CHAIR-02,"Chair number 2",12.5,active

an upload, then one that is too large
$ T=$(mktemp -d)
$ echo iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg== | base64 -d > $T/dot.png
$ { cat $T/dot.png; head -c 1000000 /dev/zero; } > $T/big.png
$ code $C/products/$ID/photo -H x-user:ada -F photo=@$T/dot.png
204
$ curl -s $C/products/$ID/photo -H x-user:ada -F photo=@$T/big.png | jq -c .details.fields
{"photo":"Send at most 1000000 bytes"}

shown, or downloaded
$ head_of $C/products/$ID/photo -H x-user:ada | grep ^content-disp
content-disposition: inline; filename="CHAIR-01.png"; filename*=UTF-8''CHAIR-01.png
$ head_of $C/products/$ID/photo/download -H x-user:ada | grep ^content-disp
content-disposition: attachment; filename="CHAIR-01.png"; filename*=UTF-8''CHAIR-01.png

a link to outside storage, followed
$ head_of $C/products/$ID/photo/link -H x-user:ada | grep '^HTTP\|^location'
HTTP/1.1 302 Found
location: http://localhost:47535/ffd1758d-404d-4ab6-9c1c-da2adb1b101c.photo?until=1798056244795&sig=01e07d903787df9b7bd1307f8b273f5d46296f695fab12255f9f6ef6f7036994
$ code -L $C/products/$ID/photo/link -H x-user:ada
200
```

### Callers

| Scenario                        | Code                                                             | Test in `tests/`                                                   |
| ------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| staff user                      | `apps/console/app.ts`                                            | `callers`: staff sign in, and hold what they hold                  |
| partner key                     | `apps/partners/app.ts`                                           | `callers`: a partner comes with a key                              |
| no sign-in                      | `apps/notes/app.ts`                                              | `notes`: creates, lists, edits, removes and redraws a refused form |
| job as the system, shop by shop | `Products.expireDrafts`                                          | `callers`: a job is the system, for every shop                     |
| one shop never sees another     | `ShopModule.db`                                                  | `callers`: one shop never sees or changes another's                |
| your own records only           | `Orders.__visible`                                               | `callers`: a partner sees its own orders, staff see all            |
| a module that narrows another   | `PartnerCatalog.reword`                                          | `callers`: a narrow module lets a partner reword and nothing else  |
| language and time zone          | `Orders.receipt`                                                 | `callers`: language and time zone come with the caller             |
| hide what the caller may not do | `ui.view` in `apps/console/app.ts`                               | `callers`: a page leaves out what the caller may not do            |
| rate limit; business quota      | `middleware` in `apps/partners/routes.ts`; `Orders.__checkQuota` | `callers`: a rate limit in the app and a quota in the module       |

```text
staff: a stranger, then Ben, who may only look
$ code -X DELETE $C/products/$ID
401
$ code -X DELETE $C/products/$ID -H x-user:ben
403

a partner key
$ code $P/offers -H x-partner-key:demo-acme
200
$ code $P/offers -H x-partner-key:guessed
401

an app with no sign-in
$ code http://localhost:47532/notes
200

a job is the system
$ deno run -A packages/rapid/examples/shared-modules/apps/jobs/main.ts once run catalog.expireDrafts
[once] 19:59:05 catalog.expireDrafts
{"expired":["CHAIR-12","LAMP-12"]}
[once: on-call pager] north: catalog.ProductExpired CHAIR-12, by system
[once: on-call pager] south: catalog.ProductExpired LAMP-12, by system
$ curl -s $C/audit -H x-user:ada | jq -c '.[0]'
{"event":"catalog.ProductExpired","subject":"CHAIR-12","actor":"system","app":"jobs"}

Sue is from the other shop
$ code $C/products/$ID -H x-user:sue
404
$ curl -s "$C/products?limit=1" -H x-user:sue | jq -c '.[] | .sku'
"LAMP-01"

a partner's own orders only
$ ORDER=$(post $P/orders -H x-partner-key:demo-acme -d '{"lines":[{"sku":"chair-04","quantity":1}]}' | jq -r .id)
$ code $P/orders/$ORDER -H x-partner-key:demo-acme
200
$ code $P/orders/$ORDER -H x-partner-key:demo-globex
404

a narrow module: a new name puts the product back to draft, and a price is refused
$ post -X PATCH $P/products/$ID -H x-partner-key:demo-acme -d '{"name":"Oak chair"}' | jq -c '[.name, .price, .status]'
["Oak chair",11,"draft"]
$ post -X PATCH $P/products/$ID -H x-partner-key:demo-acme -d '{"name":"Oak chair","price":1}' | jq -c .details.fields
{"price":"Not taken"}

language and time zone
$ curl -s $C/orders/$ORDER/receipt -H x-user:ada; echo
€17.50 · 23 December 2026 at 19:59
$ LAMP=$(post $C/orders -H x-user:sue -d '{"lines":[{"sku":"lamp-04","quantity":1}]}' | jq -r .id)
$ curl -s $C/orders/$LAMP/receipt -H x-user:sue; echo
17,50 € · 24 décembre 2026 à 01:29

buttons Ada sees and Ben does not
$ curl -s http://localhost:47530/products/ -H x-user:ada | grep -c '<button>Remove'
5
$ curl -s http://localhost:47530/products/ -H x-user:ben | grep -c '<button>Remove'
0

a rate limit of ten a minute in the app
$ for i in $(seq 12); do code $P/products/$ID -H x-partner-key:demo-globex; done | uniq -c
  10 200
   2 429

a quota of five orders a day in the module; one was used above
$ for i in $(seq 5); do post -i $P/orders -H x-partner-key:demo-acme -d '{"lines":[{"sku":"chair-05","quantity":1}]}' | grep '^HTTP\|^retry'; done
HTTP/1.1 201 Created
HTTP/1.1 201 Created
HTTP/1.1 201 Created
HTTP/1.1 201 Created
HTTP/1.1 429 Too Many Requests
retry-after: 14455
```

The sign-in is a demo: the console believes whatever name it is told, and the
partner keys are in the source.

### Pages

| Scenario                              | Code                                                 | Test in `tests/`                                                |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| page from one operation               | `GET /products` in `apps/console/routes.ts`          | `pages`: a page from one operation, which is JSON under /api    |
| form that redraws                     | `ProductForm` in `apps/console/views.ts`             | `pages`: a refused form comes back with what was typed          |
| redirect and notice after a post      | `redirect`, `notice` in `apps/console/routes.ts`     | `pages`: a post redirects, and the next page says what happened |
| page composed from several operations | `PAGE('/')` in `apps/console/routes.ts`; `Dashboard` | `pages`: a page composed from several operations                |
| cache header                          | `GET /products/:id:/photo`                           | `pages`: a cache header                                         |
| header made from the result           | `GET /products/:id:`                                 | `pages`: a header made from the result                          |
| API version                           | `GET /offers` twice in `apps/partners/routes.ts`     | `pages`: two versions of one path                               |

```text
a page from one operation
$ curl -s "http://localhost:47530/products?page=3" -H x-user:ben | grep '<li>\|<p>'
<ul><li>CHAIR-11 Chair number 11, 35, active</li><li>CHAIR-12 Chair number 12, 37.5, expired</li><li>STOOL-1 Stool, 12.5, draft</li><li>STOOL-2 Low stool, 9, draft</li></ul>
<p>Page 3, 14 products</p>

a page of three operations: two drawn at once, one in a request of its own
$ curl -s http://localhost:47530/ -H x-user:ada | grep -o '^<h2>.*' | cut -c 1-160
<h2>Orders</h2><div data-part="orders" data-status="200"><ul><li>partner:acme: 20, open</li><li>partner:acme: 20, open</li><li>partner:acme: 20, open</li><li>pa
<h2>Stock</h2><div data-part="stock" data-status="200"><ul><li>CHAIR-01: 10</li><li>CHAIR-02: 10</li><li>CHAIR-03: 10</li><li>CHAIR-04: 9</li><li>CHAIR-05: 6</l
<h2>Changes</h2><div data-part="changes" data-status="202" data-action="/?parts=changes" data-load data-compose aria-busy="true"></div><script src="/__rapid/ui.
$ curl -s "http://localhost:47530/?parts=changes" -H x-user:ada | cut -c 1-160
<div data-part="changes" data-status="200"><ul><li>catalog.StockMoved CHAIR-05, by partner:acme</li><li>sales.OrderPlaced ac96cbf8-bdb0-4e23-a45c-6bc5c1c6d25f, 
$ code http://localhost:47530/dashboard/orders -H x-user:ada
404
$ curl -s http://localhost:47530/ -H x-user:ben | grep -c '<h2>Changes'
0

signing in as a browser does
$ JAR=$(mktemp) W=http://localhost:47530
$ web() { curl -s -b $JAR -c $JAR "$@"; }
$ token() { web $W/$1 | grep -o '_csrf" value="[^"]*' | head -1 | cut -d '"' -f 3; }
$ web $W/sign-in -d user=ada -d _csrf=$(token sign-in) -o /dev/null -w '%{http_code} %{redirect_url}\n'
302 http://localhost:47530/products

a refused form comes back filled in
$ web $W/products -d 'sku=chair-01&name=Mine&price=5' -d _csrf=$(token products/new) | grep 'alert\|<label>'
<p role="alert">CHAIR-01 is taken</p>
          <label>SKU <input name="sku" value="chair-01"></label> <em>Already in use</em>
          <label>Name <input name="name" value="Mine"></label> 
          <label>Price <input name="price" value="5"></label> 

a good one redirects, and the next page says so
$ web $W/products -d 'sku=stool-4&name=Mine&price=5' -d _csrf=$(token products/new) -o /dev/null -w '%{http_code} %{redirect_url}\n'
302 http://localhost:47530/products
$ web $W/products | grep status
<p role="status">STOOL-4 created</p>

a cache header, and one made from the result
$ head_of $C/products/$ID/photo -H x-user:ada | grep ^cache
cache-control: private, max-age=60
$ head_of $C/products/$ID -H x-user:ada | grep ^x-product
x-product-version: 5

version 2 of a path
$ curl -s $P/offers -H x-partner-key:demo-acme -H x-api-version:v2 | jq -c '.[0]'
{"sku":"CHAIR-02","name":"Chair number 2","price":{"amount":12.5,"currency":"EUR"}}
```

### Live and long

| Scenario                           | Code                                                                 | Test in `tests/`                                                       |
| ---------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| events between modules, with audit | `shared/platform/Audit.ts`                                           | `live`: events reach other modules, and the audit names person and app |
| live update in a browser           | `forwardEvents` in `apps/console/app.ts`; `StockPage`                | `live`: a live update reaches the browsers of its own shop             |
| long task with a ticket            | `shared/platform/Reports.ts`                                         | `live`: a long task gives a ticket, and a job does the work            |
| incoming webhook                   | `shared/sales/Payments.ts`; `rawBody()` in `apps/partners/routes.ts` | `live`: a webhook is believed only with its signature                  |
| two jobs runners, one lock         | `apps/jobs/main.ts`; `databaseLock` in `shared/database.ts`          | `live`: two jobs runners share one lock                                |

```text
events, heard by the audit in whichever app they happen
$ curl -s "$C/audit?limit=3" -H x-user:ada | jq -c '.[]'
{"event":"catalog.ProductCreated","subject":"STOOL-4","actor":"ada","app":"console"}
{"event":"catalog.StockMoved","subject":"CHAIR-05","actor":"partner:acme","app":"partners"}
{"event":"sales.OrderPlaced","subject":"ac96cbf8-bdb0-4e23-a45c-6bc5c1c6d25f","actor":"partner:acme","app":"partners"}

a long task
$ TICKET=$(curl -s -X POST $C/reports -H x-user:ada | jq -r .ticket)
$ curl -s $C/reports/$TICKET -H x-user:ada | jq -r .status
waiting
$ sleep 60; curl -s $C/reports/$TICKET -H x-user:ada | jq -r .status
ready
$ curl -s $C/reports/$TICKET/file -H x-user:ada | head -2
customer,total
partner:acme,17.5

a webhook: the signed body with a space added, then as it was signed
$ BODY="{\"tenant\":\"north\",\"order\":\"$ORDER\"}"
$ SIG=$(printf %s "$BODY" | openssl dgst -sha256 -hmac demo-payment-secret | sed 's/.* //')
$ code $P/hooks/payments -H x-signature:$SIG -d "$BODY "
401
$ code $P/hooks/payments -H x-signature:$SIG -d "$BODY"
204
$ curl -s $P/orders/$ORDER -H x-partner-key:demo-acme | jq -r .status
paid
$ curl -s "$C/audit?limit=1" -H x-user:ada | jq -c '.[]'
{"event":"sales.OrderPaid","subject":"55c104fe-4bc4-429f-9545-f50469afbaf4","actor":"system","app":"partners"}
```

The jobs. Both runners were on for these minutes, and one of them ran each time:

```text
[second] 20:00:00 platform.buildReports
[second] 20:01:00 platform.buildReports
[first] 20:02:00 platform.buildReports
```

The live update, as a client sees it, when someone else receives five `CHAIR-07`:

```text
$ deno eval "const s = new WebSocket('ws://localhost:47530/ws', { headers: { cookie: 'user=ada' } });
s.onopen = () => s.send(JSON.stringify({ id: '1', type: 'sub', channel: 'stock:north' }));
s.onmessage = ({ data }) => console.log(data);
setTimeout(() => Deno.exit(), 3000);" &
$ sleep 1; post -o /dev/null $C/stock -H x-user:ada -d '{"sku":"chair-07","quantity":5}'
{"id":"1","type":"subscribed","channel":"stock:north"}
{"type":"msg","channel":"stock:north","data":{"event":"catalog.StockMoved","payload":{"subject":"CHAIR-07"}}}
```

In a browser, sign in at `http://localhost:47530/sign-in`, open `/stock`, and
send the same `post`: the number changes without a reload. The console hears
only what happens in its own process. An order through the partner API changes
the stock too, and this page does not move until it is loaded again.

### Deliveries

| Scenario                          | Code                                        | Test in `tests/`                                  |
| --------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| web API and web page from one row | `GET /products` in `apps/console/routes.ts` | `deliveries`: one row is a web API and a web page |
| command line                      | `apps/cli/main.ts`                          | `deliveries`: the command line                    |
| agent tools                       | `apps/agents/app.ts`                        | `deliveries`: agent tools made from the spec      |
| tests that call a module directly | `tests/deliveries.test.ts`                  | `deliveries`: a test that calls a module directly |

```text
the command line
$ shop north catalog.stock.receive --sku chair-06 --quantity 3
{
  "sku": "CHAIR-06",
  "onHand": 13
}
$ shop north catalog.products.edit --prise 3
There is no flag --prise. Did you mean --price?

agent tools: what this agent may use, without the webhook, and one that is refused
$ post $A -H x-agent-key:demo-agent -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq -c '[.result.tools[].name]'
["catalog_pricing_quote","catalog_products_list","catalog_products_view","catalog_products_csv","catalog_products_everything","catalog_products_create","catalog_products_import","catalog_products_photo","catalog_products_photoLink","catalog_stock_list"]
$ post $A -H x-agent-key:demo-agent -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"catalog_products_create","arguments":{"product":{"sku":"stool-9","name":"Stool","price":9000}}}}' | jq -c .result
{"content":[{"type":"text","text":"PRICE_ABOVE_LIMIT: Cannot be above 5000\nprice: Cannot be above 5000"}],"isError":true}
```

### Running

| Scenario                    | Code                                              | Test in `tests/`                                                     |
| --------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| ports filled by each app    | `shared/ports.ts`; `shopHost` in `shared/host.ts` | `running`: each app stocks the ports its modules use                 |
| start and stop order        | `shared/host.ts`; `onStop` in each `app.ts`       | `running`: stopping sends what is waiting before the database closes |
| migrations owned by the app | `setup.ts`; `migrations/`                         | `running`: the migrations on disk are the models                     |
| route listing               | `rapid routes`; `apps/serve.ts`                   | `running`: an app lists its routes                                   |
| API documents               | `openapi()` and `docs()` in `apps/console/app.ts` | `running`: the API document comes from the access points             |

```text
the API document, named and grouped after the modules
$ curl -s $C/openapi.json | jq -c '.paths["/products/{id}/photo"].post | [.operationId, .tags[0], (.requestBody.content | keys[0])]'
["catalog.products.setPhoto","catalog.Products","multipart/form-data"]
$ curl -s $C/openapi.json | jq -c '.paths["/products"].post | [.summary, .requestBody.content["application/json"].schema.required]'
["Add a draft product",["sku","name","price"]]

migrations
$ deno run -A packages/rapid/examples/shared-modules/setup.ts snapshot
The models did not change

the routes of an app
$ deno run -A packages/rapid/examples/shared-modules/apps/partners/main.ts routes
VERB    PATH             VERSION  SURFACE  ACCESS  MODULE            COMMAND                        PERMISSION       EFFECT
GET     /offers          -        both     -       partners.Catalog  partners.catalog.offers        products.view    read
GET     /offers          v2       both     -       partners.Catalog  partners.catalog.pricedOffers  products.view    read
GET     /products/:id:   -        both     -       catalog.Products  catalog.products.view          products.view    read
PATCH   /products/:id:   -        both     -       partners.Catalog  partners.catalog.reword        partner.reword   change
DELETE  /products/:id:   -        both     -       catalog.Products  catalog.products.remove        products.remove  remove
POST    /orders          -        both     -       sales.Orders      sales.orders.place             orders.place     change
GET     /orders          -        both     -       sales.Orders      sales.orders.list              orders.view      read
GET     /orders/:id:     -        both     -       sales.Orders      sales.orders.view              orders.view      read
POST    /hooks/payments  -        both     public  sales.Payments    sales.payments.receive         -                change
```

The API pages are at `http://localhost:47530/docs`. Which sender an app gave
its modules shows in what `start.ts` prints:

```text
[staff chat] north: catalog.ProductCreated STOOL-2, by ada
[partner desk] north: sales.OrderPlaced 55c104fe-4bc4-429f-9545-f50469afbaf4, by partner:acme
```

## With a module and without

`apps/notes/app.ts` and `apps/notes-fn/app.ts` are one app: the same requests
get the same answers, and `tests/notes.test.ts` holds them to it. Lines that are
neither blank nor comments, without the views and the table they share:

|                   | Module | Table | Setup | Together |
| ----------------- | ------ | ----- | ----- | -------- |
| `notes/app.ts`    | 86     | 15    | 25    | 126      |
| `notes-fn/app.ts` | -      | 56    | 23    | 79       |

For the 47 lines more, the first can also be reached from a command line, an
agent or another module. An app that will only ever be these pages does not
need them.
