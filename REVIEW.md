# Review instructions

These failures are always Important:

- One merchant sees or changes the data of another merchant.
- A secret, an access token or the personal data of a shopper gets into a log, an analytics event, an error response or browser code.
- A request without a valid Shopify signature or API key gets data or starts work.
- A product or price from the wrong market, or a product that is not published, shows in a storefront.
- A change makes the storefront depend on Primrow, so that a Primrow failure stops a sale.

How to report:

- Give a file and a line as evidence for each claim about behaviour.
- If a bug is part of a pattern, list each location.
- When a pull request changes a file in `tests/acceptance/`, `.claude/`, `.github/` or `scripts/`, say if it makes a check weaker.
- When a pull request changes a database migration, say if the old server version can continue to operate during the release.
- Skip `pnpm-lock.yaml` and problems that `scripts/check.sh` finds.
- Style and names are a Nit. Report five Nits at most.
- In a second review of the same pull request, report only problems in the new changes.
