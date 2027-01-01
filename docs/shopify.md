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
- **Automated collections:** Shopify can move a product into or out of a collection when the product changes, for example when it gets a tag. Shopify sends no webhook for the collection then. We measured this on a small store in December 2026: the move usually came 32 to 46 seconds after the change, and one time after 6 seconds. Shopify gives no promise. So the server asks for the changed collections each 5 seconds, until 2 minutes after the last change of a product. It reads a collection again when its number of products is different. One question costs 24 points at most, for all products together.
  - When Shopify needs more than 2 minutes, the next comparison finds the move. It also finds a move after an import or a restart.
  - When equal numbers of products go in and out between two questions, the number does not change. Then only the comparison reads the collection. This is also true for a collection that has more than 25,000 products before and after the move.
  - When products move again and again, a collection waits between two reads: 1.4 seconds for each page of 250 products. The pages of the other collections that also changed count too, if they have the same number of pages or fewer. For example, one collection of 10,000 products waits 56 seconds. A collection of 250 products or less waits 5 minutes at most, and it never waits for one with more pages. Without other moves, the first read starts immediately.
  - A shop reads 3 collections at the same time at most, and all shops together 15 of the 20 items that the server reads at the same time. The other places are only for products, so slow collections do not stop them. When many shops have changed collections, the shop with the fewest active ones is next.
- **Comparison:** each 5 minutes, the server asks Shopify which items changed, and reads the items whose webhook got lost. It also compares the languages, markets, price lists and metafield definitions of the store. Shopify sends no webhook for these, so a difference starts a new import. The end of an import also looks for such a difference.
- **Large collections:** on Shopify, a change of one product also changes the time of each collection that contains it. The comparison always reads the collections of up to 250 products. The larger ones share 10 % of the queries of the store, so each one adds time for the others. When only the comparison finds it, a product that joins a collection with more than 25,000 products is in it after 20 to 45 minutes. With 10 such collections, this can take 4 hours. A change that the merchant makes to the collection itself comes with a webhook, and does not wait for this. But when 15 collections of all stores are read at the same time, it waits until one of them ends.
- **Fixed market prices:** Shopify also sends no webhook when a merchant changes a fixed price in a price list. Each comparison reads up to 12,500 of these prices, and the next one continues. In a store with 100,000 fixed prices, a change is thus in the catalog after about 45 minutes, and a change of more than 1,000 products after 80 minutes at most. A price that changes and goes back between two reads can stay wrong until the import of the next day.
- **Import of each day:** a full import also finds the items that a merchant deleted while the server got no webhooks. It also removes a product or a collection that changed to data that Primrow cannot save. When this happens to more than 1 % of the products or of the collections, and to more than one, the cause is probably a fault of Primrow. The import then fails and removes nothing, and the log has the IDs of the bad items that it found before it stopped. After a failed import, the next one starts one hour later. While the cause stays, each import fails: webhooks and comparisons still update the catalog, but a deleted item whose webhook got lost stays in it. The server also starts an import when more than 1,000 changes wait, because that is faster than to read them one by one.

## Use your own app

