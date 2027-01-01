# Pin, boost, bury and hide products

A rule changes the products for some search texts and some collections. In the app, a merchant makes the rules without code: see [Use the app](app.md#merchandising).

The rest of this page explains how the rules operate, with the API as the example. Save your rules as a draft with a [secret key](api.md):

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
- **Text:** `queries` are full texts. Capital letters, accents, spaces, signs and hyphens make no difference, but a different word does. In English and German, the plural is the same text: "shirt" and "shirts", or "Jacke" and "Jacken". "T-shirt" is equal to "tshirt", and not to "t shirt".
- **Markets:** a rule operates in all markets, or only [in the markets that you select](#make-a-rule-for-some-markets).
- **Products:** select them by ID, or by `vendor`, `type`, `tag`, `available`, `option.<name>` or `metafield.<key>` with exact values. The groups of your filters do not operate here.
- **Products of a collection:** select them with the filter `collection` and the IDs of collections, such as `{ "filter": "collection", "values": ["gid://shopify/Collection/2"] }`. The rule follows the collection when its products change. Do not confuse this with `collections` of the rule, which tells where the rule operates. A collection that does not exist, or is not in the Online Store, has no products and gives no error.
- **Limits:** a store can have 1,000 rules. A rule can have 50 search texts, 50 collections, 50 pinned products, and 500 other products and values in 50 parts of `hide`, `boost` and `bury`. One part can have many products. In all parts together, a rule can select the products of 50 collections. A rule can have 50 markets. A search text or a collection can be in 5 rules at the same time, for the shoppers of one market.

## Make a rule for some markets

A rule can operate only for the shoppers of some markets:

```json
{
  "collections": ["gid://shopify/Collection/1"],
  "markets": ["gid://shopify/Market/2"],
  "pin": ["gid://shopify/Product/7"]
}
```

- `GET /v1/store` with a secret key gives the IDs of the markets and their countries.
- Without `markets`, a rule operates in all markets. A shopper gets the rules for all markets and those for their own market. Put the rule for one market first, if its pinned products must be first.
- A market that does not exist gives no error. After a merchant removes a market in Shopify, its rules do nothing, but they still count for the limits.
- **The order in your Shopify theme:** Shopify has only one order of a collection for all markets. So Primrow [writes this order](app.md#the-usual-collection-pages-of-your-theme) only from the rules for all markets.
- Synonyms, redirects and filters operate in all markets.

## Plan a rule for a sale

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

## Synonyms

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
- To add hundreds of them, [use a file](#add-many-synonyms-or-redirects-from-a-file).

## Redirects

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

## Add many synonyms or redirects from a file

On the page **Synonyms and redirects**, open **Add many synonyms from a file** or **Add many redirects from a file**, and select a CSV file.

Make the table in Excel, Numbers or Google Sheets. The first row must have these names:

| Search texts | Also finds                  |
| ------------ | --------------------------- |
| sofa, couch  |                             |
| laptop       | notebook, portable computer |

When the second cell is empty, the texts mean the same. With a text in both cells, only a search for the first one finds more. The table for the redirects has a page in the second column:

| Search texts             | Page            |
| ------------------------ | --------------- |
| delivery, shipping costs | /pages/delivery |

- Write a comma between two texts in one cell. A comma in a number, such as "1,5", does not divide the text.
- Save the table as a CSV file in UTF-8. In Excel, select the type "CSV UTF-8". The page refuses other files, because they can break letters such as "ü". The separator of the columns can be a comma or a semicolon.
- The page first shows how many entries are new, how many exist already, and each row with an error. Nothing changes until you select the button.
- You can add only the good rows. Then correct the other rows and select the file again: the entries that exist already do not come two times.
- A file only adds entries to the draft. It does not change or remove entries, and shoppers see nothing before you publish.
- A file can have 1,000 entries, and each list of a store can have 1,000 entries. When the page tells that a file is too large, divide it into smaller files. This occurs at 1 MB, or a little before.
- Outside of the Shopify admin, you can also download your present lists in this format.

A program can do the same check. Send new entries to `POST /v1/rules/draft/check`, with `synonyms`, `redirects` or both. For each entry, the answer has the `state` `new`, `known` or `refused`, and the reason in `error`. The server saves nothing. `version` is the draft that it compared the entries with, so send it as `basedOn` when you save.

## Publish the draft

Shoppers do not see a draft. Do these steps to give it to them:

1. Search with `/v1/preview/search` or `/v1/preview/collections/{id}/products` and your secret key to examine the draft. While [the store is stopped](self-hosting.md#stop-primrow-for-one-shop), these addresses give a key status 503. Then look at the draft in the app.
2. Send `{ "version": 3 }` to `POST /v1/rules/publish`, with the `version` that the answer to the draft gave you. The change is visible in less than 10 seconds and needs no new index.

- When a different person changed the draft after you, the status is 409. To get this protection also for a save, send the version that you changed as `basedOn`.
- `GET /v1/rules/versions` lists the last 100 published versions, and `GET /v1/rules/versions/{version}` reads one. Each version has the IDs of those who changed and published it.
- `POST /v1/rules/versions/{version}/restore` with the body `{}` gives an old version to the shoppers again. When the draft has changes that nobody published, also send its version as `basedOn`, because the request removes them. Send the version that shoppers have now as `replaces`, and the server refuses the request with status 409 if a different person published after that.
- A save replaces the full set, so it removes the synonyms and the redirects that you do not send. Only [the filters](filters.md#select-the-filters-of-the-storefront-and-group-their-values) stay without `filters` in the request, so a program that knows only rules does not remove them. An empty list removes them.
- One publication gives the rules, the synonyms, the redirects and the filters to the shoppers together.
- The filters of a draft can have 200 kB, and all its other parts together 1 MB.

## Get a message for each publication

Your server can get a message when the rules or the filters change for the shoppers, for example to clear a cache. An owner or a secret key adds the address:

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
- `GET /v1/webhooks` tells the last attempt and the number of messages that wait. `DELETE /v1/webhooks/{id}` removes a webhook. A store can have 10. An owner also sees and deletes them [in the app](app.md#people-and-keys).
- **A webhook continues after the deletion of the key that made it,** and after its maker lost the access. In the list, `madeBy` has the ID of the person or the key. `ledBy` has the IDs of the people behind it: the last one made the webhook or its key, and the others led to the access of this person. They are absent when Primrow does not know them.

The address must start with `https://` and be on the public internet. Thus a merchant cannot use your server to reach your private network. When you know all merchants of your server, you can set `WEBHOOKS_TO_PRIVATE_ADDRESSES=true` to permit private addresses and `http://`.

## Build your own screen for the rules

These endpoints give a screen what it needs. They accept a secret key, and each person who can open the page of the app. A public key gets status 403, and a page of a different site gets no access.

- `/v1/preview/search` and `/v1/preview/collections/{id}/products` have the parameters of the endpoints for shoppers, and always use the draft. Each product also has `rule` when an action of the draft gives it its place: `pin`, `boost` or `bury`. To see the values that a rule can select, add `count`, for example `count=tag`. These values are exact, without the groups of your filters, because a rule selects exact values. With `count=store`, you get the filters and the groups of the draft, as a shopper gets them after the publication. `draft` tells the version of the draft, and which of its rules operate in the list. `otherTimes` are the rules of the list that operate only at a different time, and `otherMarkets` are those that operate only in a different market.
- `POST /v1/preview/search` tries rules that nobody saved. It has the same parameters, and the body has `rules`, and also `synonyms`, `redirects` and `filters` if you want them. The answer uses only these rules and not the draft or the published ones. Without `filters`, it uses the filters of the draft. The server does not keep them, so many people can try different rules at the same time. The body can have 200 kB.
- `/v1/store` gives the default language and the markets. When there is a market for all other countries, it is the first one. `isStopped` tells that the operator of the server [stopped Primrow for this store](self-hosting.md#stop-primrow-for-one-shop). It does not tell the stop of [a store without a plan](app.md#your-plan), which `/v1/billing` has.
- `/v1/collections` finds collections by a part of the title in `q`. It has `page` and `limit`, as a search.
- `/v1/products?id=...&id=...` gives the titles of 100 products at most, also of drafts, because a rule contains only their IDs.

`/openapi.json` describes all endpoints, also those for the keys.
