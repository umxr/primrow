# Documentation of Primrow

Primrow is open source search and merchandising for e-commerce. It is in early development, and these pages describe the newest version. To see it first, [try the demo](https://primrow.com/demo).

## Start

1. [Run Primrow on your own server](self-hosting.md), from an empty server to a backup.
2. [Connect a Shopify store](shopify.md). Primrow then imports the catalog and follows each change.
3. Show the products to your shoppers, with [your Shopify theme](theme.md) or with [your own storefront](api.md).

## For merchants

- [Use the app](app.md), from the first steps to a sale, a synonym and a report. You need no code. Start here.
- [Pin, boost, bury and hide products](rules.md): how the rules, the synonyms and the redirects operate, with their limits.
- [Count what the shoppers do](reports.md), and see the searches that find nothing.
- [Give each person a role](people.md), also without Shopify.

## For developers

- [Search with the API](api.md): the keys, the parameters and the limits.
- [Filters](filters.md): filters with counts, and groups of values.
- [The SDK for TypeScript](https://github.com/umxr/primrow/blob/main/packages/sdk/README.md) and the [example storefront with Hydrogen](https://github.com/umxr/primrow/blob/main/examples/hydrogen/README.md).
- [How to contribute](https://github.com/umxr/primrow/blob/main/CONTRIBUTING.md).

Your server describes all its endpoints at `/openapi.json`.
