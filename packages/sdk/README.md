<img src="https://raw.githubusercontent.com/umxr/primrow/main/assets/icon.svg" width="64" height="64" alt="">

# @primrow/sdk

Adds the search of [Primrow](https://github.com/umxr/primrow) to a storefront. It operates in browsers and on servers, has no dependencies, and needs less than 1.5 KB compressed.

```sh
npm install @primrow/sdk
```

```ts
import { createPrimrow } from "@primrow/sdk";
const primrow = createPrimrow({
  url: "https://search.example.com",
  key: "pk_...",
  country: "GB",
  locale: "en",
});
const { products } = await primrow.search({ q: "linen shirt" });
for (const { title, price } of products) console.log(title, price?.min, price?.currency);
```

The [documentation of Primrow](https://github.com/umxr/primrow/blob/main/docs/api.md) explains each parameter and each answer. The names are the same here.

## Requests

```ts
// A search with filters, and the values that the shopper can select.
const { filters } = await primrow.search({
  q: "shirt",
  sort: "price_asc",
  filters: { "filter.option.Color": ["Red", "Blue"], "filter.price.max": 50 },
  count: ["option.Color", "price"],
});

// The products of a collection.
await primrow.collection("gid://shopify/Collection/1", { page: 2 });

// The best products while the shopper writes. The signal stops the previous request.
let controller = new AbortController();
async function complete(q: string) {
  controller.abort();
  controller = new AbortController();
  return primrow.autocomplete({ q }, { signal: controller.signal });
}
```

- An answer gives each filter its name in `filter`. Use this name in `filters`. For a price or a number, add `.min` or `.max`: `filter.price.max`.
- `filters` accepts only names that start with `filter.`, and refuses all others. Do you take the filters from the address of your page? Then select these names first, because an address can also have names such as `utm_source`.
- When a search has `partial: true`, no product has all words of `q`, and the products have only some of them. Tell the shopper.
- A parameter with the value `undefined` does not change the request.
- `country`, `market` and `locale` in a request replace the values of `createPrimrow`.
- The SDK sends a public key in the address, because a header makes the browser send an additional request before each search.
- Use a secret key (`sk_`) only on your server. The SDK sends it in a header.

## Errors

```ts
import { PrimrowError } from "@primrow/sdk";

try {
  await primrow.search({ q });
} catch (error) {
  if (error instanceof PrimrowError) console.log(error.status, error.message, error.retryAfter);
}
```

`retryAfter` is the number of seconds to wait after the status 429 or 503. The SDK does not try again itself. When a signal stops a request, the error is the reason of the signal, usually an `AbortError`. When there is no connection, it is the error of `fetch`.

## TypeScript

The types need TypeScript 5 or newer.

## Licence

[MIT](LICENSE)
