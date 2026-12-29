# The demo of Primrow

A store with 300 invented products, where a visitor searches, changes a rule and sees the result. It needs no Shopify.

- `seed.ts` makes the store in the database of a Primrow server.
- `warm.ts` searches until the answers are fast, because a new search engine is slow. Use it before the first visitor comes.
- `app` has the pages. They search with the public key of the store.
- `server.ts` gives the pages, limits the requests of each visitor, and has the secret key. No server saves the rule of a visitor.

## Put it on a public address

You need a running Primrow server with a public `https://` address. The browser of a visitor and the server of the demo both search there. Give the demo its own Primrow server. It then cannot use the resources of real stores.

1. Build the image from the root folder:

   ```sh
   docker build -f apps/demo/Dockerfile -t primrow-demo .
   ```

   For an address with a path, such as `https://example.com/demo`, add `--build-arg VITE_DEMO_URL=https://example.com/demo` here too. The store has the addresses of the pictures.

2. Make the store. The command writes three settings. Keep them, because the secret key does not show again.

   ```sh
   docker run --rm -e DATABASE_URL=postgres://… primrow-demo node apps/demo/seed.ts
   ```

   The PostgreSQL of `compose.yaml` has no public port. For it, add `--network primrow_default`, and use the host name `postgres` in the address.

3. Build the image again with the public address of Primrow and the public key. The build writes both into the pages. With `--build-arg VITE_DEMO_URL=https://…`, the public address of the demo, a link that a person shares also shows a picture. The address can have a path, such as `https://example.com/demo`. The demo then answers only below this path.

   ```sh
   docker build -f apps/demo/Dockerfile -t primrow-demo \
     --build-arg VITE_PRIMROW_URL=https://… --build-arg VITE_PRIMROW_KEY=pk_… .
   ```

4. Start it on port 3001 with the secret key and the number of proxies in front of it:

   ```sh
   docker run -p 127.0.0.1:3001:3001 -e PRIMROW_SECRET_KEY=sk_… -e TRUSTED_PROXIES=1 primrow-demo
   ```

Before you tell people about it:

- **Set `TRUSTED_PROXIES` for the demo and for Primrow.** Without it, all visitors share one small limit.
- **Let all requests come through your proxy.** A person who goes around it can write a false address, and then has no limit.
- **Set the spending limit of your host.** The demo limits each visitor, but not the number of visitors.
- **Do not give `DATABASE_URL` to the running demo.** Only step 2 needs it.

To bring the store back to its first state, do step 2 again with `DEMO_STORE_ID`, `VITE_PRIMROW_KEY` and `PRIMROW_SECRET_KEY` in the environment. The products are a part of the image. After a change of them, thus do step 3, then step 2 with the three settings, and then step 4.

When Primrow does not answer, the pages tell that the demo is not available. When the demo itself is down, its address gives the error page of your host.
