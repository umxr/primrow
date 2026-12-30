# Primrow in your Shopify theme

This page is for a shop with a theme of Shopify. For your own storefront, see [Search with the API](api.md). First, [connect the store](shopify.md).

## Show the products in your theme

The folder `extensions/storefront` has two blocks for a Shopify theme. One shows the products of Primrow on the pages for a search and a collection. The other one shows products below the search field. When Primrow does not answer, the shopper sees the products of Shopify, and the search field operates as before.

1. Set `PUBLIC_URL` to the address of your server, such as `https://search.example.com`. The browsers of the shoppers must be able to use this address. Start the server again.
2. Deploy the app, as in [Use your own app](shopify.md#use-your-own-app). This also deploys the blocks.
3. Open the app in the Shopify admin. The list **First steps** shows what is complete. Open **Primrow in your Shopify theme**. Click **Add the products to the search page**. The theme editor opens with the block **Products and filters**. Hide the product list of the theme there, and save. Do the same with the link for the collection pages.
4. Click **Turn on the search suggestions**, and save in the theme editor. The search field of the theme then shows products while the shopper writes. In Dawn and Horizon, they take the place of the suggestions of the theme, but only while Primrow has some. In a different theme, turn off the suggestions of the theme if you see two lists.
5. Open the search page of your shop one time. The step **Show Primrow to your shoppers** is then complete. Does your shop have a visitor password? In the Shopify admin, open **Online Store** and click **Preview store**. This opens the shop without the password, and it is sufficient for this step.

The links open the theme that your shoppers see. Each click on a link for the products adds one more block. To try the blocks in a different theme, open its theme editor. The block is in **Add section** > **Apps**, and the suggestions are in **App embeds**.

**The title of the browser tab can show a different number of results.** The theme writes this title with the number of the search of Shopify, and Primrow cannot change it.

We tested the blocks with the Shopify themes Dawn and Horizon. A theme from before 2021 usually has no place for the products: [see what operates then](app.md#your-theme-is-too-old).

The server connects the blocks approximately 5 minutes after the import of the catalog. It makes a public key with the name `Theme` and writes it into a metafield of the app, together with `PUBLIC_URL`. A store can have 50 keys, so delete one if the store has no space for this key. The app shows the state of the connection.

The step **Show Primrow to your shoppers** is complete after the first page of products that Primrow gives to your published theme. A page in the theme editor or in the preview of a different theme does not count. The blocks tell this with `live=true` in the address of the search, also without the consent of the shopper. The server saves only the time of the first one, with the key of the theme, and nothing about the shopper. Did you deploy the app with an older version of Primrow? Deploy it again, because the old blocks do not send `live=true`.

When you change `PUBLIC_URL` or delete the key, the server corrects the connection in approximately 5 minutes, or 5 minutes after the end of an active import. When the old address or the old key does not operate, the shoppers see the products of Shopify until then.

Is there a proxy in front of your server? Then set `TRUSTED_PROXIES`, as in [Tell the server about your proxy](self-hosting.md#tell-the-server-about-your-proxy). If you do not, all shoppers share one limit.

The blocks have their texts in English, Danish, Dutch, French, German, Italian, Portuguese (Brazil and Portugal), Spanish and Swedish. A shop in a different language shows the English texts. To add a language, copy `extensions/storefront/locales/en.default.json` to a file with the code of the language, such as `pl.json` or `zh-TW.json`, and translate the texts. The test `tests/acceptance/theme-languages.test.ts` then examines the new file.

A developer can change the look with the variables in `primrow.css`. For a different product card, add `<template id="primrow-card">` to the theme, with the `data-field` names of `snippets/primrow-card.liquid`.

## Write the order of your rules to Shopify

The usual collection pages of a theme do not know the rules of Primrow. For each collection that you select, the server can write the order of the published rules to Shopify. In the app, select the collection, then open **Order in your Shopify theme**. A program can use the API:

- **Permission:** this needs the scope `write_products`. It is optional, and the app asks for it only when the merchant uses this function without it.
- **Start:** send `PUT /v1/collection-orders/{id}`. The server first saves the present sort order of the collection. Then it sets the collection to the manual order and moves the products. `GET /v1/collection-orders` shows the state.
- **Changes:** the server compares the order again after 15 seconds or more. It writes each difference: new rules, the start and the end of a rule, stock, tags and new products. If you move the products by hand in the Shopify admin, the server puts them back.
- **End:** send `DELETE /v1/collection-orders/{id}`. The collection then gets its old order again. Do this before you uninstall the app. After that, the server has no access to Shopify, and the last order stays.

A hidden product goes to the end of the collection, because Shopify cannot hide a product in only one collection. Shopify has one order for all markets.

## What the theme tells Primrow

The blocks tell your server which texts a shopper searches, how many products each search finds, and which products the shopper opens from a search or a suggestion, with their positions. They also send the country, the language and a random ID of the visit. The blocks send nothing to a different company.

- **Consent:** the blocks ask Shopify if the shopper permits the analytics. Shopify knows the answer from your cookie banner and the rules of the region, which you set in **Settings** > **Customer privacy**. Without the consent, the blocks send no event and keep no visit in the browser. When the shopper agrees later, the blocks tell only the searches and the clicks of the page that is open then.
- **The visit in the browser:** with the consent, the blocks keep the entry `primrow:session` in the local storage. It has a random ID and the last 50 texts of the visit. The visit ends after 30 minutes without a search, a click or a new product in the cart, or when the shopper takes the consent back. The blocks then remove the entry on the next page that has a block.
- **The redirects in the browser:** when [a redirect](rules.md#redirects) goes from one search to a different search, the blocks keep the entry `primrow:redirects` in the session storage, also without the consent. It has the text and the time of the search, and stops redirects that go in a circle. The blocks do not send it. The browser removes it when the shopper closes the tab. Name the two entries in your cookie policy.
- **Lost events:** a shopper can leave the page before the consent script of Shopify is ready. The events of this page are then lost.
- **One count:** a text counts one time in a visit, also on its next pages and with a different order. A search that starts with a filter does not count, because its number of products is wrong for the text. A search that goes to a different page does not count. When it goes to a different search, the text of that search counts.
- **Not counted:** collection pages, the theme editor, and each search that shows the products of Shopify.

## Count the cart and the orders of your theme

The blocks have no part in the checkout. To count the cart and the orders, Primrow uses a [web pixel](https://shopify.dev/docs/apps/build/marketing-analytics/pixels), which is a small script that Shopify runs on each page of the shop. The folder `extensions/pixel` has it, and the deployment of the app also deploys it.

- **Start:** in the app, open **Reports** and click **Count the cart and the orders**. Shopify asks you for a permission. Its dialog names all data that such an app can read, for example the IP address. A program can use `PUT /v1/order-tracking` after you gave the permission. `GET` shows the state.
- **What the pixel sends:** the products with their number and the price that the shopper pays for all pieces, the currency, the country, and the random ID of the visit. It does not send the name, the address, the email address or the number of the order.
- **The price:** it comes from the subtotal of the checkout, which Shopify defines as the price before duties, shipping and taxes. A discount for the full order is divided between the products in proportion to their prices.
- **Consent:** Shopify runs the pixel only when the shopper permits the analytics.
- **The visit:** the pixel reads the entry `primrow:session` that the blocks keep, and sends nothing without it. A product in the cart makes the visit 30 minutes longer. An order that comes later is not counted. An order is also not counted when the checkout has a different domain from the shop, because the browser does not show the entry there.
- **What is not counted:** a product that the shopper adds after the payment, because Shopify tells the order only one time. From an order with more than 200 different products, some can be missing, because of the limit for each shopper.
- **End:** click **Stop the count**, or send `DELETE /v1/order-tracking`. The server removes the pixel and gives the permission back. The present numbers stay.
- **Two of your apps in one store:** only one of them counts. When you start the count in one app, the server ends it in the other one. See [Move a store to a different app](shopify.md#move-a-store-to-a-different-app).

The server corrects the pixel in approximately 5 minutes when you change `PUBLIC_URL` or delete the key of the theme.