Shopify opens the app from the internet, so your server needs an HTTPS address. You also need [Shopify CLI](https://shopify.dev/docs/api/shopify-cli). In these steps, `my-shop` is a name that only you see, and `https://search.example.com` is the address of your server. It must be the same as `PUBLIC_URL` of the server, because the theme blocks use that address. It must have a domain name, because Shopify refuses an IP address.

**Is the app for a store of a different company?** Then make it in a [Partner organization](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method). The Dev Dashboard of a store has no card **Distribution**, and you cannot continue without it.

1. In the [Dev Dashboard](https://dev.shopify.com/dashboard), go to **Apps** and click **Create app**. Select **Start from Dev Dashboard**, give it a name, and click **Create**. If the dialog **Release version** opens, click **Release**. This first version is empty, and step 3 replaces it.
2. Open **Settings** of the app. Copy the **Client ID** from the card **Credentials**, and use it on your computer, in the root folder of your clone of Primrow:

   ```sh
   node scripts/shopify-app.ts my-shop CLIENT-ID https://search.example.com
   ```

   This writes `shopify.app.my-shop.toml` with the permissions and the webhooks that Primrow needs. It also tells Shopify that the theme blocks use your server, because [Shopify refuses an app that does not tell this](https://shopify.dev/docs/apps/build/security/storefront/declare-network-access). The merchant sees the `name` in this file, and you can change it. Do not change other parts, because the next update removes these changes. Git ignores the file, so keep a copy outside of the clone, or write it again with the same command.
3. On your computer, send the configuration, the theme blocks and the pixel to Shopify:

   ```sh
   shopify app deploy --config my-shop
   ```

4. In the Dev Dashboard, open your app, and go to **Settings** > **Access requests**. Next to **Bulk queries**, click **Enable bulk queries**. Shopify can ask you to verify your account first, for example with a passkey. Without this access, Shopify refuses the import. Shopify removes this access when the app makes no bulk query for 31 days.
5. Copy the client ID and the secret from the Dev Dashboard to `SHOPIFY_APPS`, and set `ENCRYPTION_KEY` if it is absent. For our AWS server, [one command on your computer](https://github.com/umxr/primrow/tree/main/infra/store#add-the-app-of-a-merchant) does this step and examines the result. For a different server, use this command on the server, in the folder of Primrow. `docker compose restart` is not sufficient, because it keeps the old settings.

   ```sh
   docker compose up --detach --wait
   ```

   Then examine the result from your computer:

   ```sh
   curl --silent --output /dev/null --write-out '%{http_code}\n' --request POST https://search.example.com/shopify/webhooks
   ```

   The answer `401` is correct: the server has an app, and refuses a message without the signature of Shopify. It does not show that the client ID and the secret are correct, or which app the server has. The answer `404` shows that the server has no app: look at `SHOPIFY_APPS`, and use the command above again.
6. Is the store not in your Shopify organization? Then do the steps in [Give the app to a store of a different company](#give-the-app-to-a-store-of-a-different-company) now. If it is in your organization, open the app in the Dev Dashboard and click **Install app**.
7. Open the app in the Shopify admin. The page shows the domain of the connected store and the list **First steps**: the catalog, the theme, the shoppers, the first rule, and the optional count of the orders. The list does not come back after the necessary steps are complete. A person can close it before that, and it then stays closed for this person. Do this if you have your own storefront and no theme, because the server cannot see that step.

**After an update of Primrow,** an app can need new permissions, webhooks or theme blocks. This command keeps the client ID, the name and the address, and brings the new permissions and webhooks. If you have no file, or made it with `shopify app config link`, write down the name of the app from the Dev Dashboard, and delete the old file. Then use the command of step 2, and write this name into the new file.

```sh
node scripts/shopify-app.ts my-shop
```

Then do steps 3 and 4 again, and open the app on each store.

## Give the app to a store of a different company

You can operate Primrow for other companies without the App Store. Shopify calls this **custom distribution**. Each company needs its own app, because such an app operates in one store, or in the stores of one Plus organization. One server can have the apps of many companies.

Do steps 1 to 5 of [Use your own app](#use-your-own-app) for each company. Then continue here:

1. **Find the address that Shopify sees.** On [our AWS server](https://github.com/umxr/primrow/tree/main/infra/store#add-the-app-of-a-merchant), `add-app.sh` shows this address, so leave this step out. On a different server, use this command in the folder of Primrow. Use it two times, and also after a restart of the server. The address must stay the same.

   ```sh
   docker compose exec server node -e 'fetch("https://checkip.amazonaws.com").then((answer) => answer.text()).then(console.log)'
   ```

2. **Permit only this address.** Since November 2026, Shopify does not install a new custom app in the store of a different company without [an IP allowlist](https://shopify.dev/docs/apps/build/dev-dashboard/ip-allowlist). In the Dev Dashboard, open **Settings** of your organization, and then **Network policies**. The card **IP allowlist** in the settings of the app also goes there. Create a policy, select **Allow some external requests**, add a rule with the address, and add the app under **Assigned apps**. Set **Enforcement** to **Enforced**, and save. A new policy is **Not enforced** at first, and then it protects nothing. Shopify needs up to 30 minutes for the change. An app has one policy, but one policy can have many apps. So use one policy for all your apps on this server. From 1 January 2027, one older app without a policy stops the installation of all your apps in stores of other companies. [The same rule](https://shopify.dev/docs/apps/build/security/storefront/declare-network-access) applies to an app that does not tell its server. So also give the policy to your older apps, and update and deploy them.
3. **Select the distribution.** On the **Home** page of the app, find the card **Distribution**, and click **Select distribution method**. Select custom distribution. You cannot change this later for this app.
4. **Make the link.** The page for the link opens in the Partner Dashboard. To open it later, click **Manage custom install link** in the card **Distribution**. Write the `myshopify.com` domain of the store, and compare it with the domain that the owner of the store gave you. **You cannot change the store later,** so a wrong domain needs a new app. Is the store not in a Plus organization? Then clear the box **Allow multi-store install for one Plus organization**, which is on at first. Click **Generate link**, and send the link to the owner of the store.
5. The owner opens the link and installs the app. Then the app shows the import and the list **First steps**.

We tested the installation from such a link on 30 December 2026, with a development store in the organization of the app. The products were in Primrow approximately 1 minute later. We did not test it with a store of a different company yet.

### When a store leaves

The merchant first [turns Primrow off in the theme](app.md#turn-primrow-off-in-your-theme), and then uninstalls the app. They must show the product list of the theme again, hide the blocks of Primrow, and give the old order back to each collection that Primrow sorts. Without the product list, the search page and the collection pages can stay empty after the uninstall. After these steps, the theme shows the products of Shopify.

The server deletes the data of the store itself, 7 days after Shopify told it about the uninstall. Shopify can tell it again 48 hours after the uninstall, with the webhook `shop/redact`. This does not start the 7 days again. A message can be old. So the server first asks Shopify if the app is installed, and changes nothing while Shopify accepts the access of the app. When it has no access that it can use, it cannot ask, and the app counts as uninstalled. It ignores the webhook `app/uninstalled` when the uninstall is more than 2 minutes older than the access. The [documentation of Shopify](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance) tells about this webhook only for apps from the App Store, and gives 30 days for the deletion. We did not test it with such an app.

- When the 7 days start, the log has the ID of the store and the time of the deletion. You can [stop a wrong deletion](self-hosting.md#delete-the-store-of-a-merchant-who-left).
- A merchant who opens the app, or a different app of yours, before the deletion keeps all data.
- **A different app counts only after Shopify confirms it for this store.** If Shopify refuses it, the opening changes nothing. If Shopify gives no answer, the server deletes the data 14 days after the uninstall in place of 7, so the merchant has time to open the app again. A later refusal does not make this time shorter.
- For an app that Shopify confirmed before, an opening after the uninstall also stops the deletion when Shopify refuses the connection at that time. There is one exception: Shopify sends `shop/redact` more than 6 hours late, and refuses the connection or the question of the server if the app is installed. The server can then take this message for a new uninstall, also when the merchant already uses the app again. The access of the people then ends until the merchant opens the app. You see the store as `app removed`, and have 7 days to stop the deletion.
- When Shopify sends only `shop/redact`, and the merchant left in the first 6 hours after they opened the app, the server does not know that they left. The store then has the state `no access`, and [you decide](self-hosting.md#see-which-store-has-a-problem). If Shopify closed the shop, the store can have a late comparison and not `no access`. [The guide](self-hosting.md#delete-the-store-of-a-merchant-who-left) also tells what to do then.
- **Do merchants [pay in Shopify](self-hosting.md#let-merchants-pay-in-shopify)?** Then a new installation of the paid app starts without the 14 days: without a plan and without a different app of yours, the search stops at the first answer of Shopify.
- A store with two of your apps keeps its data until 7 days after the last uninstall. So you can [move a store to a different app](#move-a-store-to-a-different-app).
- A store that only lost its access to Shopify also keeps its data. [The log names it](self-hosting.md#watch-it).
- **The uninstall of the last app ends the access of the people.** Their sessions outside of Shopify and all secret keys get status 403, and Primrow sends no email for the sign-in to this store. The search with a public key and the events operate until the deletion, because the theme can still have the blocks of Primrow. But a search that [stopped without a plan](self-hosting.md#a-store-without-a-plan-in-shopify) stays stopped. The messages to [the webhooks of the merchant](rules.md#get-a-message-for-each-publication) wait. A merchant who opens an app again gets the people, the roles and the keys back in some seconds, but only after Shopify confirms the app.
- **If all messages of Shopify about the uninstall get lost,** the server does not know that the merchant left, so the access of the people and the secret keys stays. The store gets the state `no access`. Ask the merchant. If they left, [delete the store](self-hosting.md#delete-the-store-of-a-merchant-who-left): this ends the access at once.

Keep the app in `SHOPIFY_APPS` until the data is gone. Without it, the server accepts no message about the uninstall, and does not see a merchant who comes back. This command shows the stores that still have data:

```sh
docker compose exec postgres psql -U primrow -c 'select domain from shopify_shop'
```

Then remove the app from `SHOPIFY_APPS`, and start the server again.

## Move a store to a different app

A store can change from one of your apps to a different one on the same server, for example from your own app to an app of the App Store. The two apps use the same data: the rules, the filters, the people, the keys and the reports stay, and the public key of the theme does not change. The search operates during the full move.

**Do not uninstall the old app first.** Its blocks leave the theme together with it, and shoppers can then see pages without products.

1. Prepare the new app, as in steps 1 to 5 of [Use your own app](#use-your-own-app). It needs its theme blocks, its pixel and **Bulk queries**. Keep the old app in `SHOPIFY_APPS`.
2. Install the new app on the store and open it. It imports the catalog again. Does the new app have [paid plans in Shopify](self-hosting.md#a-store-without-a-plan-in-shopify)? Then select a plan in the next 14 days, because the search stops after them. From now on, use only the new app, and do not open the old one. If the import fails, correct the cause and open the new app again. Or uninstall the new app and open the old one: the old app then does the work again, and a stop without a plan ends. Keep the new app in `SHOPIFY_APPS` for some days after that, so that the server accepts the message about its uninstall.
3. Wait approximately 5 minutes after the end of the import. The server then gives the address and the key to the blocks of the new app. Open **Primrow in your Shopify theme** in the new app, and continue only when it shows **connected**.
4. In the Shopify admin, open **Online Store** > **Themes**, and click **Edit theme**. On the search page, add the block **Products and filters** of the new app. The app tells you not to add the products again when the theme had Primrow before. This is not for a move, because the old block belongs to the old app. The new block has the usual settings, so set the same number of products and the same options as in the old block. Then remove the old block. Look at the page. You must see one list of products. Click **Save**.
5. Do step 4 for each template for collections that has Primrow.
6. Open **App embeds**. Turn on the search suggestions of the new app and set their options again. Turn off those of the old app, and click **Save**.
7. **Does Primrow count your orders?** In the new app, open **Reports** and click **Count the cart and the orders**. Shopify asks for the permission again, because it belongs to one app. The server then ends the count in the old app, so that no order counts two times. If you do not do this step, the count stops when you uninstall the old app. Until this step, the two apps show the count as **off**, also while the old app counts. To stop it, start it in the new app first, and then click **Stop the count**.
8. **Does Primrow write the order of a collection to your theme?** In the new app, select one of these collections, open **Order in your Shopify theme**, and click **Give the permission**. This is sufficient for all collections. Until then, the last order stays in Shopify, but it does not follow your changes. You do not have to give the old order back.
9. Open the search page and a collection page of your shop, and search for a product. Then uninstall the old app.
10. In the theme editor, look at each template that had Primrow again. The uninstall removes the blocks of the old app. So a template that you forgot in step 5 has no products now: add the new block there.

Keep the old app in `SHOPIFY_APPS` for some days after that, so that the server accepts the messages of Shopify about the uninstall. They do not delete the store, because it has the new app.

**Did you remove the old app from `SHOPIFY_APPS` too early?** Then **Stop the count** tells that Primrow has no access to one app, also after the merchant removed that app. Put the old app back into `SHOPIFY_APPS`, and start the server again. In the new app, click **Count the cart and the orders**, and then **Stop the count**.

We tested this move with a copy of the functions of Shopify, but not with a real store yet.

## Test on a development store

1. Do the steps in [Develop](https://github.com/umxr/primrow/blob/main/CONTRIBUTING.md#develop), but not `bun run dev`.
2. Set `ENCRYPTION_KEY` in the `.env` file. Shopify CLI gives the client ID, the secret and the public address to the server, so `PUBLIC_URL` in the `.env` file has no effect here.
3. Run `shopify app dev`. If you cannot use the app in `shopify.app.toml`, do steps 1, 2 and 4 of [Use your own app](#use-your-own-app) first, with the address `https://example.com`. In the new file, set `automatically_update_urls_on_dev = true`, so that Shopify CLI gives your computer to the app. Then add `--config <name>`.
4. Open the preview link and install the app. The page shows the domain of the connected store and the import of the catalog.

After a change to `apps/admin`, start `shopify app dev` again, because the server uses the built page.
