# Run Primrow on your own server

This guide goes from an empty server to a storefront that searches with Primrow. It uses Docker Compose on one Linux server.

**Primrow is in early development.** `main` can change each day. Try it with a development store before you use it in a real one.

## 1. What you need

- **A Linux server with 4 GB of memory** for a small catalog. The system uses 1.3 GB of it with 110 products, most of it for the search engine. The build of the image needs more for a short time.
- **[Docker](https://docs.docker.com/engine/install/) 28 or later** with Docker Compose, and `git`. With an older Docker, other computers in the same local network can possibly reach Primrow without the proxy.
- **A domain**, such as `search.example.com`, whose DNS record goes to the server. Shopify and the browsers of your shoppers need an HTTPS address.

## 2. Get the code and write the settings

```sh
git clone https://github.com/umxr/primrow.git &&
  cd primrow &&
  password="$(openssl rand -hex 24)" &&
  printf 'POSTGRES_PASSWORD=%s\nPUBLIC_URL=%s\nTRUSTED_PROXIES=1\n' \
    "$password" https://search.example.com > .env &&
  chmod 600 .env
```

Write your own domain into `PUBLIC_URL`.

| Setting             | Function                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD` | The password of the database. PostgreSQL reads it only at the first start. Do not change it later, because the server then cannot connect |
| `PUBLIC_URL`        | The address that shoppers, merchants and Shopify use                                                                                      |
| `TRUSTED_PROXIES`   | The number of proxies in front of Primrow. The proxy of step 4 is one                                                                     |

`.env.example` has the other settings.

## 3. Start it

```sh
docker compose up --build --detach --wait
curl http://127.0.0.1:3000/readyz
```

The first start needs some minutes. The answer is `{"ready":true,"dependencies":{"database":"up","search":"up"}}`.

Primrow listens only on `127.0.0.1`. PostgreSQL and OpenSearch have no port outside of Docker, and OpenSearch asks for no password. Do not give them a public port.

## 4. Give it an HTTPS address

A proxy receives the requests of the internet and sends them to Primrow. [Caddy](https://caddyserver.com/docs/install) gets the certificate itself. Install it on the server, and open the ports 80 and 443 for the internet. Caddy needs them for the certificate. Write this into `/etc/caddy/Caddyfile`:

```
search.example.com {
	header Strict-Transport-Security max-age=31536000
	reverse_proxy 127.0.0.1:3000
}
```

With the `header` line, a browser that opened this address one time uses only HTTPS for it, for one year.

Then load it with `sudo systemctl reload caddy`, and open `https://search.example.com/readyz` in a browser.

With a different proxy, do these two things:

- Add the address of the client at the end of the header `X-Forwarded-For`. Primrow uses it to limit each shopper. See [Tell the server about your proxy](#tell-the-server-about-your-proxy).
- Send all paths to Primrow, and do not keep the answers in a cache.

Is there a CDN in front of your proxy? Then do these three things:

1. Set `TRUSTED_PROXIES=2`, and start Primrow again as in step 3.
2. Let only the CDN connect to your proxy.
3. Make the proxy keep the header `X-Forwarded-For` of the CDN. Caddy removes it by default, and all shoppers then share one limit. Write the addresses that your CDN publishes at the top of the `Caddyfile`:

   ```
   {
   	servers {
   		trusted_proxies static 192.0.2.0/24 2001:db8::/32
   	}
   }
   ```

Then load the `Caddyfile` again with `sudo systemctl reload caddy`. We did not test this part with a real CDN.

## 5. Connect your store

- **With Shopify:** make your own app, as in [Use your own app](shopify.md#use-your-own-app). Then add the client ID and the secret of the app to the settings, together with a new key:

  ```sh
  key="$(openssl rand -base64 32)" &&
    printf 'SHOPIFY_APPS=%s\nENCRYPTION_KEY=%s\n' clientId:secret "$key" >> .env &&
    docker compose up --detach --wait
  ```

  Do this one time only, because it makes a new key each time. To correct a value later, edit `.env`. The key encrypts the tokens of the shops and the secrets of the webhooks. **Keep a copy of it in a different place,** and do not change it. After the installation of the app, the page in the Shopify admin shows the import of the catalog. Then [show the products in your theme](theme.md#show-the-products-in-your-theme), or use [the API](api.md) in your own storefront.
- **Without Shopify:** there is no import for a different platform yet. To try Primrow, fill it with the [demo store](https://github.com/umxr/primrow/blob/main/apps/demo/README.md).

## 6. Save your data

All data that cannot come back is in PostgreSQL: the rules, the keys, the people, the reports and the access to the shops. This command saves it in the folder `~/primrow-copies`, and keeps the newest 14 copies:

```sh
scripts/server.sh copy
```

It examines each new copy. When it fails, it keeps the older copies and gives an error. For a copy each night, open the list of cron with `crontab -e`, and add this line with the folder of your clone:

```
0 3 * * * ~/primrow/scripts/server.sh copy
```

Look after the first night if there is a new `.dump` file.

- **Keep the copies on a different computer too.** A broken server also loses its copies. `PRIMROW_COPIES` gives a different folder.
- **Keep the `ENCRYPTION_KEY` too.** Without it, the search operates after you go back to a copy, but each merchant must open the app again and make new webhooks.
- **Protect the copies.** They contain the names and email addresses of the people who use Primrow, and the texts that shoppers searched.

OpenSearch needs no copy, because the server makes the indexes again.

To go back to a copy, run this command:

```sh
scripts/server.sh restore ~/primrow-copies/2027-01-31-030000.dump
```

It replaces the present database, and saves it as a new copy first. If it cannot save it, the present database stays in PostgreSQL with the name `primrow_replaced`. The next `restore` and `update` then stop until you delete this database. Save it first:

```sh
(umask 077 && docker compose exec -T postgres pg_dump -U primrow --format=custom primrow_replaced > ~/replaced.dump) &&
  docker compose exec postgres dropdb -U primrow primrow_replaced
```

It refuses a copy from a newer version of Primrow, because an older version does not know its tables. Update first.

The search has no results until the server has made the indexes again. On a new server, do the steps 2 and 3 first, and write the old `SHOPIFY_APPS` and `ENCRYPTION_KEY` into `.env`.

**An older copy also brings back what somebody deleted after it:** people and their sessions, roles, keys and webhooks, and the stores of merchants who left, as the next part tells. The server keeps no list of these changes. So tell the owner of each store the time of the copy, and ask them to look at [the people](people.md), the keys and the webhooks immediately.

**After you go back to older data,** the server does not know which merchants removed the app, or came back, since then. So it does not count an uninstall that is in the copy, and each store stays. `scripts/server.sh back` has the same effect. The server also does not delete the store of a merchant who left before it had this function. When the server finds that such a store has no access, this command shows it as a problem with `no access`, with its ID and its shop:

```sh
scripts/server.sh stores
```

Ask each of these merchants. A merchant who still uses Primrow opens the app again. The data of a merchant who left stays until you delete the store. Shopify gives 30 days from the uninstall, so do not wait too long.

**The access of the people and of the secret keys follows the copy.** For each store, there are three cases:

- **The merchant left before the copy:** the access stays closed. If this merchant came back after the copy, they must open the app one time. Until then, all requests with a secret key get status 403.
- **The merchant left after the copy:** the copy does not know it, so the sessions and the secret keys operate again. They stop when Shopify sends a message about the uninstall again. If no message comes, the store gets the state `no access`, because Shopify refuses its old tokens, but the access stays. Ask the merchant of each store with this state. If the merchant left, [use the command below](#delete-the-store-of-a-merchant-who-left) at once, because it also ends the access.
- **The merchant still uses the app:** nothing changes.

**In the first days after that, ask the merchant of each store that gets `app removed`** if they still use Primrow. The server then plans to delete the store after 7 days, and it can be wrong in two cases:

- **The copy does not know an app.** The merchant changed to a second app of yours after the copy, and then removed the first one. The server knows only the first app, so it thinks that the merchant left. This can also occur later, until the merchant opens the second app one time.
- **A message comes late.** The merchant removed the app and came back before you went back to the copy. Shopify then sends `shop/redact` more than 6 hours late. This message does not tell the time of the uninstall, so the server can take it for a new one.

A merchant who still uses Primrow opens the app, and this stops the deletion. You can also [stop it yourself](#delete-the-store-of-a-merchant-who-left). [A message](#see-which-store-has-a-problem) tells you about each such store.

**Is the store already deleted?** Its data is only in a copy from before the deletion. `scripts/server.sh restore` brings back this copy, but for all stores: each other store also loses its rules, people and reports since then. If the merchant accepts a new start, they open the app, and the server imports the catalog again.

### Delete the store of a merchant who left

Ask the merchant first, and let the server run for one hour. Then find the store in the table of `scripts/server.sh stores`, and compare its ID and its domain with the shop of this merchant. Use this command with the ID. The server deletes the store 7 days later, if the merchant does not open the app before that. It is 14 days if the merchant also opened [a different app of yours](shopify.md#when-a-store-leaves) and Shopify gave no answer. The log has the correct time.

```sh
docker compose exec postgres psql -U primrow -c "update shopify_installation set tokens = null, access_expires_at = null, opened_at = null, removed_at = now() where shop = (select domain from shopify_shop where store_id = 'ID-OF-THE-STORE' and not exists (select from shopify_installation where shop = domain and access_expires_at > now() - interval '2 days')) and (access_expires_at is null or access_expires_at <= now() - interval '2 days')"
```

The answer `UPDATE 0` means that nothing changed. The command does nothing when an app of the store had access to Shopify in the last 2 days, because a store in use gets new access each hour. It cannot protect a store that had no access in these 2 days, so a wrong ID can still delete such a store.

**The command also ends the access at once.** The sessions of the people outside of Shopify and all secret keys get status 403, so a storefront that uses a secret key stops. With a wrong ID, this occurs to a different merchant. Only an opening of the app that Shopify confirms gives the access back.

Each hour, the log then has the ID of the store and the time of the deletion. Older copies still have the data of the store.

**Did Shopify close or freeze the shop?** Shopify can then refuse each question, also the one about the access. The store does not get `no access`, but has the problem that Primrow cannot compare it with Shopify. If the merchant left, use the same command 2 days after the last comparison. Do other stores have the same problem? Then the cause is probably your server and not the shop, so do not use the command.

**Does the command answer `UPDATE 0` for a closed shop?** Shopify can continue to give access to a closed shop that still has the app. Then use this second command, with the ID and the domain of the shop from the table of `scripts/server.sh stores`.

**The second command does not protect a store in use.** Use it only after the merchant confirmed in writing that this shop is closed, and only after the first command answered `UPDATE 0`:

```sh
docker compose exec postgres psql -U primrow -c "update shopify_installation set tokens = null, access_expires_at = null, opened_at = null, removed_at = now() where shop = (select domain from shopify_shop where store_id = 'ID-OF-THE-STORE' and domain = 'DOMAIN-OF-THE-SHOP')"
```

If the ID and the domain are not from the same store, the answer is `UPDATE 0`, and nothing changes. After that, look at the table again. The store must have `app removed`. If it does not, the server got new access at the same moment, so use the command again.

**Did somebody delete rows of `shopify_installation` by hand?** Without such a row, a store has the state `no access`, and both commands answer `UPDATE 0`. The server then keeps the store and its data without an end. When the merchant opens the app and Shopify confirms it, the store operates again as usual.

**To stop a deletion,** use this command before the time in the log. The server then keeps the store until a merchant removes the app again, or until you delete the store with a command above. After an uninstall and after a command above, this does not give the access back to the people and the secret keys. For that, the merchant must open the app, and Shopify must confirm it. This is also necessary when a closed shop opens again.

```sh
docker compose exec postgres psql -U primrow -c "update shopify_installation set opened_at = now() from shopify_shop where shop = domain and store_id = 'ID-OF-THE-STORE'"
```

Try the way back one time before you need it.

## Update

```sh
scripts/server.sh update
```

Does your clone not have this file? Then run `git pull` first.

This command gets the newest version, saves your data and starts the new version. The old version answers while the new one is built. Then the search does not answer until the copy is complete and the server has started. When the new version needs a new form of the index, a store has no search until its new index is ready. A theme shows the products of Shopify in that time.

When the new version does not start in 10 minutes, the command brings back the old version and the data from before the update. The search then has no results until the server has made the indexes again. Changes that people made while the new version started are then only in the newest copy, or in `primrow_replaced` if the script cannot save them. It stops before it changes something when the new version has a different PostgreSQL, because that needs more work.

The disk needs space for the database three more times: one for the copy, one for the way back, and one for the changes from the time of the start.

- **Did the update change `shopify.app.toml` or `extensions`?** Then also do [the steps after an update](shopify.md#use-your-own-app).
- **Did the connection to your server close during an update?** Run the command again. If the new version started, it stays. If the script cannot know which data is correct, it keeps both and tells you. Then select one of these commands:
  - `scripts/server.sh back` brings back the old version and its data from before the update. It saves the present data first.
  - `scripts/server.sh keep` keeps the present version and the present data.
- **Do you want an older version again, although the new one started?** Write its ID at the end of the command, and then immediately [go back to the copy](#6-save-your-data) that the bad update made. Look at a shop only after that, because the old version first uses the present data. For example, it ignores a new type of rule, so shoppers can see products that the rule hides. The changes since the bad update get lost.
  - `git reflog --date=iso` shows the ID and the time of each update, the newest first. The line below the bad update has the ID of the old version.
  - The correct copy is the first one after the time of the bad update, because the script builds the new version before it saves the data. The newest copy is not correct, because each `update` makes one.
  - The server keeps only 14 copies, so do not wait for weeks.
- **Is the disk almost full?** `docker image prune` removes the images of old versions.

## Watch it

- `/readyz` gives the status 200 when the database and the search engine operate, and 503 when one of them does not. Let a monitor read it.
- `scripts/server.sh stores` shows [the state of each store](#see-which-store-has-a-problem).
- `docker compose logs --since 1h server` shows the log. It has only IDs, counts and error messages.
- `docker stats` shows the memory. When the search engine has too little, its container starts again and again, or searches fail. Give it more with `OPENSEARCH_HEAP=1g` in `.env`. The container needs approximately 2 times this value.
- Docker writes the logs without a limit by default. Set [a maximum size](https://docs.docker.com/engine/logging/drivers/json-file/) before the first start. It applies only to new containers.

### See which store has a problem

```sh
scripts/server.sh stores
```

This command shows one line for each store. The stores with a problem are first, and below the table you find each problem and the first thing to do. A monitor can use the exit code: 0 means that all stores are good, 1 that a store has a problem, and 2 that nobody can know it, for example because the server does not run.

| Column          | Meaning                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `IMPORT`        | The last import of the catalog. `failed` also gives the reason                                                                                                                                                                 |
| `OLDEST CHANGE` | How long the oldest change waits that shoppers do not see yet. `-` means that no change waits                                                                                                                                  |
| `COMPARED`      | The time since the last full comparison with Shopify, with the prices. There is one every 5 minutes                                                                                                                            |
| `INDEX`         | `ready` is correct. Without a `ready` index, the search of the store does not operate                                                                                                                                          |
| `PLAN`          | Only when a store has [a plan](#give-a-store-a-plan): how much of it the store uses. `none (stopped)` and `none (stops 2040-01-11)` are for a store that [pays in Shopify and has no plan](#a-store-without-a-plan-in-shopify) |

A store has a problem in these cases:

- The import failed, failed 10 times without progress, or is more than 1 hour late.
- Shopify does not accept the access of the app now, but sent no message about an uninstall.
- Primrow could not read a change of a product for 10 minutes, or a change of a collection for 1 hour after its turn. Later changes of the same item do not start this time again. Large collections can wait some hours for their turn, and this is correct.
- The server could not compare the store with Shopify for 30 minutes. Search the ID of the store in the log, which usually has the reason.
- The store reached [its maximum number of events](#limit-the-events) today or yesterday, so its reports are not complete. The search operates.
- The server did not count the new events of a store for 1 hour, so its reports are old. Search the ID of the store in the log, which has the reason every 10 minutes. The next count that is good has all these events.
- The server did not delete a store with `app removed` one day after its time. Search the ID of the store in the log, which has the reason each hour. Shopify gives 30 days after the uninstall.
- You [stopped Primrow for this store](#stop-primrow-for-one-shop).
- The search index is absent, damaged or from a different version. While the server makes new indexes after an update, a store can wait up to 1 hour.

After a long stop of Shopify, a large collection can have late changes for some hours, although nothing is wrong.

These stores are good: a new store whose first import runs, a store without the Online Store channel, and a store that waits for its deletion after its merchant removed the app. The merchant sees the missing channel in the app.

**When a store lost its app,** use this command together with the log:

- `app removed`: the server deletes the store [7 days after the uninstall, or 14 days in one case](shopify.md#when-a-store-leaves). In the first days after you [went back to older data](#6-save-your-data), ask the merchant if they still use Primrow, because the server can be wrong. At all other times, you need to do nothing. This command does not show the time of the deletion, but the message below and the log have it, with the ID of the store. The log also tells when the store is deleted.
- `no access`: the server does not delete this store by itself, because it does not know if the merchant left. This is also the state of a merchant who left before you [went back to older data](#6-save-your-data). The log names the store each hour. Ask the merchant to open the app again. If the merchant left, [delete the store](#delete-the-store-of-a-merchant-who-left). Its state is then `app removed`. Shopify gives 30 days after the uninstall, so do not wait too long.

**To get a message about each new problem,** open the list of cron with `crontab -e`, and add this line with the folder of your clone:

```
*/5 * * * * ~/primrow/scripts/server.sh watch
```

It writes a text only when a store has the same problem for 5 minutes or different ones for 15 minutes, when a store is good again for 10 minutes, or when the check itself fails. It also writes one text when a store gets `app removed`, with the time of the deletion. It writes one more when this time becomes later, or one day or more earlier. While an import runs, nobody can see if a failed import, late changes or a late comparison is corrected, so such a problem before the import and after it counts as one. After a stop of the server, late work gets 15 minutes more. Cron sends the text to you by email, if your server can send email. The text has the IDs of the stores, but no names. The table of `stores` has the domains of the shops, so do not send it to other people.

**Is an index damaged?** Start the search engine again with `docker compose restart opensearch`. If the index stays damaged, delete it with the ID of the store. The server then makes a new one from the database:

```sh
docker compose exec opensearch curl -X DELETE "http://127.0.0.1:9200/primrow-ID-OF-THE-STORE-*"
```

### Give a store a plan

Do you operate Primrow for other shops, and did you agree a maximum with each merchant? Then tell the server the name of the plan, the number of products, and the number of searches for each month:

```sh
scripts/server.sh set-plan ID-OF-THE-STORE Small 2000 10000
```

- **Nothing stops:** a store above its plan keeps its search, and so does a store to which you gave no plan. Primrow itself takes no payment. It changes a plan only for a merchant who [pays in Shopify](#let-merchants-pay-in-shopify).
- **The merchant** sees the plan at the end of **Reports**. When the store has 80% of a maximum, the app shows a note above all views, and tells the merchant to ask you for a larger plan.
- **You** see the column `PLAN` in the table of `stores`. It has the number that is nearer to its maximum: `Small 85%` can be 1,700 products or 8,500 searches in this month. More than 100% is above the plan. This is not a problem of the store, so the regular check sends no message.
- **What counts:** [the search pages of a month in UTC](reports.md#see-how-much-your-store-uses-primrow), and all products, also the ones that shoppers cannot see. A search by a program with the public key counts too, so look at the reports together with the merchant before you ask for more money.

Write the command again to change the plan. Without a plan, a store has no maximum:

```sh
scripts/server.sh remove-plan ID-OF-THE-STORE
```

### Let merchants pay in Shopify

**Most servers do not need this part.** It is only for a company that has its own public app in the Shopify App Store, with paid plans in Shopify App Pricing. Shopify then shows the plans, takes the payment and counts the trial. Primrow only asks Shopify which plan a store has.

Write these four settings into `.env`, and start Primrow again as in step 3. Set all of them or none:

| Setting                 | Value                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SHOPIFY_PAID_APP`      | The client ID of the public app. [`SHOPIFY_APPS`](shopify.md) must also have this app                                                                                                                              |
| `SHOPIFY_PARTNER_ID`    | The number of your Partner organization                                                                                                                                                                            |
| `SHOPIFY_PARTNER_TOKEN` | The access token of a client of the Partner API with the permission **Manage apps**. It can read data of your full organization, so keep it secret                                                                 |
| `SHOPIFY_PLANS`         | `handle:name:products:searches` for each plan, with a comma between two plans. For example `small:Small:1000:5000,large:Large:20000:100000`. The handle is the one in Shopify, and the searches are for each month |

- **The merchant** sees the plan at the end of **Reports**, and a link to the page of Shopify with all plans. A note above all views tells when the store has no plan, when the plan is cancelled, and when the store has 80% of a maximum.
- **A store above its plan** keeps its search.
- **A store without a plan** gets no search for its shoppers. [The next part](#a-store-without-a-plan-in-shopify) tells when.
- **Primrow asks Shopify** each time a person opens the app, each 6 hours, and at the end of a trial or a cycle. When Shopify gives no correct answer, the last plan stays.
- **A plan that is not in `SHOPIFY_PLANS`** has no maximum. The log of the server tells its handle. After a change of this setting, a store gets its new maximums when a person opens the app, or after 6 hours at most.
- **A store with the paid app** gets its maximums only from Shopify. The first correct answer of Shopify replaces a plan that you gave with `set-plan`.
- **When the merchant removes the paid app,** the maximums from Shopify go away, but [a stop without a plan stays](#a-store-without-a-plan-in-shopify). If the store continues with a different app, use `set-plan` again. A store that never had the paid app keeps the plan that you gave.

#### A store without a plan in Shopify

This is only for a store with the paid app. Without a plan, its shoppers get no products from Primrow, so the theme shows the products of Shopify. The merchant can do all work in the app, such as the import, the rules, the filters and the previews. A secret key gets no previews during the stop. A note above all views has the link to the plans.

| Store                                                                 | When its search stops                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A new store                                                           | Immediately, until the merchant selects a plan                      |
| A store that had a plan                                               | 14 days after Shopify tells that it has no plan                     |
| A store that also has a different app of yours at the first answer    | 14 days after this answer, because its shoppers use Primrow already |
| A store that installs the app again, has no plan and no different app | Immediately, also when it had a plan before                         |
| A store that had this app before you wrote the settings               | At the first answer, when it has no plan and no different app       |

- **Do stores already use the app when you write the settings, or change `SHOPIFY_PAID_APP` to it?** The server asks Shopify about these stores after the start. A store that has no different app then gets no 14 days, so its merchant must select a plan before that.
- **Only a correct answer of Shopify stops a search.** At the end of the 14 days, Primrow asks again. When Shopify gives an error or no answer, the search continues, and Primrow asks again after 5 minutes. A search that is stopped also stays stopped during an error.
- **A new plan starts the search again** some seconds after the merchant comes back to the app. Sometimes Shopify tells the plan later. So Primrow asks one more time 5 minutes after the opening, and then each 6 hours.
- **The effect** is the same as [your stop of one shop](#stop-primrow-for-one-shop), also for the orders that Primrow writes to a theme. But the two stops are separate: `start-store` does not replace a plan, and a plan does not end your stop.
- **It is not a problem of the store,** so the regular check sends no message. The column `PLAN` in the table of `stores` shows it. But it does not show a stop that stays after an uninstall, until Shopify answers about the new installation.
- **The stop stays after an uninstall** of the paid app. After a new installation, it stays until Shopify tells a plan. While Shopify gives no answer, the app tells the merchant that Primrow is stopped and waits for this answer.
- **Does the store continue with a different app of yours?** Then the stop ends when the merchant removes the paid app. If the different app gets its access after that, the stop ends after approximately one minute at most. Until then, the different app does not tell about the stop. While the store has both apps and no plan, the stop stays.
- **Did you start the server without the four settings, or with a different `SHOPIFY_PAID_APP`?** Without them, each stop without a plan ends. When only one server runs, this takes some seconds. When an older server with the old settings still runs, it can stop a search again. The stop then ends approximately one minute at most after the end of the older server. With a different app in the setting, this is so for each store that still has one of your other apps.

**Does the shop use its own storefront, without the blocks of a theme?** It needs its own products for the time without a plan.

## Tell the server about your proxy

All shoppers of a storefront use the same public key. Only their addresses tell the server who sends many searches. A proxy, such as a load balancer or a CDN, hides these addresses, so set `TRUSTED_PROXIES` to the number of proxies in front of the server:

- `0`: shoppers connect directly to the server.
- `1` or more: each proxy must add the address of its client at the end of the header `X-Forwarded-For`. Make sure that all requests come through the proxies. A person who goes around them can write a false address.
- Not set: all shoppers of a store are one client. One of them can then use the limits of the others of the same store. The shoppers of other stores have their own limits. The server also cannot limit an address that sends many wrong keys, wrong sessions or false webhooks. When a request with `X-Forwarded-For` arrives, the server tells it one time in its log. With [the sign-in by email](people.md#sign-in-without-shopify), the server does not start until you set the number.

A number that is too low makes all shoppers one client with a small limit. After a restart, one client can then also stop the keys and the sessions that the server does not know again yet. It can also stop the webhooks of a shop that has no installation. For a shop that uses Primrow, the limit for false webhooks does not refuse the correct ones. The server keeps an address only in memory. It does this while it counts the searches of the last 2 seconds, and the wrong keys, the wrong sessions and the false webhooks of the last 10 seconds, and for up to 24 hours after an [event](reports.md#tell-primrow-what-the-shoppers-do). The next request of the same type removes the older addresses. The server does not write them to its log or its database.

## Limit the events

All people can see the public key of a storefront, so they can also send false events. The server thus keeps 200,000 events at most for each store and day in UTC. A shop with 50,000 visits each day needs approximately 50,000 events.

The server keeps an event for 90 days, and 20 million events at most for all stores together. Above this number, it deletes the oldest days of the store with the most events first. So the false events of one store do not remove the events of the others. The reports lose nothing, because they have their own numbers, and the server deletes no event that a report still needs. It does this at its start and then each hour.

In our measurement, a usual event needs approximately 300 bytes with its indexes, and one with the longest possible text 1.1 KB. The maximum of 20 million events thus needs approximately 6 GB of the disk for usual events, and 22 GB for the longest ones. [The 14 copies](#6-save-your-data) on the same disk need approximately 15 GB more for usual events, and 165 GB more for the longest ones when all are different.

The numbers of the reports need more space, and this maximum does not limit them. Each different text of a day and a market makes one line: approximately 200 bytes for a usual text, and 2.6 KB for the longest one. Most searches repeat a text and make no new line. The server keeps [a maximum of lines for each store](reports.md#see-what-the-shoppers-search). A store that reaches its maximum number of events on each day, always with a different text, thus needs up to 0.9 GB in 25 months for usual texts, and 12 GB for the longest ones.

For a smaller disk, write a smaller number into `.env`, and start Primrow again as in step 3:

```
MAX_KEPT_EVENTS=5000000
```

10000 is the smallest possible number. A smaller number does not make the files of the database smaller, but new events use the free space in them. So select it before the disk is full. The reports always need the events of the last 2 to 3 days. When these are more than the maximum, the server keeps them, and tells it in its log.

When a store has more real events on one day, increase the number for each store and day:

```
MAX_EVENTS_PER_DAY=500000
```

1000 is the smallest possible number. With a larger number, the reports also keep [more lines](reports.md#see-what-the-shoppers-search), and need more space. With a smaller number, they keep fewer lines: at the next start, the server removes the least used texts of a store above the new maximum, and they do not come back. The totals stay.

One address can use only a part of the number. With IPv6, all networks of one customer (a `/48`) share this part. Many addresses together can still use the full number. For this limit, the server must know the addresses, so [tell it about your proxy](#tell-the-server-about-your-proxy). With a number that is too low, many shoppers share one part, and the reports miss the events above it without a sign. Without `TRUSTED_PROXIES`, one person can use the full number of a store. The searches of the store continue, but its reports miss the other events of that day.

## When a shop has a fault

First make the shop good again, then look for the cause. Wrong prices are wrong products too.

| What shoppers see                                   | What to do                                                                                            | Who          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------ |
| Wrong products after a change of the rules          | [Bring the last good version back](app.md#history)                                                    | The merchant |
| Wrong products in only one shop                     | [Turn Primrow off in the theme](app.md#turn-primrow-off-in-your-theme)                                | The merchant |
| The same, and the merchant does not answer          | [Stop Primrow for this shop](#stop-primrow-for-one-shop)                                              | You          |
| Wrong products, or a very slow search, in all shops | [Stop the server](#stop-primrow-for-all-shops)                                                        | You          |
| The products of Shopify                             | The shop can sell. Look at `scripts/server.sh stores`, and at `docker compose logs --since 1h server` | You          |

You cannot change the theme of a merchant, so agree with each merchant before the start who does it, and how you reach this person.

**Tell the merchant** four things: what shoppers saw and from when to when, what they see now, what the merchant must do, and when you write again. Write again at that time, also when you have no news. Do not send the log or the table of `stores`, because they can contain other shops.

**After the correction of one shop,** let the merchant turn Primrow on again, and look at the search page and at one collection page together.

### Stop Primrow for one shop

Use this when the merchant does not answer, or when they ask you to do it. Find the ID of the store in the table of `scripts/server.sh stores`, and compare the domain with the shop.

**Does the shop use its own storefront, without the blocks of a theme?** It gets no products from Primrow after the stop. Tell its developer first.

```sh
scripts/server.sh stop-store ID-OF-THE-STORE
```

- After 10 seconds at most, the theme shows the products of Shopify, without the filters and the search suggestions of Primrow. All other shops continue.
- The app opens, so the merchant can correct the rules and see the previews. The app tells that Primrow is stopped, but not the reason. A secret key gets status 503 for a preview, as for a search. The merchant sees the stop only when they open the app, so send them a message.
- An order that Primrow wrote to the theme stays as it is. Primrow starts no new order until the start, but it completes one that it writes at the moment of the stop. If the server also stops during this write, for example for an update, a part of the new order can stay until the start. The merchant can end the order in the app.
- The stop stays after an update and after a restart of the server. The command `stores` shows it, and [the regular check](#see-which-store-has-a-problem) sends one message after 5 minutes, so that nobody forgets it. After you [go back to older data](#6-save-your-data), look at the table again, because a copy from before the stop does not know it. An older version of Primrow without this command ignores the stop.

Correct the fault, then start Primrow for this shop, and look at the search page together with the merchant:

```sh
scripts/server.sh start-store ID-OF-THE-STORE
```

### Stop Primrow for all shops

**Does a shop use its own storefront, without the blocks of a theme?** It gets no products from Primrow after the stop. Tell its developer first.

```sh
docker compose stop server
```

- Each theme with the blocks then shows the products of Shopify, without the filters and the search suggestions of Primrow. The merchants change nothing.
- The app does not open. An order that Primrow wrote to a theme stays, and nobody can change it in the app.
- The server stays stopped, also after a restart of the computer. The commands `update` and `restore` of `scripts/server.sh` start it again.

Correct the fault, then start the server. The command depends on the correction:

| What you changed or want                                | How to start                                                                                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing                                                 | `docker compose start server`. It uses the old settings and the old version, also when you changed `.env`                                                                                                                        |
| The settings in `.env`                                  | `docker compose up --detach --wait`                                                                                                                                                                                              |
| You want a newer version, which has the correction      | `scripts/server.sh update`                                                                                                                                                                                                       |
| You want the version before the last update             | `scripts/server.sh update <ID>`, and then immediately `scripts/server.sh restore <file>` with the copy that the bad update made. The changes since that update get lost. [Update](#update) tells how to find the ID and the copy |
| You want [an older copy](#6-save-your-data) of the data | `scripts/server.sh restore <file>`                                                                                                                                                                                               |

`update` and `restore` start the server themselves. When there is no newer version, `update` without an ID builds the bad version again.

**All shops show Primrow again as soon as the server answers.** Look at one shop immediately. If the products are still wrong, stop the server again.

The server then compares the catalog with Shopify, and gets the changes from the time of the stop. A large catalog needs more time. After a stop of some hours, a product that a merchant deleted can stay in the search until the import of the next day.

Then [tell each merchant](#when-a-shop-has-a-fault) what occurred.

## What this guide does not give you

One server is one point of failure. When it stops, a theme shows the products of Shopify, and your own storefront needs its own plan. We did not test Primrow with more than one search engine or with Kubernetes.
