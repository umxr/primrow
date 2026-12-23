# Primrow

Open source search and merchandising for e-commerce. Plans, tasks and the Decision log are in the Linear project "Primrow" (team UMA). Read the Decision log before a design change.

## Rules

- Run `pnpm check` before each commit. Run `pnpm smoke` after a change to Docker, configuration or startup.
- Node runs the TypeScript files directly. Use `.ts` import paths and only erasable syntax (no enums, no parameter properties).
- Only `packages/search` can import a search engine client.
- Shopify code stays in the Shopify connector. The core data model must work for other platforms.
- Call the Shopify Admin API only from the server. Shopify permits only allowlisted IP addresses.
- Never put names, emails, addresses or secrets in logs or analytics.
- Performance targets (95th percentile): 50 ms for a search on the server, 150 ms for the shopper, 10 seconds from a product change to the index. The storefront script stays below 20 KB compressed.
- Write documentation in short sentences with the active voice.
