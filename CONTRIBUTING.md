# Contribute to Primrow

Thank you for your help. The [issues on GitHub](https://github.com/umxr/primrow/issues) are the place for questions, faults and ideas.

## Report a fault

Open an issue with these facts:

- what you did, what you expected, and what occurred
- the commit that you use, and if you use Shopify
- the lines of the log, without secrets and without the names of your customers

For a security fault, obey the [security policy](SECURITY.md) and do not open an issue.

## Change the code

**Open an issue before you write code.** Contributors must sign a short agreement, and it is not ready yet. We cannot merge code from other people before that. An issue with a clear description, or with a test that fails, helps now.

To run Primrow on your computer, see [Develop](#develop). These are the rules for a change:

1. **The test comes first.** The files in `tests/acceptance` tell what "done" means. Commit the test before the code. Change an old test only when the test is wrong, and tell the reason.
2. **One pull request has one subject.** Its title has the form `feat(server): find products by their synonyms`.
3. **The description tells the reason,** what changed, what you decided against, and how you tested it. Also write what you did not test.
4. **All checks must pass.** `bun run check` runs most of them on your computer, and GitHub runs all of them.
5. **A person or an agent who did not write the code** examines each change before the merge.

Some rules of the code are not usual:

- Node runs the TypeScript files without a build. Use `.ts` in the import paths, and only syntax that Node can remove.
- `packages/core` and `packages/search` have no code for Shopify, because we want to add other platforms. Code for the search engine is only in `packages/search`.
- Logs have only IDs, counts and error messages.
- Documentation uses short sentences with the active voice, because many readers are not native English speakers.

[AGENTS.md](AGENTS.md) has the other rules, with the reasons. It is for agents and for people.

## Develop

You need Node.js 24, [Bun](https://bun.com) 1.4.5 or later, Docker and Google Chrome. The tests of the pages use Chrome. Set `CHROME_PATH` if it is not in its usual place.

```sh
bun install
cp .env.example .env
bun run dev:services   # PostgreSQL and OpenSearch
bun run dev            # server on port 3000, admin on port 5173
```

To stop `bun run dev`, press Ctrl-C. A signal to only its process ID stops Bun, but not the two servers. A script or an agent must thus start each server in its folder, with `bun run dev`.

| Command            | Function                                       |
| ------------------ | ---------------------------------------------- |
| `bun run check`    | Install, lint, type checks, tests and build    |
| `bun run smoke`    | Start the full system in Docker and examine it |
| `bun run speed`    | Search in 250,000 products. Fails above 50 ms  |
| `bun run ci:local` | `check`, `smoke` and the security job          |
| `bun run format`   | Correct the format of all files                |

GitHub also runs the tests of the shopper pages in WebKit, the engine of Safari and of each browser on an iPhone. To run them on your computer, download WebKit one time:

```sh
bun run playwright-core install webkit
bun run test:safari
```

GitHub runs all of CI on each pull request. Before each push, a hook runs only lint and the type checks. Two of the tests are about the search itself:

- **Speed:** the 95th percentile of each type of request must be 50 ms or less on the server.
- **Quality:** `apps/demo/products.ts` has an invented store, and `tests/acceptance/quality-store.ts` has the products that a person expects from each search. The test fails when the mean score decreases. When a change makes the results better, write the new scores with `SCORES=write bun run test quality`.

To fill a database with that store, set `DATABASE_URL` and run `bun run --filter @primrow/demo seed`. The command writes the ID of the store and two keys. Keep them, because the secret key does not show again. To bring the store back to its first state, run the command again with these three values in the environment.

`apps/demo` also has pages where a visitor changes a rule and sees the result. Only that visitor sees the rule, and no server saves it. To start them, start the server, copy `apps/demo/.env.example` to `apps/demo/.env`, write the three values into it, and run `bun run --filter @primrow/demo build` and `bun run --filter @primrow/demo start`. To put them on a public address, see [the guide](apps/demo/README.md).

`apps/site` makes the home page and the documentation with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build). To see them while you write, run `bun run --filter @primrow/site develop`. The search needs a build: run `bun run --filter @primrow/site build`, and then `bun run astro preview` in `apps/site`. The texts are in `docs/`. They stay plain Markdown without settings, because people also read them on GitHub. Add a new page to the menu in `apps/site/astro.config.ts`.

After a change of the app, run `node tests/pictures/pictures.ts` to make the pictures of the guide in `docs/pictures` again. `bun run listing` makes the pictures for the Shopify App Store in `tests/pictures/listing`, and shows a text for each one. Git ignores that folder, because no page uses them.

Do you use an agent? [AGENTS.md](AGENTS.md) has the rules. For Claude Code, the repository also contains a `verify` skill, a Stop hook and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT licence), which gives the way of work for each change. See `.claude/`.

## Versions

Each package has its own version, and Primrow has one version for all of them. `.release-please-manifest.json` contains these versions, and `"."` is the version of Primrow. The tag `v0.2.0` thus tells which version of each package is in Primrow 0.2.0.

The title of your pull request and the folders that it changes set the next versions. A paragraph in the text of its commit that starts with a type, such as `feat:` or `fix(core):`, counts too, and so does each line that starts with `BREAKING CHANGE:`.

| Title                                 | Next version below 1.0.0 | Next version from 1.0.0 |
| ------------------------------------- | ------------------------ | ----------------------- |
| `fix(core): ...`, `perf(search): ...` | 0.1.0 to 0.1.1           | 1.0.0 to 1.0.1          |
| `feat(sdk): ...`                      | 0.1.0 to 0.2.0           | 1.0.0 to 1.1.0          |
| `feat(sdk)!: ...`, not compatible     | 0.1.0 to 0.2.0           | 1.0.0 to 2.0.0          |
| `revert(sdk): ...`                    | 0.1.0 to 0.1.1           | 1.0.0 to 1.0.1          |
| `docs`, `test`, `ci`, `chore`         | No new version           | No new version          |

- **The folders count, and not the name in the brackets.** `feat(admin)` that also changes `packages/core` gives both a new version.
- **A package that uses a changed package** gets a small new version too. `server` uses `core`, so a correction in `core` also changes the version of `server`.
- **Change the title of the revert button.** GitHub writes `Revert "feat(sdk): ..."`, which gives no new version.
- **Do not write HTML, `&lt;` or a type such as `Promise<Result>`** in a title, or in a line that counts in the text of the commit. Backticks do not help. release-please reads these as HTML, and can lose a tag.
- **Primrow gets the largest change of all,** also from folders without a version, such as `infra`.

[release-please](https://github.com/googleapis/release-please) writes the next versions into one pull request with the title `chore: release main`. Each merge to `main` that gives a new version updates it. Do not change a version or a `CHANGELOG.md` by hand. `bun.lock` also contains the versions of our own packages, and release-please does not change them. After a release, `bun install` thus changes `bun.lock`: commit this with your next change.

**To make the versions,** the owner does these steps:

1. Wait until the job **Versions** of the last merge is green. If you do not wait, a change can be missing from the versions, and nothing reports it.
2. Open the pull request, and look at `.release-please-manifest.json` in the changed files. The line `"."` must change, because it is the version of Primrow. If it does not, the new versions of the packages are in no version of Primrow. Then select its version yourself, as told below these steps, and start again at step 1.
3. Select **Approve workflows to run**, and merge when all checks pass.

The merge makes the tags. It does not deploy. Do not change the title of this pull request, and do not revert it after its merge.

**To select the version of Primrow yourself,** merge a pull request that changes only a file outside of the packages, such as `README.md`. The message of its commit on `main` must end with the line `Release-As: 1.0.0`. Do not use an empty commit, because it gives this version to all packages.

**When the job Versions fails after a release,** no new versions come until you correct it:

1. Wait for the job of the last merge, because it can make the tags itself.
2. On the last commit of `main`, run `./scripts/check-tags.sh`. It only shows the names of the missing tags. It does not make the tags.
3. Make each of these tags and its release by hand, on the commit of the merged release pull request.
4. If this pull request has the label `autorelease: pending`, change it to `autorelease: tagged`. Make this label if it does not exist.
5. If a pull request `chore: release main` is open, close it, because its versions can be wrong.
6. Run the job of the last merge again. It must be green. It makes a new pull request only if a change after the release gives a new version.

A new package needs a line in `release-please-config.json` and in the manifest. A test fails without them.

## Publish to npm

Each public package has the name `@primrow/<folder>`, such as `@primrow/sdk`. All others have `"private": true`. A tag does not publish a package. The owner does it:

1. In **Actions**, select **Publish to npm**, then **Run workflow**. Write the tag of the package, such as `sdk-v0.1.1`.
2. When both jobs are green, open **Staged Packages** in your account on [npm](https://www.npmjs.com). Look at the files and the version, then approve it with your second factor. The summary of the run shows the commit. It must be the commit of the merged pull request `chore: release main` that made this version. Before that, nobody can install it.

The workflow has no npm token, and it cannot approve a version. A version on npm cannot change. If it has a fault, publish a new version.

**A new package** must exist on npm before GitHub can publish it:

1. In the settings of the repository, make the environment `npm`, and permit only the branch `main`. Do this only one time.
2. Publish the first version from your computer. Use a new clone, because an old folder can put changed files into the version:

   ```sh
   folder="$(mktemp -d)" &&
   git clone --branch sdk-v0.1.0 https://github.com/umxr/primrow "$folder/primrow" && cd "$folder/primrow" &&
   bun install && ./scripts/pack-npm.sh sdk-v0.1.0 "$folder" &&
   npm login && npm publish "$folder/primrow-sdk-0.1.0.tgz" --access public
   ```

   If npm then shows only the version `0.0.0-stage`, the real version waits in **Staged Packages** of your account. Approve it there.

3. On npm, open the settings of the package. In **Publishing access**, select **Require two-factor authentication and disallow tokens**.
4. Write the installation command into the README of the package, and correct each page that tells that the package is not on npm yet.
5. Wait until the next version has its tag. Then open **Trusted publishing** in the settings on npm, and select GitHub Actions. Write the user `umxr`, the repository `primrow`, the workflow `release-npm.yaml` and the environment `npm`. Leave all other actions off, because npm always permits `npm stage publish`.
6. Publish that version with the workflow, and approve it, in less than 2 days. After 2 days without a publication, the configuration of step 5 expires. Then delete it and make it again.

## Send a version to a Shopify app

The theme blocks, the pixel and the permissions of Primrow go to each Shopify app separately. The owner does it:

1. Release the server with this version first, because the new blocks can need it.
2. In **Actions**, select **Send to Shopify**, then **Run workflow**. Write the version of Primrow, such as `v0.3.0`, and select the environment of the app.
3. When the job is green, open the app in the [Dev Dashboard](https://dev.shopify.com/dashboard), and then **Versions**. Look at the new version. It must have the theme blocks and the pixel, because a release without one of them deletes it and its data from the stores. Then release it. Before that, merchants do not get it.

The version must be newer than `v0.2.0`, because the older ones do not have the script. The workflow never releases a version. But Shopify has no token that can only send, so a person with the token can also release.

**When the job fails,** its log does not have the text of Shopify, because all people can read the log and the text can have the name of a merchant. First make sure that the token of the environment is not expired. Then use the script on your computer, in a clone without changed files, to see the text. It uses your own sign-in and not the token. If it is successful, Shopify has a version without a release, and the cause is probably the token.

```sh
shopify auth login
git fetch --tags && git switch --detach v0.3.0 &&
SHOPIFY_APP_CONFIG="$(cat shopify.app.my-shop.toml)" ./scripts/send-shopify-app.sh v0.3.0
```

**A new app** needs these steps one time. First do steps 1 to 4 of [Use your own app](docs/shopify.md#use-your-own-app).

1. In the Dev Dashboard, open the app, and then **Settings**. In **App CLI automation token**, click **Manage**, and then **Add service account**. Select the permission **App development** and this app. Copy the token, because Shopify shows it only one time. It expires after 180 days at most. [Shopify explains each step](https://shopify.dev/docs/apps/build/cli-for-apps/service-accounts).
2. In the settings of the repository, make an environment. Permit only the branch `main`, and make yourself the necessary reviewer. Its name must start with `shopify-`. All people can see it, so do not use the name of the merchant.
3. Give the environment the file of the app and the token. The second command asks for the token:

   ```sh
   gh secret set SHOPIFY_APP_CONFIG --env shopify-1 < shopify.app.my-shop.toml
   gh secret set SHOPIFY_SERVICE_ACCOUNT_TOKEN --env shopify-1
   ```

The workflow brings the new permissions and webhooks itself. Write the first secret again only when you change the name or the address of the app.

## Structure

| Folder              | Contents                                         |
| ------------------- | ------------------------------------------------ |
| `apps/server`       | REST API and background jobs                     |
| `apps/admin`        | Admin portal                                     |
| `apps/demo`         | Demo with an invented store and its pages        |
| `apps/site`         | Home page, and the site of the documentation     |
| `packages/core`     | Product data model and database migrations       |
| `packages/search`   | Search engine interface, adapter and indexer     |
| `packages/shopify`  | Shopify connector: installation, import, changes |
| `packages/sdk`      | TypeScript SDK for a storefront                  |
| `extensions`        | Blocks for a Shopify theme                       |
| `examples/hydrogen` | Example storefront that uses the SDK             |
| `docs`              | Documentation. `docs/README.md` lists its pages  |
| `assets`            | Logo, fonts and colours, with their rules        |

The server applies the database migrations when it starts. To change the tables, add a `.sql` file to the `migrations` folder of the package. Do not change a file that is already on `main`, because the server applies each file only one time.

After a change of the API, run `bun run --filter @primrow/sdk types`. It writes the types of the SDK from `/openapi.json`, and a test fails when they are old.

## Licence

The server and the admin portal have the [AGPL-3.0](LICENSE). The SDK, the example storefront and the theme extension have the MIT licence, and each of these folders has its own `LICENSE` file.
