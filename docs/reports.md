# Count what the shoppers do

Primrow counts the searches, the clicks, the cart and the orders. A theme of Shopify [tells the searches and the clicks itself](theme.md#what-the-theme-tells-primrow). For the cart and the orders, a merchant [starts the count](theme.md#count-the-cart-and-the-orders-of-your-theme) one time. Your own storefront sends all its events.

## Tell Primrow what the shoppers do

Primrow can count the searches, the clicks, the products in the cart and the orders, for [a report](#see-what-the-shoppers-search). The blocks for a Shopify theme [tell the searches and the clicks](theme.md#what-the-theme-tells-primrow), and a pixel [tells the cart and the orders](theme.md#count-the-cart-and-the-orders-of-your-theme). Your own storefront sends its events itself:

```sh
curl "http://localhost:3000/v1/events?key=pk_..." -d '{
  "consent": true,
  "session": "0b7a5c0e-5d0b-4a57-9b1c-6f1f0f5b9a11",
  "country": "GB",
  "events": [
    { "id": "5f0b3c1e-8a52-4c3e-9d63-0c1b7a9e4d21", "type": "search", "text": "linen shirt", "locale": "en", "total": 12 }
  ]
}'
```

- **Consent:** send events only when the shopper permits the analytics. Without `"consent": true`, the server refuses the request and keeps nothing.
- **`session`** is a random UUID that ends with the visit. Make a new one after 30 minutes without an action. Do not use an ID that tells who the shopper is.
- **`id`** is a new random UUID for each event. Send the same `id` again after a failure, and the event counts only one time.
- **Types:** `search` has `text`, `locale`, `total` and `partial` of the answer. For a suggestion that the shopper opened, send it without `total`. `click` has `product`, its `position`, and in `search` the `id` of the search event. `cart` has `product` and `quantity`. `order` has `currency` and `products`, each with `product`, `quantity` and `amount` for all its pieces. `currency` is a code of ISO 4217, such as `GBP`. Primrow keeps an order in a currency that it does not know, but it gives this revenue the currency `XXX`.
- **Personal data:** Primrow does not keep the address, the browser or the number of the order. It does not keep a search text with "@". It also does not keep a text that finds nothing and has 7 digits or more with only spaces and signs between them. Such texts can be an address or a telephone number. Primrow counts the search without its text, also when the number is a barcode. With letters between the digits, such as `205/55 r16 91v`, the text stays.
- **Deletion:** the server deletes each event after 90 days, and all events together with the store. When all stores together have too many events, it [deletes the oldest ones earlier](self-hosting.md#limit-the-events). The reports stay the same.
- **Limits:** a request has 20 events at most, and an order 100 products. Each product of an order counts as one event. One shopper can send 5 events each second, and 300 at once. Requests with events have a separate limit of the same size as the one of the searches, 100 each second and 200 at once. This needs [the setting for your proxy](self-hosting.md#tell-the-server-about-your-proxy). Without it, and with a secret key, all shoppers of the key together can send 100 events each second, and 2000 at once. After status 429, a page can ignore the events.
- **Limit for one day:** the server keeps 200,000 events for each store and day in UTC, so that false events cannot fill its disk. It then refuses all others with status 429 until the next day. One address gets 5% of this number at once, and the same part again during the next 24 hours. The operator of the server [can change the number](self-hosting.md#limit-the-events).

## See what the shoppers search

In the app, [**Reports**](app.md#reports) shows the numbers of all searches, of each day and of the 100 most frequent texts. A program can read them with a secret key:

```sh
curl "http://localhost:3000/v1/reports/searches?from=2027-01-01&to=2027-01-31&only=withoutResults" -H "Authorization: Bearer sk_..."
```

- **One search** is one text in one visit. When the shopper searches the same text again, it does not count again on the same day in UTC and in the same market. `clicked`, `carted` and `ordered` are the numbers of searches that led to a click, to the cart and to an order, and not the numbers of clicks and orders. The rates divide them by `searches`.
- **An order** goes to the last click on the same product before it, in the same visit. `revenue` has only these products, and not the full order. It counts for the day of the search, also when the order comes after midnight.
- **A suggestion** that a shopper opens is in `suggestions` and in `revenue`, but not in `searches`, because a suggestion without a click is not known.
- **`only=withoutResults`** gives only the texts that found no product. `partial` counts the searches whose products have only some of the words.
- **Parameters:** `from` and `to` are days in UTC, 800 at most. Without them, the report has the last 30 days. `market` is the ID of a market, and `limit` the number of texts, 1000 at most.
- **Time:** the server counts the new events each 10 minutes. It keeps the totals for 25 months, without the visits.
- **Rare texts:** a text with fewer than 5 uses can tell about one person, such as a name. After 90 days, the server removes such a text from the totals and adds its numbers to the searches without a text. A use is a search or an opened suggestion, in all markets and on all days that the totals have.
- **Many currencies:** a text has its revenue in 10 currencies at most, for each day and market. When the first count of a day finds more, those with the most orders stay. The revenue in the others goes to the searches without a text, so the totals of the store, of each day and of each market stay correct.
- **Large shops:** for each store, the server keeps 2 million lines with a text for the last 3 to 4 months together, and 100,000 for each older month. A line has the numbers, or the revenue in one currency, of one text on one day in one market. The texts with the most uses stay. But a text with more than half of these lines goes first, because only a false program makes so many. When a store is above its maximum, a text that is new and has few uses can lose its older days again and again, until it has more uses than the others. The numbers of the removed texts go to the searches without a text, so the totals of the store, of each day and of each market stay correct. The server does this at the start and then each day, and does not change the last 2 days. A very large number of lines can need more than one run. The 2 million are ten times [the maximum number of events](self-hosting.md#limit-the-events) for a day, and change with it.
- **Old texts in a report:** a text can stay in one month and go in the next one. A report of both months then shows a number for this text that is too small. To compare the texts of old months, read each month alone. The reports in the app are not longer than 90 days, so they have this problem only for a store with more than 2 million lines, and only for its little used texts.
- **Days that are not complete:** `incomplete` is `true` for a day on which the store reached its maximum number of events. The true numbers of this day are higher.
- **False numbers:** all people can see the public key of your storefront, so a person can send false events. The limits for one day and one address make this difficult, but not impossible. A sign is a text or a day with many searches and no clicks, while Shopify shows no more visitors. Then do not use the numbers of this text or day. A new public key does not help, because the page of the shop shows it too. Primrow never uses the events for the order of the products, so false ones cannot change your search.
- **Missing shoppers:** the numbers have only the shoppers who permit the analytics. Compare the days with each other, and not with the orders of Shopify.

## See how much your store uses Primrow

**Use of your store** at the end of **Reports** shows, for each of the last 12 months, how many pages Primrow gave to your shoppers. It also shows the number of your products, with the ones that shoppers cannot see, such as drafts. A program can read the same numbers with a secret key:

```sh
curl "http://localhost:3000/v1/usage" -H "Authorization: Bearer sk_..."
```

- **What counts:** each correct answer of `/v1/search` is in `searches`, of `/v1/collections/{id}/products` in `collections`, and of `/v1/autocomplete` in `suggestions`. The next page of a list, a page with a filter and a page without products count too.
- **What does not count:** a preview, the draft of the rules, a request that the server refuses, and a request that the client cancels before the answer. A theme cancels its request for suggestions when the shopper continues to write.
- **All shoppers** are in these numbers, also the ones who do not permit the analytics. So the numbers are usually higher than the searches of the report. Primrow keeps only the numbers, and nothing about a shopper.
- **Programs:** all people can see the public key of your storefront, so a search by a program with this key counts too.
- **Time:** a month is a month in UTC. The count starts when your server gets the first version with it, so the first month can have too few searches. The server saves the numbers every 10 seconds. When it stops, or loses the connection to its database, some searches of these seconds can be missing. It never counts a search two times.
- **Your plan:** you can [pay for a plan in Shopify](app.md#reports), or the operator of the server can [give your store a plan](self-hosting.md#give-a-store-a-plan). Each plan has a maximum number of products and of searches for each month. The answer then has `plan`. Only `searches` count for it, not `collections` and `suggestions`. The app tells you when your store has 80% of a maximum. These numbers stop nothing, so your search also operates above the plan. Without a plan, there is no maximum. `GET /v1/billing` tells the state of a plan that you pay in Shopify, its times, and the address of the page with all plans. When such a store has no plan, its `state` is `none`, and [its search stops](app.md#your-plan): `stopsAt` is the time of the stop, and `isStopped` tells if it is stopped now. For all other stores, `state` is `off`.
