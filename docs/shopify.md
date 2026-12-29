# Connect a Shopify store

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

## When a merchant removes the app

Shopify tells the server about the uninstall. 48 hours later, Shopify can also tell it to delete the data. Shopify does not promise this second message for an app with custom distribution. When it does not come, the server deletes the data itself 7 days after the first message.

- A merchant who opens the app again before that keeps all data.
- A store with two of your apps keeps its data until 7 days after the last uninstall.
- An app that only lost its access is not an uninstall. The server then keeps the data and [writes the store to the log](self-hosting.md#watch-it).

Keep the app in `SHOPIFY_APPS` until the merchant removed it. Without the app in this setting, the server does not accept the message about the uninstall, and keeps the data.

## Use your own app

Shopify opens the app from the internet, so your server needs an HTTPS address. You also need [Shopify CLI](https://shopify.dev/docs/api/shopify-cli).

1. Run `shopify app config link` in the root folder of your clone of Primrow, and make a new app. This writes a file with the name `shopify.app.<name>.toml`.
2. In that file, set `application_url` to the address of your server, and set `embedded = true`.
3. Copy the sections `[access_scopes]` and `[webhooks]` from `shopify.app.toml` to that file. Without the webhooks, the server does not know when a merchant removes the app or deletes a product, and it finds other changes only after some minutes.
4. Run `shopify app deploy --config <name>`.
5. In the [Dev Dashboard](https://dev.shopify.com/dashboard), go to **Apps**, open your app, and go to **Settings** > **Access requests**. Next to **Bulk queries**, click **Enable bulk queries**. Without it, Shopify refuses the import. Shopify removes this access when the app makes no bulk query for 31 days.
6. Copy the client ID and the secret from the Dev Dashboard to `SHOPIFY_APPS`. Start the server again. If the store is not in your Shopify organization, also add the public IP address of your server to the IP allowlist of the app.
7. Install the app on your store from the Dev Dashboard, then open it. The page shows the domain of the connected store and the list **First steps**: the catalog, the theme, the shoppers, the first rule, and the optional count of the orders. The list does not come back after the necessary steps are complete. A person can close it before that, and it then stays closed for this person. Do this if you have your own storefront and no theme, because the server cannot see that step.

Did you make your app with an older version of Primrow? Do step 3 again, because the import needs the scope `read_publications`, the order of the collections needs the optional scope `write_products`, the count of the orders needs the optional scopes `write_pixels` and `read_customer_events`, and the catalog needs the webhooks for products and collections. Then do steps 4 and 5, and open the app on each store.

## Test on a development store

1. Do the steps in [Develop](https://github.com/umxr/primrow/blob/main/CONTRIBUTING.md#develop), but not `pnpm dev`.
2. Set `ENCRYPTION_KEY` in the `.env` file. Shopify CLI gives the client ID, the secret and the public address to the server, so `PUBLIC_URL` in the `.env` file has no effect here.
3. Run `shopify app dev`. If you cannot use the app in `shopify.app.toml`, make your own app first and add `--config <name>`. Enable bulk queries for the app, as in [Use your own app](#use-your-own-app).
4. Open the preview link and install the app. The page shows the domain of the connected store and the import of the catalog.

After a change to `apps/admin`, start `shopify app dev` again, because the server uses the built page.
