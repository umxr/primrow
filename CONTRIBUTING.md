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
4. **All checks must pass.** `pnpm check` runs most of them on your computer, and GitHub runs all of them.
5. **A person or an agent who did not write the code** examines each change before the merge.

Some rules of the code are not usual:

- Node runs the TypeScript files without a build. Use `.ts` in the import paths, and only syntax that Node can remove.
- `packages/core` and `packages/search` have no code for Shopify, because we want to add other platforms. Code for the search engine is only in `packages/search`.
- Logs have only IDs, counts and error messages.
- Documentation uses short sentences with the active voice, because many readers are not native English speakers.

[AGENTS.md](AGENTS.md) has the other rules, with the reasons. It is for agents and for people.

## Develop

You need Node.js 24, pnpm, Docker and Google Chrome. The tests of the pages use Chrome. Set `CHROME_PATH` if it is not in its usual place.

```sh
pnpm install
cp .env.example .env
pnpm dev:services   # PostgreSQL and OpenSearch
pnpm dev            # server on port 3000, admin on port 5173
```

| Command         | Function                                       |
| --------------- | ---------------------------------------------- |
| `pnpm check`    | Install, lint, type checks, tests and build    |
| `pnpm smoke`    | Start the full system in Docker and examine it |
| `pnpm speed`    | Search in 250,000 products. Fails above 50 ms  |
| `pnpm ci:local` | All CI jobs but `speed`, at the same time      |
| `pnpm format`   | Correct the format of all files                |

GitHub also runs the tests of the shopper pages in WebKit, the engine of Safari and of each browser on an iPhone. To run them on your computer, download WebKit one time:

```sh
pnpm exec playwright-core install webkit
pnpm test:safari
```

GitHub runs all of CI on each pull request. Before each push, a hook runs only lint and the type checks. Two of the tests are about the search itself:

- **Speed:** the 95th percentile of each type of request must be 50 ms or less on the server.
- **Quality:** `apps/demo/products.ts` has an invented store, and `tests/acceptance/quality-store.ts` has the products that a person expects from each search. The test fails when the mean score decreases. When a change makes the results better, write the new scores with `SCORES=write pnpm test quality`.

To fill a database with that store, set `DATABASE_URL` and run `pnpm --filter @primrow/demo seed`. The command writes the ID of the store and two keys. Keep them, because the secret key does not show again. To bring the store back to its first state, run the command again with these three values in the environment.

`apps/demo` also has pages where a visitor changes a rule and sees the result. Only that visitor sees the rule, and no server saves it. To start them, start the server, copy `apps/demo/.env.example` to `apps/demo/.env`, write the three values into it, and run `pnpm --filter @primrow/demo build` and `pnpm --filter @primrow/demo start`. To put them on a public address, see [the guide](apps/demo/README.md).

`apps/site` makes the home page and the documentation with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build). To see them while you write, run `pnpm --filter @primrow/site develop`. The search needs a build: run `pnpm --filter @primrow/site build`, and then `pnpm --filter @primrow/site exec astro preview`. The texts are in `docs/`. They stay plain Markdown without settings, because people also read them on GitHub. Add a new page to the menu in `apps/site/astro.config.ts`.

Do you use an agent? [AGENTS.md](AGENTS.md) has the rules. For Claude Code, the repository also contains a `verify` skill, a Stop hook and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT licence), which gives the way of work for each change. See `.claude/`.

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

After a change of the API, run `pnpm --filter @primrow/sdk types`. It writes the types of the SDK from `/openapi.json`, and a test fails when they are old.

## Licence

The server and the admin portal have the [AGPL-3.0](LICENSE). The SDK, the example storefront and the theme extension have the MIT licence, and each of these folders has its own `LICENSE` file.
