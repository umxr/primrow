# Security policy

## Report a fault

Do not open a public issue for a security fault. [Send a private report on GitHub](https://github.com/umxr/primrow/security/advisories/new). Only you and the maintainers can read it.

Please write:

- what a person can do with the fault, and which access they need for it
- the steps to see it, with invented data
- the commit that you tested

Test only your own installation. Do not use the store or the data of a different person, and do not try to stop a service of Primrow.

You get an answer in the report. We tell you there when the correction is in `main`. We then publish an advisory, with your name if you want that. There is no payment for a report.

## Which version gets corrections

Primrow is in early development and has no releases yet. Corrections go only into `main`, so [update your installation](docs/self-hosting.md#update) regularly.

## What is most important to us

- A merchant sees or changes the data of a different merchant.
- A secret, an access token or the personal data of a shopper gets into a log, an error message or the code of a page.
- A request without a correct signature or key gets data or starts work.
- A person does something that their role does not permit.
- A storefront runs a script that comes from the text of a shopper or of a product.
