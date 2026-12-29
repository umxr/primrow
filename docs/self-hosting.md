# Run Primrow on your own server

This guide goes from an empty server to a storefront that searches with Primrow. It uses Docker Compose on one Linux server.

**Primrow is in early development.** It has no releases yet, and `main` can change each day. Try it with a development store before you use it in a real one.

## 1. What you need

- **A Linux server with 4 GB of memory** for a small catalog. The system uses 1.3 GB of it with 110 products, most of it for the search engine. The build of the image needs more for a short time.
- **[Docker](https://docs.docker.com/engine/install/) 28 or later** with Docker Compose, and `git`. With an older Docker, other computers in the same local network can possibly reach Primrow without the proxy.
- **A domain**, such as `search.example.com`, whose DNS record goes to the server. Shopify and the browsers of your shoppers need an HTTPS address.

## 2. Get the code and write the settings

```sh
git clone https://github.com/umxr/primrow.git
cd primrow
printf 'POSTGRES_PASSWORD=%s\nPUBLIC_URL=%s\nTRUSTED_PROXIES=1\n' \
  "$(openssl rand -hex 24)" https://search.example.com > .env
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
	reverse_proxy 127.0.0.1:3000
}
```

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
  printf 'SHOPIFY_APPS=%s\nENCRYPTION_KEY=%s\n' clientId:secret "$(openssl rand -base64 32)" >> .env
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
(umask 077 && docker compose exec -T postgres pg_dump -U primrow --format=custom primrow_replaced > ~/replaced.dump)
docker compose exec postgres dropdb -U primrow primrow_replaced
```

It refuses a copy from a newer version of Primrow, because an older version does not know its tables. Update first.

The search has no results until the server has made the indexes again. On a new server, do the steps 2 and 3 first, and write the old `SHOPIFY_APPS` and `ENCRYPTION_KEY` into `.env`.

Try this one time before you need it.

## Update

```sh
scripts/server.sh update
```

Does your clone not have this file? Then run `git pull` first.

This command gets the newest version, saves your data and starts the new version. The old version answers while the new one is built. Then the search does not answer until the copy is complete and the server has started. When the new version needs a new form of the index, a store has no search until its new index is ready. A theme shows the products of Shopify in that time.

When the new version does not start in 10 minutes, the command brings back the old version and the data from before the update. Changes that people made while the new version started are then only in the newest copy, or in `primrow_replaced` if the script cannot save them. It stops before it changes something when the new version has a different PostgreSQL, because that needs more work.

The disk needs space for the database three more times: one for the copy, one for the way back, and one for the changes from the time of the start.

- **Did the update change `shopify.app.toml` or `extensions`?** Then also do [the steps after an update](shopify.md#use-your-own-app).
- **Did the connection to your server close during an update?** Run the command again. If the new version started, it stays. If the script cannot know which data is correct, it keeps both and tells you. Then select one of these commands:
  - `scripts/server.sh back` brings back the old version and its data from before the update. It saves the present data first.
  - `scripts/server.sh keep` keeps the present version and the present data.
- **Do you want an older version again, although the new one started?** Write its ID at the end of the command, and then immediately [go back to the copy](#6-save-your-data) that the bad update made. Look at a shop only after that, because the old version first uses the present data. The changes since the bad update get lost.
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

| Column          | Meaning                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `IMPORT`        | The last import of the catalog. `failed` also gives the reason                                      |
| `OLDEST CHANGE` | How long the oldest change waits that shoppers do not see yet. `-` means that no change waits       |
| `COMPARED`      | The time since the last full comparison with Shopify, with the prices. There is one every 5 minutes |
| `INDEX`         | `ready` is correct. Without a `ready` index, the search of the store does not operate               |

A store has a problem in these cases:

- The import failed, failed 10 times without progress, or is more than 1 hour late.
- Shopify does not accept the access of the app now, but sent no message about an uninstall.
- Primrow could not read a change of a product for 10 minutes, or a change of a collection for 1 hour after its turn. Later changes of the same item do not start this time again. Large collections can wait some hours for their turn, and this is correct.
- Shopify did not answer a full comparison for 30 minutes.
- The search index is absent, damaged or from a different version. While the server makes new indexes after an update, a store can wait up to 1 hour.

These stores are good: a new store whose first import runs, a store without the Online Store channel, and a store whose merchant removed the app. The merchant sees the missing channel in the app.

**To get a message about each new problem,** open the list of cron with `crontab -e`, and add this line with the folder of your clone:

```
*/5 * * * * ~/primrow/scripts/server.sh watch
```

It writes a text only when a store has the same problem for 5 minutes or different ones for 15 minutes, when a store is good again for 10 minutes, or when the check itself fails. While an import runs, nobody can see if a failed import, late changes or a late comparison is corrected, so such a problem before the import and after it counts as one. After a stop of the server, late work gets 15 minutes more. Cron sends the text to you by email, if your server can send email. The text has the IDs of the stores, but no names. The table of `stores` has the domains of the shops, so do not send it to other people.

**Is an index damaged?** Start the search engine again with `docker compose restart opensearch`. If the index stays damaged, delete it with the ID of the store. The server then makes a new one from the database:

```sh
docker compose exec opensearch curl -X DELETE "http://127.0.0.1:9200/primrow-ID-OF-THE-STORE-*"
```

## Tell the server about your proxy

All shoppers of a storefront use the same public key. Only their addresses tell the server who sends many searches. A proxy, such as a load balancer or a CDN, hides these addresses, so set `TRUSTED_PROXIES` to the number of proxies in front of the server:

- `0`: shoppers connect directly to the server.
- `1` or more: each proxy must add the address of its client at the end of the header `X-Forwarded-For`. Make sure that all requests come through the proxies. A person who goes around them can write a false address.
- Not set: all shoppers of a store are one client. One of them can then use the limits of the others of the same store. The shoppers of other stores have their own limits. The server also cannot limit an address that sends many wrong keys or false webhooks. When a request with `X-Forwarded-For` arrives, the server tells it one time in its log.

A number that is too low makes all shoppers one client with a small limit. One client can then also stop the webhooks of Shopify. The server keeps an address only in memory, while it counts the searches of the last 2 seconds and the [events](reports.md#tell-primrow-what-the-shoppers-do) of the last minute, and the wrong keys and the false webhooks of the last 10 seconds. The next request of the same type removes the older addresses. The server does not write them to its log.

## When a shop has a fault

First make the shop good again, then look for the cause. Wrong prices are wrong products too.

| What shoppers see                                   | What to do                                                                                            | Who          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------ |
| Wrong products after a change of the rules          | [Bring the last good version back](app.md#history)                                                    | The merchant |
| Wrong products in only one shop                     | [Turn Primrow off in the theme](app.md#turn-primrow-off-in-your-theme)                                | The merchant |
| Wrong products, or a very slow search, in all shops | [Stop the server](#stop-primrow-for-all-shops)                                                        | You          |
| The products of Shopify                             | The shop can sell. Look at `scripts/server.sh stores`, and at `docker compose logs --since 1h server` | You          |

You cannot change the theme of a merchant, so agree with each merchant before the start who does it, and how you reach this person.

**Tell the merchant** four things: what shoppers saw and from when to when, what they see now, what the merchant must do, and when you write again. Write again at that time, also when you have no news. Do not send the log or the table of `stores`, because they can contain other shops.

**After the correction of one shop,** let the merchant turn Primrow on again, and look at the search page and at one collection page together.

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
