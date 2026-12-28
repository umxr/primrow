<img src="assets/icon.svg" width="64" height="64" alt="">

# Primrow

Open source search and merchandising for e-commerce. Shopify comes first, and other platforms come later.

**[Try the demo](https://demo.primrow.com):** search in an invented shop, then change the results as the merchant. You need no account.

**Status:** early development. The catalog follows each change on Shopify. Your own storefront or a Shopify theme can search it, a merchant can change the results with rules, and a report shows what the shoppers search. There are no releases yet, and `main` can change each day.

## Start the full system

You need Docker.

```sh
docker compose up --build
```

Open http://localhost:3000. The page shows the status of the database and the search engine.

To run Primrow on a server with your own domain, with a backup and updates, see [the guide](docs/self-hosting.md).

Before you store real data, set `POSTGRES_PASSWORD` in a `.env` file. See `.env.example`.

The server makes a search index for each store from the data in PostgreSQL, and makes it again when OpenSearch loses it. After you restore PostgreSQL from a backup, delete all search indexes. If you do not, the indexes keep products that are newer than the backup. A store has no search results until its new index is complete.

```sh
docker compose exec opensearch curl -X DELETE 'http://127.0.0.1:9200/primrow-*'
```

### Tell the server about your proxy

All shoppers of a storefront use the same public key. Only their addresses tell the server who sends many searches. A proxy, such as a load balancer or a CDN, hides these addresses, so set `TRUSTED_PROXIES` to the number of proxies in front of the server:

- `0`: shoppers connect directly to the server.
- `1` or more: each proxy must add the address of its client at the end of the header `X-Forwarded-For`. Make sure that all requests come through the proxies. A person who goes around them can write a false address.
- Not set: all shoppers of a store are one client. One of them can then use the limits of the others of the same store. The shoppers of other stores have their own limits.

A number that is too low makes all shoppers one client with a small limit. The server keeps an address only in memory, while it counts the searches of the last 2 seconds and the [events](#tell-primrow-what-the-shoppers-do) of the last minute. The next request of the same type removes the older addresses. The server does not write them to its log.

## Connect a Shopify store

The server starts without Shopify. To use Shopify, set these two settings together, for example in the `.env` file:

| Setting          | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `SHOPIFY_APPS`   | `clientId:secret` for each app, with a comma between two apps                                   |
| `ENCRYPTION_KEY` | The key that encrypts the access tokens. Make it with `openssl rand -base64 32`. Keep it secret |

Keep a copy of `ENCRYPTION_KEY`. With a new key, the server cannot read the stored tokens. Then each merchant must open the app again, and make new webhooks. The key also encrypts the secrets of the webhooks.

To change the secret of an app, set `clientId:newSecret,clientId:oldSecret`. The server then uses the new secret for each new token. A store gets a new token when its merchant opens the app, so do not revoke the old secret in the Dev Dashboard before that. If you revoke it too early, the merchant must open the app again. One hour after you revoke the old secret, remove it from the setting.

When a merchant installs the app, the server imports the full catalog: products, prices, translations, public metafields and the collections of the Online Store. The page of the app shows the progress. An import continues after a restart of the server. For this, `DATABASE_URL` must connect to PostgreSQL directly or through a pooler in session mode, because an import and the indexer hold a lock on their connection.

After the import, the catalog follows each change on Shopify:

- **Webhooks:** Shopify tells the server which product or collection changed. The server reads that item again and saves it. The change is usually in the search index some seconds later.
- **Comparison:** each 5 minutes, the server asks Shopify which items changed, and reads the items whose webhook got lost. It also compares the languages, markets, price lists and metafield definitions of the store. Shopify sends no webhook for these, so a difference starts a new import. The end of an import also looks for such a difference.
- **Large collections:** on Shopify, a change of one product also changes the time of each collection that contains it. The comparison always reads the collections of up to 250 products. The larger ones share 10 % of the queries of the store, so each one adds time for the others. A product that joins a collection with more than 25,000 products is in it after 20 to 45 minutes. With 10 such collections, this can take 4 hours. A change that the merchant makes to the collection itself comes with a webhook, and does not wait.
- **Fixed market prices:** Shopify also sends no webhook when a merchant changes a fixed price in a price list. Each comparison reads up to 12,500 of these prices, and the next one continues. In a store with 100,000 fixed prices, a change is thus in the catalog after about 45 minutes, and a change of more than 1,000 products after 80 minutes at most. A price that changes and goes back between two reads can stay wrong until the import of the next day.
- **Import of each day:** a full import also finds the items that a merchant deleted while the server got no webhooks. It also removes a product or a collection that changed to data that Primrow cannot save. When this happens to more than 1 % of the products or of the collections, and to more than one, the cause is probably a fault of Primrow. The import then fails and removes nothing, and the log has the IDs of the bad items that it found before it stopped. After a failed import, the next one starts one hour later. While the cause stays, each import fails: webhooks and comparisons still update the catalog, but a deleted item whose webhook got lost stays in it. The server also starts an import when more than 1,000 changes wait, because that is faster than to read them one by one.

### Use your own app

Shopify opens the app from the internet, so your server needs an HTTPS address. You also need [Shopify CLI](https://shopify.dev/docs/api/shopify-cli).

1. Run `shopify app config link` in this folder and make a new app. This writes a file with the name `shopify.app.<name>.toml`.
2. In that file, set `application_url` to the address of your server, and set `embedded = true`.
3. Copy the sections `[access_scopes]` and `[webhooks]` from `shopify.app.toml` to that file. Without the webhooks, the server does not know when a merchant removes the app or deletes a product, and it finds other changes only after some minutes.
4. Run `shopify app deploy --config <name>`.
5. In the [Dev Dashboard](https://dev.shopify.com/dashboard), go to **Apps**, open your app, and go to **Settings** > **Access requests**. Next to **Bulk queries**, click **Enable bulk queries**. Without it, Shopify refuses the import. Shopify removes this access when the app makes no bulk query for 31 days.
6. Copy the client ID and the secret from the Dev Dashboard to `SHOPIFY_APPS`. Start the server again. If the store is not in your Shopify organization, also add the public IP address of your server to the IP allowlist of the app.
7. Install the app on your store from the Dev Dashboard, then open it. The page shows the domain of the connected store and the import of the catalog.

Did you make your app with an older version of Primrow? Do step 3 again, because the import needs the scope `read_publications`, the order of the collections needs the optional scope `write_products`, the count of the orders needs the optional scopes `write_pixels` and `read_customer_events`, and the catalog needs the webhooks for products and collections. Then do steps 4 and 5, and open the app on each store.

### Write the order of your rules to Shopify

The usual collection pages of a theme do not know the rules of Primrow. For each collection that you select, the server can write the order of the published rules to Shopify. In the app, select the collection, then open **Order in your Shopify theme**. A program can use the API:

- **Permission:** this needs the scope `write_products`. It is optional, and the app asks for it only when the merchant uses this function without it.
- **Start:** send `PUT /v1/collection-orders/{id}`. The server first saves the present sort order of the collection. Then it sets the collection to the manual order and moves the products. `GET /v1/collection-orders` shows the state.
- **Changes:** the server compares the order again after 15 seconds or more. It writes each difference: new rules, the start and the end of a rule, stock, tags and new products. If you move the products by hand in the Shopify admin, the server puts them back.
- **End:** send `DELETE /v1/collection-orders/{id}`. The collection then gets its old order again. Do this before you uninstall the app. After that, the server has no access to Shopify, and the last order stays.

A hidden product goes to the end of the collection, because Shopify cannot hide a product in only one collection. Shopify has one order for all markets.

### Show the products in your theme

The folder `extensions/storefront` has two blocks for a Shopify theme. One shows the products of Primrow on the pages for a search and a collection. The other one shows products below the search field. When Primrow does not answer, the shopper sees the products of Shopify, and the search field operates without suggestions.

1. Set `PUBLIC_URL` to the address of your server, such as `https://search.example.com`. The browsers of the shoppers must be able to use this address. Start the server again.
2. Deploy the app, as in [Use your own app](#use-your-own-app). This also deploys the blocks.
3. Open the app in the Shopify admin, then open **Primrow in your Shopify theme**. Click **Add the products to the search page**. The theme editor opens with the block **Products and filters**. Hide the product list of the theme there, and save. Do the same with the link for the collection pages.
4. Click **Turn on the search suggestions**, and save in the theme editor. The search field of the theme then shows products while the shopper writes. Turn off the search suggestions of the theme, if it has them.

The links open the theme that your shoppers see. Each click on a link for the products adds one more block. To try the blocks in a different theme, open its theme editor. The block is in **Add section** > **Apps**, and the suggestions are in **App embeds**.

The server connects the blocks approximately 5 minutes after the import of the catalog. It makes a public key with the name `Theme` and writes it into a metafield of the app, together with `PUBLIC_URL`. A store can have 50 keys, so delete one if the store has no space for this key. The app shows the state of the connection.

When you change `PUBLIC_URL` or delete the key, the server corrects the connection in approximately 5 minutes, or 5 minutes after the end of an active import. When the old address or the old key does not operate, the shoppers see the products of Shopify until then.

Is there a proxy in front of your server? Then set `TRUSTED_PROXIES`, as in [Tell the server about your proxy](#tell-the-server-about-your-proxy). If you do not, all shoppers share one limit.

The blocks have their texts in English, Danish, Dutch, French, German, Italian, Portuguese (Brazil and Portugal), Spanish and Swedish. A shop in a different language shows the English texts. To add a language, copy `extensions/storefront/locales/en.default.json` to a file with the code of the language, such as `pl.json` or `zh-TW.json`, and translate the texts. The test `tests/acceptance/theme-languages.test.ts` then examines the new file.

A developer can change the look with the variables in `primrow.css`. For a different product card, add `<template id="primrow-card">` to the theme, with the `data-field` names of `snippets/primrow-card.liquid`.

### What the theme tells Primrow

The blocks tell your server which texts a shopper searches, how many products each search finds, and which products the shopper opens from a search or a suggestion, with their positions. They also send the country, the language and a random ID of the visit. The blocks send nothing to a different company.

- **Consent:** the blocks ask Shopify if the shopper permits the analytics. Shopify knows the answer from your cookie banner and the rules of the region, which you set in **Settings** > **Customer privacy**. Without the consent, the blocks send no event and keep no visit in the browser. When the shopper agrees later, the blocks tell only the searches and the clicks of the page that is open then.
- **The visit in the browser:** with the consent, the blocks keep the entry `primrow:session` in the local storage. It has a random ID and the last 50 texts of the visit. The visit ends after 30 minutes without a search, a click or a new product in the cart, or when the shopper takes the consent back. The blocks then remove the entry on the next page that has a block.
- **The redirects in the browser:** when [a redirect](#redirects) goes from one search to a different search, the blocks keep the entry `primrow:redirects` in the session storage, also without the consent. It has the text and the time of the search, and stops redirects that go in a circle. The blocks do not send it. The browser removes it when the shopper closes the tab. Name the two entries in your cookie policy.
- **Lost events:** a shopper can leave the page before the consent script of Shopify is ready. The events of this page are then lost.
- **One count:** a text counts one time in a visit, also on its next pages and with a different order. A search that starts with a filter does not count, because its number of products is wrong for the text. A search that goes to a different page does not count. When it goes to a different search, the text of that search counts.
- **Not counted:** collection pages, the theme editor, and each search that shows the products of Shopify.

### Count the cart and the orders of your theme

The blocks have no part in the checkout. To count the cart and the orders, Primrow uses a [web pixel](https://shopify.dev/docs/apps/build/marketing-analytics/pixels), which is a small script that Shopify runs on each page of the shop. The folder `extensions/pixel` has it, and the deployment of the app also deploys it.

- **Start:** in the app, open **Reports** and click **Count the cart and the orders**. Shopify asks you for a permission. Its dialog names all data that such an app can read, for example the IP address. A program can use `PUT /v1/order-tracking` after you gave the permission. `GET` shows the state.
- **What the pixel sends:** the products with their number and the price that the shopper pays for all pieces, the currency, the country, and the random ID of the visit. It does not send the name, the address, the email address or the number of the order.
- **The price:** it comes from the subtotal of the checkout, which Shopify defines as the price before duties, shipping and taxes. A discount for the full order is divided between the products in proportion to their prices.
- **Consent:** Shopify runs the pixel only when the shopper permits the analytics.
- **The visit:** the pixel reads the entry `primrow:session` that the blocks keep, and sends nothing without it. A product in the cart makes the visit 30 minutes longer. An order that comes later is not counted. An order is also not counted when the checkout has a different domain from the shop, because the browser does not show the entry there.
- **What is not counted:** a product that the shopper adds after the payment, because Shopify tells the order only one time. From an order with more than 200 different products, some can be missing, because of the limit for each shopper.
- **End:** click **Stop the count**, or send `DELETE /v1/order-tracking`. The server removes the pixel and gives the permission back. The present numbers stay.

The server corrects the pixel in approximately 5 minutes when you change `PUBLIC_URL` or delete the key of the theme.

### Test on a development store

1. Do the steps in [Develop](#develop), but not `pnpm dev`.
2. Set `ENCRYPTION_KEY` in the `.env` file. Shopify CLI gives the client ID, the secret and the public address to the server, so `PUBLIC_URL` in the `.env` file has no effect here.
3. Run `shopify app dev`. If you cannot use the app in `shopify.app.toml`, make your own app first and add `--config <name>`. Enable bulk queries for the app, as in [Use your own app](#use-your-own-app).
4. Open the preview link and install the app. The page shows the domain of the connected store and the import of the catalog.

After a change to `apps/admin`, start `shopify app dev` again, because the server uses the built page.

## Give each person a role

Each person who opens the app in the Shopify admin gets a role:

| Role   | Permitted actions                                                       |
| ------ | ----------------------------------------------------------------------- |
| Viewer | Read the reports, the filters, the rules, the API keys and the people   |
| Editor | Also change the filters and the rules, and publish the rules            |
| Owner  | Also make and delete API keys, and change the role of each other person |

- The first person who opens the app is an owner, and so is the owner of the Shopify account. Each other person starts as an editor.
- An owner changes a role on the page of the app, or with `PUT /v1/people/{id}` and `{ "role": "viewer" }`. `GET /v1/people` lists the people.
- A store always keeps one owner who came from Shopify.
- Primrow asks Shopify for the name and the email address of a person one time, when the person opens the app for the first time. It deletes them together with the data of the store.
- A secret key has no role. It can do all that an owner can do, but it cannot read or change the people.

### Sign in without Shopify

A person can also sign in at the address of your server, with a link in an email. The page there shows the people and the API keys of each store that gave access. Set these three settings:

| Setting      | Value                                                                         |
| ------------ | ----------------------------------------------------------------------------- |
| `PUBLIC_URL` | The address of your server in a browser, such as `https://search.example.com` |
| `SMTP_URL`   | Your email server, such as `smtps://user:password@mail.example.com`           |
| `EMAIL_FROM` | The sender of the emails, such as `Primrow <primrow@example.com>`             |

- **An owner must permit it for each person** on the page of the app, or with `PUT /v1/people/{id}` with `{ "signIn": true }`. Shopify does not tell Primrow when a person leaves your company, so also send `"signIn": false` when this occurs. It operates immediately. The sessions of the person also end, but not while a different merchant on your server permits the same address.
- **An owner can invite an address** on the page of the app, or with `POST /v1/people` with `{ "email": "...", "role": "viewer" }`. Primrow does not send an invitation, so tell the person the address of your server. `DELETE /v1/people/{id}` removes an invited person.
- `POST /auth/link` sends the link. It operates one time, for 15 minutes. `POST /auth/session` uses it and sets a cookie for 14 days.
- With the cookie, also send the ID of the store in the header `Primrow-Store`. `GET /auth/session` lists the stores.
- One client can ask for 30 links at once, and then for one each 5 seconds. A sign-in with a link also uses this limit. A sign-in with Google has its own limit of the same size. Behind a proxy, this needs [the setting for your proxy](#tell-the-server-about-your-proxy). Without it, all people share the limit.

#### Sign in with Google

People can also use a Google account. This is optional, and it needs the three settings above.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), make an OAuth client of the type **Web application**.
2. Add the redirect URI `https://search.example.com/auth/google/callback`, with your `PUBLIC_URL` at the start.
3. On the page [Audience](https://console.cloud.google.com/auth/audience), select who can use the client. With the status **Testing**, Google accepts only the test users in your list, 100 at most. For all other people, select **Publish app**.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and start the server again.

- An owner must permit the address first, as for the link.
- Primrow asks Google only for the email address. It stores no token of Google.
- It accepts a Gmail address, and an address of a company that uses Google Workspace. For each other address, [Google cannot prove who owns it now](https://developers.google.com/identity/sign-in/web/backend-auth), so the person must use the link by email.

## Search with the API

Do you use JavaScript or TypeScript? [`@primrow/sdk`](packages/sdk/README.md) sends these requests for you, and an example search needs 9 lines. It is not on npm yet, so build it from this repository. The [example storefront with Hydrogen](examples/hydrogen/README.md) uses it for a search page, collection pages, filters and suggestions.

The page of the app has a section **API keys**. Each key has one of two types:

| Type   | Starts with | Use                                                                                                         |
| ------ | ----------- | ----------------------------------------------------------------------------------------------------------- |
| Public | `pk_`       | For the pages of a storefront. All people can read it there, so it can only search and send events          |
| Secret | `sk_`       | For your own server. It can search, and make and delete keys. Primrow shows it one time and never in a list |

A page on any domain can search with a public key:

```sh
curl "http://localhost:3000/v1/search?key=pk_...&country=GB&locale=en&q=linen%20shirt"
```

```json
{
  "products": [
    {
      "id": "gid://shopify/Product/1",
      "handle": "linen-shirt",
      "title": "Linen shirt",
      "vendor": "Example",
      "image": { "url": "https://cdn.shopify.com/...", "alt": "A white shirt" },
      "available": true,
      "price": { "min": "10.50", "max": "12.00", "currency": "GBP", "compareAt": "20.00" }
    }
  ],
  "total": 1,
  "page": 1
}
```

- `country` is the country of the shopper with two letters (ISO 3166-1), and `locale` is a language of the store. Both are necessary. The answer has the products and the prices of the market of this country.
- As on Shopify, the most specific market wins: "Germany" and not "Europe". A country without a market gets the market of the backup region, which the merchant selects in the Shopify admin.
- A new market gets its shoppers when all its products are in the index. Until then, they stay in the market that they had. If you replace a market by a new one, its shoppers see fewer products until the index has all products in the new market. They see none if the engine accepts no writes at that time.
- If you know the ID of the market, for example from `localization.market.id` in a Liquid theme, send `market` and not `country`.
- Format the amounts of a price for the shopper. They are numbers as text, and `9.5` can arrive for 9.50.
- `sort` is `relevance`, `price_asc` or `price_desc`. `page` and `limit` select the products, with 10,000 at most.
- A product must have each word of `q`. When no product has them, Primrow accepts typing errors: 1 in a word from 4 letters, 2 from 8 letters when the text has at most 3 words (small English words such as "for" do not count), and none in a word with a digit or with more than 30 letters. In a long text, this is only for the first words.
- The last word of `q` can be incomplete: "snow" also finds a snowboard. The products with the full word come first, but not in a sort by price. The autocomplete also completes the last word, so the page of a search has all products that the suggestions showed. When a text with a typing error is the start of a different word, the search finds only this word: "flor" gives a floral dress and no floor lamp.
- When no product has all words, the search gives the products with the most of them, but half or more. A word with a typing error counts too, but when the number is the same, the answer has only the products with the exact words. "backpack for school" then finds a backpack. The answer has `"partial": true`, so tell the shopper that these products do not match the full text. A filter never causes this. The autocomplete does not do it.
- A product gets a higher place when `q` names its product type. "snowboard" then gives the products of the type "Snowboards" before the snowboard boots. A product with a much better title can still be higher. This uses the full name of a type, so a type such as "Shoes > Boots" has no effect. The type can have 5 words, and `q` can have 8. The autocomplete does it when the shopper wrote the full word.
- In English, the last word of `q` names the type, alone or with the words before it, because a "phone case" is a case. In "bag for the gym", it is the word before the small words. In other languages, the full text of `q` must be the type.
- A number and its letters can have a space or not: "16kg" also finds "16 kg", and "16 kg" also finds "16kg". In a long text, this is only for the first ones, and it is not for synonyms.
- Accents and case do not count. In English, the plural does not count, and small words such as "for" are not necessary: "shirts for men" finds "Man shirt". A product with the small word comes first: "vitamin a" gives Vitamin A before Vitamin C.
- Filters select products in a search and in a collection. The next section explains them.
- `/v1/autocomplete` gives the best products while a shopper writes. It needs `q`, `locale`, and `country` or `market`. `limit` is 20 at most, and 5 without it. The answer has only `products`.
- `/v1/collections/{id}/products` lists a collection. It has the same parameters, but no `q`, and `sort` is `collection` (the order of the merchant), `price_asc` or `price_desc`. Encode the ID, for example `gid%3A%2F%2Fshopify%2FCollection%2F1`.
- Send a secret key only in the header `Authorization: Bearer sk_...`. The server refuses it in an address, because addresses go to logs.
- Each shopper address can do 100 requests each second with a public key, and 200 at once after a quiet time. This needs [the setting for your proxy](#tell-the-server-about-your-proxy). Without it, and with a secret key, the limit is for the key. Each server process has its own limit.
- The search engine is shared. One shopper can do 2 to 4 searches at the same time, and one store 6 or more. The numbers follow the processors of the engine. A secret key has only the limit of the store. A request with `count` needs more than one search. More searches wait for 1 second at most. Then the status is 429, or 503 when other clients are the reason.
- After an update of Primrow, searches can give 503 until the new index of the store is ready.
- After the status 429 or 503, wait for the seconds in the header `Retry-After`.
- The servers refuse a deleted key after less than 10 seconds. While PostgreSQL is down, it can still search, for 1 hour at most.

### Tell Primrow what the shoppers do

Primrow can count the searches, the clicks, the products in the cart and the orders, for [a report](#see-what-the-shoppers-search). The blocks for a Shopify theme [tell the searches and the clicks](#what-the-theme-tells-primrow), and a pixel [tells the cart and the orders](#count-the-cart-and-the-orders-of-your-theme). Your own storefront sends its events itself:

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
- **Types:** `search` has `text`, `locale`, `total` and `partial` of the answer. For a suggestion that the shopper opened, send it without `total`. `click` has `product`, its `position`, and in `search` the `id` of the search event. `cart` has `product` and `quantity`. `order` has `currency` and `products`, each with `product`, `quantity` and `amount` for all its pieces.
- **Personal data:** Primrow does not keep the address, the browser or the number of the order. It does not keep a search text with "@". It also does not keep a text that finds nothing and has 7 digits or more with only spaces and signs between them. Such texts can be an address or a telephone number. Primrow counts the search without its text, also when the number is a barcode. With letters between the digits, such as `205/55 r16 91v`, the text stays.
- **Deletion:** the server deletes each event after 90 days, and all events together with the store.
- **Limits:** a request has 20 events at most, and an order 100 products. Each product of an order counts as one event. One shopper can send 5 events each second, and 300 at once. Requests with events have a separate limit of the same size as the one of the searches, 100 each second and 200 at once. This needs [the setting for your proxy](#tell-the-server-about-your-proxy). Without it, and with a secret key, all shoppers of the key together can send 100 events each second, and 2000 at once. After status 429, a page can ignore the events.

### See what the shoppers search

In the app, **Reports** shows the numbers of all searches, of each day and of the 100 most frequent texts. A program can read them with a secret key:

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
- **Missing shoppers:** the numbers have only the shoppers who permit the analytics. Compare the days with each other, and not with the orders of Shopify.

### Filters

| Parameter                                            | A product must have                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| `filter.vendor`, `filter.type`, `filter.tag`         | This vendor, product type or tag                                    |
| `filter.option.<name>`                               | This value of an option: `filter.option.Color=Red`                  |
| `filter.price.min`, `filter.price.max`               | A price in this range, in the market of the shopper                 |
| `filter.available=true`                              | A variant that a shopper can buy                                    |
| `filter.metafield.<key>`                             | This value in a metafield: `filter.metafield.custom.material=Linen` |
| `filter.number.<key>.min`, `filter.number.<key>.max` | A number in this range in a metafield                               |

- Repeat a filter to accept more than one value: `filter.option.Color=Red&filter.option.Color=Blue`. A product must match all different filters.
- One variant must match all filters for options, price and availability. With `Color=Red` and `Size=M`, a product with a red S and a blue M is not in the answer.
- A value is the exact text in the default language of the store, also when `locale` is a different language. Thus one address operates in each language. When the merchant changes the default language of the store, the next import changes these values. Then change the filters in your links, in the rules, and in the list and the groups that you saved with `PUT /v1/filters`.
- A request can have 10 filters and 50 values. A filter that does not exist gives the status 400.
- `sort` by price uses the lowest price of the product, not the price of the variant that the filters found.

### Values and counts for the filters

`count` asks for the values of a filter, with the number of products. Repeat it for each filter, 10 at most: `count=option.Color&count=price`. The names are `vendor`, `type`, `tag`, `available`, `price`, `option.<name>`, `metafield.<key>` and `number.<key>`. The answer then also has `filters`, in the same order:

```json
{
  "filters": [
    {
      "filter": "filter.option.Color",
      "label": "Couleur",
      "values": [
        { "value": "Red", "label": "Rouge", "count": 12 },
        { "value": "Blue", "label": "Bleu", "count": 7 }
      ]
    },
    { "filter": "filter.price", "min": 5, "max": 80 }
  ]
}
```

- Show `label` to the shopper, and send `value` with the parameter in `filter`. The label is in the language of `locale`.
- `count` is the number of products that the shopper gets with this value and with all other filters. The selected values of the same filter do not change it. Thus the shopper sees that Blue has 7 products, also after a click on Red.
- The value with the most products is first. A filter gives 100 values at most, and also each selected value.
- `price` and `number.<key>` give the lowest and the highest number. They are absent when no product has one.
- Ask only for the filters that you show, because each count makes the search slower.

### Select the filters of the storefront, and group their values

With a secret key, save the filters that your storefront shows, in their order. A filter can have groups. This group makes one value "Blue" of three colors:

```sh
curl -X PUT http://localhost:3000/v1/filters \
  -H "Authorization: Bearer sk_..." -H "Content-Type: application/json" \
  -d '{ "filters": [
    { "name": "option.Color", "groups": [
      { "value": "Blue", "labels": { "fr": "Bleu" }, "values": ["Navy", "Sky"] }
    ] },
    { "name": "price" }
  ] }'
```

- `count=store` then gives these filters in this order. You can change the filters without a change of the storefront.
- The groups operate in each search and collection. `filter.option.Color=Blue` finds products with Navy, Sky or Blue. The counts have Blue and not its values, and a product with Navy and Sky counts one time.
- A group always contains the products whose value is its name.
- A price, a number and `available` cannot have groups.
- A filter gives the 100 values with the most products, and a group is one of these values. Thus a group with few products can be absent.
- A request replaces all filters. `GET /v1/filters` reads them. A change is visible in less than 10 seconds and needs no new index.
- `GET /v1/filters/available` lists the names that you can use, with the options and the metafields of your products. A metafield stays in this list for some time after its last product is gone. When your products can have more options than the list, the answer has `partial`, and you can also use names that are not in the list.
- The answers have `version`. Send it as `basedOn` when you save, and the server refuses the request with status 409 if a different person changed the filters after you read them. The server ignores `version` in a request.
- A store can have 25 filters. A filter can have 50 groups, and 500 values in all its groups. The store can have 100 groups.

### Pin, boost, bury and hide products

A rule changes the products for some search texts and some collections. Save your rules as a draft with a secret key:

```sh
curl -X PUT http://localhost:3000/v1/rules/draft \
  -H "Authorization: Bearer sk_..." -H "Content-Type: application/json" \
  -d '{ "rules": [
    {
      "name": "Summer",
      "queries": ["shirt", "shirts"],
      "collections": ["gid://shopify/Collection/1"],
      "pin": ["gid://shopify/Product/7"],
      "boost": [{ "filter": "tag", "values": ["new"] }],
      "bury": [{ "filter": "available", "values": ["false"] }],
      "hide": [{ "products": ["gid://shopify/Product/9"] }]
    }
  ] }'
```

- **Order:** pinned products are first, then boosted, then normal, then buried. In each of these groups, the products keep their usual order.
- **Conflict:** for a product with more than one action, the first of these wins: hide, pin, bury, boost. The order of the rules is only important for pinned products: those of the first rule are first.
- **Pin:** in a search, a pinned product does not need the words of the shopper. It always needs the market and the filters of the shopper. In a collection, it must be a product of the collection.
- **Price:** a shopper who sorts by price gets the products of the rules, in the order of the price.
- **Text:** `queries` are full texts. Capital letters, accents, spaces, signs and hyphens make no difference, but a different word does. In English, "shirt" and "shirts" are the same text. "T-shirt" is equal to "tshirt", and not to "t shirt".
- **Products:** select them by ID, or by `vendor`, `type`, `tag`, `available`, `option.<name>` or `metafield.<key>` with exact values. The groups of your filters do not operate here.
- **Limits:** a store can have 1,000 rules. A rule can have 50 search texts, 50 collections, 50 pinned products, and 500 other products and values in 50 parts of `hide`, `boost` and `bury`. One part can have many products. A search text or a collection can be in 5 rules at the same time.

#### Plan a rule for a sale

A rule can have a start and an end:

```json
{
  "queries": ["shirt"],
  "pin": ["gid://shopify/Product/7"],
  "startsAt": "2027-11-26T09:00:00Z",
  "endsAt": "2027-11-30T09:00:00Z"
}
```

- Save and publish the rule before its start. Shoppers then get it at the start, and lose it at the end. You do not need a request at these times.
- Write each time with a time zone, such as `Z` or `+01:00`. One of the two can be absent.
- A plan changes only its own rule. You can publish other changes before the start.
- To see the list of a different time, add `at=2027-11-26T09:00:00Z` to a preview. In an address, write `+` as `%2B`. The products, the prices and the stock are those of now.
- Synonyms and redirects have no start and no end.

#### Synonyms

The same draft can have `synonyms`, for words that mean the same:

```json
{
  "rules": [],
  "synonyms": [
    { "words": ["sofa", "couch"] },
    { "from": ["laptop"], "to": ["notebook", "portable computer"] }
  ]
}
```

- With `words`, a search for each text also finds the products of the others. With `from` and `to`, only a search for `from` finds more.
- A title with the word of the shopper usually comes first, then a title with a synonym, then a description with the word of the shopper. A rare word is worth more than a frequent one. If many of your titles have the word and few have its synonym, the products of the synonym can come first.
- The other words of the search stay necessary: "velvet sofa" finds "Velvet couch", but not "Leather couch".
- Synonyms operate in all languages. A synonym of a synonym does not count.
- A text can have 5 words and 10 synonyms. A search uses synonyms with 40 words in total. The first ones of each word count. Here, a word such as "t-shirt" or "No.5" counts as two, and a text can have 10 of these parts.
- A word with a typing error has no synonyms, but the other words of the search keep theirs.

#### Redirects

For some search texts, a page is better than a list of products. The same draft can have `redirects`:

```json
{
  "rules": [],
  "redirects": [{ "queries": ["delivery", "shipping costs"], "url": "/pages/delivery" }]
}
```

- The answer of `/v1/search` then has `redirect` with this address, and also the products. Your storefront goes to the address.
- Only the texts in `queries` count. A synonym of such a text does not give the address.
- The texts operate as those of a rule. A text can have only one page.
- An address starts with `/` for a page of the storefront, or with `https://` for a different site. Primrow refuses all other addresses, because some of them can start a script.

#### Publish the draft

Shoppers do not see a draft. Do these steps to give it to them:

1. Search with `/v1/preview/search` or `/v1/preview/collections/{id}/products` and your secret key to examine the draft.
2. Send `{ "version": 3 }` to `POST /v1/rules/publish`, with the `version` that the answer to the draft gave you. The change is visible in less than 10 seconds and needs no new index.

- When a different person changed the draft after you, the status is 409. To get this protection also for a save, send the version that you changed as `basedOn`.
- `GET /v1/rules/versions` lists the last 100 published versions, and `GET /v1/rules/versions/{version}` reads one. Each version has the IDs of those who changed and published it.
- `POST /v1/rules/versions/{version}/restore` with the body `{}` gives an old version to the shoppers again. When the draft has changes that nobody published, also send its version as `basedOn`, because the request removes them. Send the version that shoppers have now as `replaces`, and the server refuses the request with status 409 if a different person published after that.
- A save replaces the full set, so it removes the parts that you do not send.

#### Get a message for each publication

Your server can get a message when the rules change for the shoppers, for example to clear a cache. An owner or a secret key adds the address:

```sh
curl -X POST https://search.example.com/v1/webhooks \
  -H 'Authorization: Bearer sk_...' -H 'Content-Type: application/json' \
  -d '{ "url": "https://shop.example.com/primrow" }'
```

The answer has a `secret`. Save it immediately, because the server does not show it again. Each publication, and each old version that comes back, then sends this:

```json
{ "type": "rules.published", "timestamp": "2027-11-20T09:00:00.000Z", "data": { "version": 12 } }
```

- **Examine the signature.** All people can send a request to your address. The messages have the format of [Standard Webhooks](https://www.standardwebhooks.com), which has libraries for many languages. Give the library your secret and the full body as text.
- Answer with a status from 200 to 299 in less than 10 seconds. After all other answers, the server tries again: after 2 seconds, 10 seconds, 1, 5 and 15 minutes, and then each hour. After an attempt without success, the server deletes the messages that are older than 3 days.
- The messages come in the order of the publications. The next one waits until your server accepts the one before it.
- One message can come two times, for example after a network fault. The header `webhook-id` is then the same.
- Shoppers can get the old rules for 10 seconds after the message.
- A rule with a start or an end sends no message at these times, because nobody publishes something then. The published version has the times.
- `GET /v1/webhooks` tells the last attempt and the number of messages that wait. `DELETE /v1/webhooks/{id}` removes a webhook. A store can have 10.

The address must start with `https://` and be on the public internet. Thus a merchant cannot use your server to reach your private network. When you know all merchants of your server, you can set `WEBHOOKS_TO_PRIVATE_ADDRESSES=true` to permit private addresses and `http://`.

#### Build your own screen for the rules

These endpoints give a screen what it needs. They accept a secret key, and each person who can open the page of the app. A public key gets status 403, and a page of a different site gets no access.

- `/v1/preview/search` and `/v1/preview/collections/{id}/products` have the parameters of the endpoints for shoppers, and always use the draft. Each product also has `rule` when an action of the draft gives it its place: `pin`, `boost` or `bury`. To see the values that a rule can select, add `count`, for example `count=tag`. These values are exact, without the groups of your filters, because a rule selects exact values. `draft` tells the version of the draft, and which of its rules operate in the list. `otherTimes` are the rules of the list that operate only at a different time.
- `POST /v1/preview/search` tries rules that nobody saved. It has the same parameters, and the body has `rules`, and also `synonyms` and `redirects` if you want them. The answer uses only these rules and not the draft or the published ones. The server does not keep them, so many people can try different rules at the same time. The body can have 200 kB.
- `/v1/store` gives the default language and the markets. When there is a market for all other countries, it is the first one.
- `/v1/collections` finds collections by a part of the title in `q`. It has `page` and `limit`, as a search.
- `/v1/products?id=...&id=...` gives the titles of 100 products at most, also of drafts, because a rule contains only their IDs.

`/openapi.json` describes all endpoints, also those for the keys.

## Develop

You need Node.js 24, pnpm, Docker and Google Chrome. The tests of the pages use Chrome. Set `CHROME_PATH` if it is not in its usual place.

```sh
pnpm install
cp .env.example .env
pnpm dev:services   # PostgreSQL and OpenSearch
pnpm dev            # server on port 3000, admin on port 5173
```

| Command         | Function                                       |
| --------------- | ---------------------------------------------- |
| `pnpm check`    | Install, lint, type checks, tests and build    |
| `pnpm smoke`    | Start the full system in Docker and examine it |
| `pnpm speed`    | Search in 250,000 products. Fails above 50 ms  |
| `pnpm ci:local` | All CI jobs but `speed`, at the same time      |
| `pnpm format`   | Correct the format of all files                |

GitHub runs all of CI on each pull request. Before each push, a hook runs only lint and the type checks. Two of the tests are about the search itself:

- **Speed:** the 95th percentile of each type of request must be 50 ms or less on the server.
- **Quality:** `apps/demo/products.ts` has an invented store, and `tests/acceptance/quality-store.ts` has the products that a person expects from each search. The test fails when the mean score decreases. When a change makes the results better, write the new scores with `SCORES=write pnpm test quality`.

To fill a database with that store, set `DATABASE_URL` and run `pnpm --filter @primrow/demo seed`. The command writes the ID of the store and two keys. Keep them, because the secret key does not show again. To bring the store back to its first state, run the command again with these three values in the environment.

`apps/demo` also has pages where a visitor changes a rule and sees the result. Only that visitor sees the rule, and no server saves it. To start them, start the server, copy `apps/demo/.env.example` to `apps/demo/.env`, write the three values into it, and run `pnpm --filter @primrow/demo build` and `pnpm --filter @primrow/demo start`. To put them on a public address, see [the guide](apps/demo/README.md).

Do you use an agent? [AGENTS.md](AGENTS.md) has the rules. For Claude Code, the repository also contains a `verify` skill, a Stop hook and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT licence), which gives the way of work for each change. See `.claude/`.

To help with Primrow, see [how to contribute](CONTRIBUTING.md). To report a security fault, see [the security policy](SECURITY.md).

## Structure

| Folder              | Contents                                         |
| ------------------- | ------------------------------------------------ |
| `apps/server`       | REST API and background jobs                     |
| `apps/admin`        | Admin portal                                     |
| `apps/demo`         | Demo with an invented store and its pages        |
| `packages/core`     | Product data model and database migrations       |
| `packages/search`   | Search engine interface, adapter and indexer     |
| `packages/shopify`  | Shopify connector: installation, import, changes |
| `packages/sdk`      | TypeScript SDK for a storefront                  |
| `extensions`        | Blocks for a Shopify theme                       |
| `examples/hydrogen` | Example storefront that uses the SDK             |
| `docs`              | Guide to run Primrow on your own server          |

The server applies the database migrations when it starts. To change the tables, add a `.sql` file to the `migrations` folder of the package. Do not change a file that is already on `main`, because the server applies each file only one time.

After a change of the API, run `pnpm --filter @primrow/sdk types`. It writes the types of the SDK from `/openapi.json`, and a test fails when they are old.

## Licence

[AGPL-3.0](LICENSE). The SDK in `packages/sdk` and the example in `examples/hydrogen` have the [MIT licence](packages/sdk/LICENSE). The theme extension in `extensions/storefront` also has it.
