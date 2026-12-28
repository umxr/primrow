# Example storefront with Hydrogen

A small shop with [Hydrogen](https://shopify.dev/docs/storefronts/hydrogen), React Router and [`@primrow/sdk`](../../packages/sdk). Primrow gives the search, the filters and the order of the products. Shopify gives all other data.

It has a home page, a search page, a page for each collection and a page for each product. It has no cart, because Primrow does not change the cart. The [template of Shopify](https://github.com/Shopify/hydrogen/tree/main/templates/react-router) shows how to add one.

## Start

You need a Primrow server with a connected Shopify store. The [documentation of Primrow](../../docs/README.md) explains how to get one.

1. In the Primrow app, make a public key and a secret key.
2. In this folder, copy `.env.example` to `.env` and write your values in it.
3. Set the country and the language of your shop in [`app/market.ts`](app/market.ts). Shopify must know the language, for example `en`, `fr` or `pt-BR`, but not `en-GB`.
4. Run `pnpm install` and `pnpm dev`, and open http://localhost:5173.

| Setting                       | Value                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `VITE_PRIMROW_URL`            | The address of your Primrow server. The browser must also reach it                                    |
| `VITE_PRIMROW_KEY`            | The public key (`pk_`)                                                                                |
| `PRIMROW_SECRET_KEY`          | The secret key (`sk_`). Do not give it a name with `VITE_`, because the browser gets all these values |
| `PUBLIC_STORE_DOMAIN`         | The `.myshopify.com` domain of your store                                                             |
| `PUBLIC_STOREFRONT_API_TOKEN` | The public token of the Storefront API. A store with a password needs it                              |

`pnpm build` and `pnpm start` run the shop as in production. The build contains the values with `VITE_`, and the server reads the others when it starts. `pnpm start` writes the address of each page in its log, with the text of the search. A shopper can write personal data there, so use a server without this log for a real shop.

The SDK is not on npm yet. To use this folder outside of the repository, run `pnpm --filter @primrow/sdk pack` in the repository. This makes a `.tgz` file in the root folder of the repository. In the `package.json` of your copy, replace `workspace:*` with `file:` and the path of this file.

## Add Primrow to your shop

### 1. Connect

[`app/primrow.ts`](app/primrow.ts) makes the connection for the browser, with the public key. [`app/primrow.server.ts`](app/primrow.server.ts) makes the one for the server, with the secret key. All shoppers come from the one address of your server, and a public key has a limit for each address.

### 2. Search

[`app/routes/search.tsx`](app/routes/search.tsx) has two functions that find the products:

- `loader` operates on your server and gives the first page. Thus search engines and shoppers without JavaScript also see the products.
- `clientLoader` operates in the browser after each click. It asks Primrow directly, because this is faster than a visit to your server.

The answer can have `redirect`. The merchant then wants to show a page for this text, and not the products. It can also have `partial`. No product then has all the words, and the page tells it.

### 3. Collections

[`app/routes/collection.tsx`](app/routes/collection.tsx) reads the title and the ID of the collection from Shopify, and the products from Primrow. The products come in the order of the merchant, with the rules that pin, boost, bury and hide products.

### 4. Filters

[`app/product-list.tsx`](app/product-list.tsx) shows the filters. `count: ["store"]` asks for the filters that the merchant selected in Primrow, so a new filter needs no change of the shop. The names of the fields are those of the SDK, such as `filter.option.Color`. The address of the page contains them, and a shopper can share it.

### 5. Suggestions

[`app/search-box.tsx`](app/search-box.tsx) shows the best products while the shopper writes. Each new letter stops the request before it, so that an old answer cannot replace a new one.

### 6. Continue without Primrow

A shop must sell also when its search is down. `askPrimrow` in [`app/primrow.ts`](app/primrow.ts) waits for 1 second at most. After a click, the browser waits first and then your server, so this can be 2 seconds. After that, or after an error, the shopper gets the first products from Shopify, without filters and in the order of Shopify, and the page tells it. The queries for this are in [`app/shopify.server.ts`](app/shopify.server.ts).

## Licence

[MIT](LICENSE)
