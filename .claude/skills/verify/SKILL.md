---

name: verify
description: Run Primrow and use the part that changed, to prove that a change works. Use before a commit or pull request that changes how the product behaves.
---

# Verify a change

`scripts/check.sh` proves that the code is consistent. This skill proves that the product works, so the evidence must come from the running system.

## 1. Start

```sh
scripts/stack.sh up
```

The script starts PostgreSQL, OpenSearch and the server at http://127.0.0.1:13100. It works from a fresh clone and needs only Docker, Node 24 and Bun. Its services and data are separate from the services of the owner. Run it again after each code change.

This step is complete when the script prints `Ready`.

## 2. Use each part that changed

List each behaviour that the diff changes. For each one, do the action that a user does:

- **API:** send the request with `curl -i`. `/openapi.json` lists the routes.
- **Database:** `docker compose -p primrow-stack exec postgres psql -U primrow -c '<query>'`
- **Search engine:** `curl http://127.0.0.1:19201/_cat/indices?v`
- **Admin portal:** make a screenshot, then open the image and examine it.

  ```sh
  chrome="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
  "$chrome" --headless --no-sandbox --window-size=1280,800 --virtual-time-budget=5000 \
    --screenshot=/tmp/primrow.png http://127.0.0.1:13100/
  ```

- **Docker, configuration or startup:** also run `bun run smoke`.

Use only invented data. This step is complete when you saw the result of each behaviour on the list.

## 3. Try something that must fail

Choose the failure that is most probable for this change, such as a bad input, a missing key, or a stopped service:

```sh
docker compose -p primrow-stack stop opensearch
```

This step is complete when the system refuses correctly, and the response and `node_modules/.stack/server.log` contain no secret.

## 4. Stop and report

```sh
scripts/stack.sh down
```

Report each command with its output, or the screenshot. Also report each behaviour that you could not examine, and the reason.
