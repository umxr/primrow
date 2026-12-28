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

To run Primrow on your computer, see [Develop](README.md#develop). These are the rules for a change:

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

## Licence

The server and the admin portal have the [AGPL-3.0](LICENSE). The SDK, the example storefront and the theme extension have the MIT licence, and each of these folders has its own `LICENSE` file.
