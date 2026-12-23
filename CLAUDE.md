# Primrow

Open source search and merchandising for e-commerce. The Linear project "Primrow" (team UMA) contains the tasks and the Decision log. Read the Decision log before a design change, because it gives the reason for each choice and the options that we rejected.

## Checks

- `scripts/check.sh` runs lint, types, tests and build. It must pass before you stop, because CI runs the same script.
- GitHub Actions is off until 1 January 2027 to save minutes. Until then, run `scripts/check.sh`, `pnpm smoke` and `pnpm audit --audit-level high` on this computer before each pull request, and put the results in its description. Delete this line when Actions is on.
- Run `pnpm smoke` after a change to Docker, configuration or startup, because `check.sh` does not start containers.
- Files in `tests/acceptance/` are the agreement with the owner about what "done" means. If one looks wrong, stop and tell the owner.

## Rules

- Use `.ts` import paths and only erasable syntax, because Node runs the TypeScript files without a build step.
- Keep Shopify code in the Shopify connector and engine code in `packages/search`, because we will add other platforms and must be able to replace the engine. Lint examines the imports. You must examine names and data shapes, such as a Shopify ID format in a core type.
- Call the Shopify Admin API only from the server, because Shopify accepts only the IP addresses on our allowlist.
- Put only IDs, counts and error messages in logs and analytics. They can go to other companies, and names, emails, addresses or secrets there are a data breach.
- Speed is the reason that merchants change to Primrow. 95th percentile limits: 50 ms for a search on the server, 150 ms for the shopper, 10 seconds from a product change to the index. The storefront script stays below 20 KB compressed.
- The repository will become public. Keep the names and details of merchants out of code, tests, commits and pull requests.
- The owner merges each pull request and releases to production. Stop at a pull request that is ready for review.
- Write documentation in short sentences with the active voice, because many readers are not native English speakers.
