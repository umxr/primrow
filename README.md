<img src="assets/icon.svg" width="64" height="64" alt="">

# Primrow

Open source search and merchandising for e-commerce. Shopify comes first, and other platforms come later.

**[Try the demo](https://primrow.com/demo):** search in an invented shop, then change the results as the merchant. You need no account.

**Status:** early development. The catalog follows each change on Shopify. Your own storefront or a Shopify theme can search it, a merchant can change the results with rules, and a report shows what the shoppers search. There are no releases yet, and `main` can change each day.

## Start the full system

You need Docker.

```sh
docker compose up --build
```

Open http://localhost:3000. The page shows a message when the database or the search engine does not operate. Before you store real data, set `POSTGRES_PASSWORD` in a `.env` file. See `.env.example`.

## Documentation

| Page                                                   | Contents                                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Run Primrow on your own server](docs/self-hosting.md) | A server with your own domain, a backup and updates. [Tell the server about your proxy](docs/self-hosting.md#tell-the-server-about-your-proxy)                         |
| [Connect a Shopify store](docs/shopify.md)             | Your own app, the import of the catalog, and how it follows each change                                                                                                |
| [Primrow in your Shopify theme](docs/theme.md)         | The products, the filters and the suggestions in a theme, and the count of the orders                                                                                  |
| [Use the app](docs/app.md)                             | For merchants, without code: products, synonyms, filters, reports, versions and people                                                                                 |
| [Give each person a role](docs/people.md)              | Who can change what. [Sign in without Shopify](docs/people.md#sign-in-without-shopify), and [Sign in with Google](docs/people.md#sign-in-with-google)                  |
| [Pin, boost, bury and hide products](docs/rules.md)    | Rules, sales, synonyms and redirects. [Get a message for each publication](docs/rules.md#get-a-message-for-each-publication)                                           |
| [Search with the API](docs/api.md)                     | The keys, the parameters and the limits. For JavaScript, use [the SDK](packages/sdk/README.md) and the [example storefront with Hydrogen](examples/hydrogen/README.md) |
| [Filters](docs/filters.md)                             | Filters with counts, and groups of values                                                                                                                              |
| [Count what the shoppers do](docs/reports.md)          | The events of a storefront, and the report of the searches                                                                                                             |

## Help with Primrow

[How to contribute](CONTRIBUTING.md) tells how to run Primrow on your computer, and explains the folders. To report a security fault, see [the security policy](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). The SDK in `packages/sdk` and the example in `examples/hydrogen` have the [MIT licence](packages/sdk/LICENSE). The theme extension in `extensions/storefront` also has it.
