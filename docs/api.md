# Search with the API

Do you use JavaScript or TypeScript? [`@primrow/sdk`](https://github.com/umxr/primrow/blob/main/packages/sdk/README.md) sends these requests for you, and an example search needs 9 lines. Install it with `npm install @primrow/sdk`. The [example storefront with Hydrogen](https://github.com/umxr/primrow/blob/main/examples/hydrogen/README.md) uses it for a search page, collection pages, filters and suggestions.

The page of the app has a section **API keys**. Each key has one of two types:

| Type   | Starts with | Use                                                                                                              |
| ------ | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Public | `pk_`       | For the pages of a storefront. All people can read it there, so it can only search and send events               |
| Secret | `sk_`       | For your own server. It can also change the rules and the filters. Primrow shows it one time and never in a list |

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
- A product must have each word of `q`. When no product has them, Primrow accepts typing errors: 1 in a word from 4 letters, 2 from 8 letters when the text has at most 3 words (small words such as "for" do not count in English and German), and none in a word with a digit or with more than 30 letters. In a long text, this is only for the first words.
- The last word of `q` can be incomplete: "snow" also finds a snowboard. The products with the full word come first, but not in a sort by price. The autocomplete also completes the last word, so the page of a search has all products that the suggestions showed. When a text with a typing error is the start of a different word, the search finds only this word: "flor" gives a floral dress and no floor lamp.
- When no product has all words, the search gives the products with the most of them, but half or more. A word with a typing error counts too, but when the number is the same, the answer has only the products with the exact words. "backpack for school" then finds a backpack. The answer has `"partial": true`, so tell the shopper that these products do not match the full text. A filter never causes this. The autocomplete does not do it.
- A product gets a higher place when `q` names its product type. "snowboard" then gives the products of the type "Snowboards" before the snowboard boots. A product with a much better title can still be higher. This uses the full name of a type, so a type such as "Shoes > Boots" has no effect. The type can have 5 words, and `q` can have 8. The autocomplete does it when the shopper wrote the full word.
- In English and German, the last word of `q` names the type, alone or with the words before it, because a "phone case" is a case. In "bag for the gym", it is the word before the small words. In other languages, the full text of `q` must be the type.
- A number and its letters can have a space or not: "16kg" also finds "16 kg", and "16 kg" also finds "16kg". In a long text, this is only for the first ones, and it is not for synonyms.
- Accents and case do not count. In English and German, the plural does not count, and small words such as "for" are not necessary: "shirts for men" finds "Man shirt". A product with the small word comes first: "vitamin a" gives Vitamin A before Vitamin C.
- In German, the usual forms of a word are equal: "rotes Kleid" finds "Rote Kleider". "Stühle", "Stuehle" and "stuhle" are the same word.
- In German, "jacke" also finds a "Lederjacke", because the last part of a long word tells what the product is. "leder jacke" finds it too, and "wolljacke" finds a "Jacke aus Wolle". "schuhe" does not find "Handschuhe", because they are a different product. Primrow knows about 180 such last parts, and only for usual products. If a word of your store is not one of them, add a [synonym](rules.md).
- [Filters](filters.md) select products in a search and in a collection.
- `/v1/autocomplete` gives the best products while a shopper writes. It needs `q`, `locale`, and `country` or `market`. `limit` is 20 at most, and 5 without it. The answer has only `products`.
- `/v1/collections/{id}/products` lists a collection. It has the same parameters, but no `q`, and `sort` is `collection` (the order of the merchant), `price_asc` or `price_desc`. Encode the ID, for example `gid%3A%2F%2Fshopify%2FCollection%2F1`.
- `live=true` tells that all shoppers can see the page, so it is not in an editor or in the preview of a different theme. The blocks for a Shopify theme send it, and the app then shows the merchant that Primrow is live. Your own storefront does not need it.
- After the merchant [removes the last app](shopify.md#when-a-store-leaves), each secret key gets status 403, also for a search. A public key operates until the deletion of the store.
- Send a secret key only in the header `Authorization: Bearer sk_...`. The server refuses it in an address, because addresses go to logs.
- Each shopper address can do 100 requests each second with a public key, and 200 at once after a quiet time. This needs [the setting for your proxy](self-hosting.md#tell-the-server-about-your-proxy). Without it, and with a secret key, the limit is for the key. Each server process has its own limit.
- One address can send 10 wrong keys each second, and 100 at once after a quiet time. Then the server refuses the keys that it does not know from this address with status 429. It continues to accept the correct keys that it knows since its start, up to the last 10,000 of them, and all correct keys from other addresses. The networks of IPv6 with the same first 48 bits also have a limit together, 40 each second and 200 at once. This also needs the setting for your proxy. The sessions of the [sign-in](people.md) have a separate limit of the same size.
- Answers for a merchant have the header `Cache-Control: no-store`, so no browser or proxy keeps them. These are the answers for a secret key, for a person who signed in, and for the page in the Shopify admin.
- The search engine is shared. One shopper can do 2 to 4 searches at the same time, and one store 6 or more. The numbers follow the processors of the engine. A secret key has only the limit of the store. A request with `count` needs more than one search. More searches wait for 1 second at most. Then the status is 429, or 503 when other clients are the reason.
- After an update of Primrow, searches can give 503 until the new index of the store is ready.
- The operator of the server can stop Primrow for one store, and the server stops it for a store that must [select a plan in Shopify](app.md#your-plan). The answer does not tell the reason. Searches, suggestions and collections then give 503, also with `rules=draft`. The previews give a secret key the same 503, because a stop is the same for each key. A person who signed in to the app still sees the previews. All other addresses continue, such as the rules and the events. Your storefront needs its own products for this case.
- After the status 429 or 503, wait for the seconds in the header `Retry-After`.
- The servers refuse a deleted key after less than 10 seconds. While PostgreSQL is down, it can still search, for 1 hour at most.
