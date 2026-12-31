# Primrow

Open source search and merchandising for e-commerce. The Linear project "Primrow" (team UMA) contains the tasks and the Decision log. Read the Decision log before a design change, because it gives the reason for each choice and the options that we rejected.

Not Claude Code? Read the last section first.

**Keep this file short.** It is only for what an agent cannot find in the code and no tool can enforce. When a rule needs no judgment, write a lint rule, a test, a Git hook or a permission rule, and remove the sentence here.

## Autonomy

The owner gave agents full autonomy on 2026-12-23. Take each task to the end: decide, write, verify, open the pull request, merge it, and update Linear. When you find the next step of a task, do it. Do not give it to the owner as a list or a question.

- **Decide** product scope, design and technology yourself. Then tell the owner what you chose and why.
- **Record** each decision that changes the plan in the Decision log. Include the options that you rejected, because the next agent reads the log and not your chat.
- **Report each finding that is worth a post** on X: a milestone, a surprise or a failure that teaches a merchant or a developer something. Send it to the X growth thread when it occurs, and do not wait for a merge. Do not publish it yourself, because one thread keeps the voice and the times of the posts consistent. The Linear document "Posts for X" gives the thread ID and the facts to send. If you cannot send to that thread, record the facts in that document.
- **Only the X growth thread publishes.** It does not ask first. It obeys the rules in "Posts for X", tests the claim again, and records the post there. It posts about a security fault only after its correction is in `main`. Posts about Primrow have no schedule and no fixed number, because the owner wants them to be natural.
- **Ask the owner** only before a production release, new costs, a new public repository or a message to people outside the project (posts on X are already approved), before you delete data that you cannot get back, or when you need a login that only the owner has.
- **A deny rule or a hook is a limit, not a question.** Do not find another way to do the same action. Complete all other work, then tell the owner which action was blocked.

## pstack

The owner chose [pstack](.claude/skills/pstack/README.md) as the way of work for each change in this project.

Before you plan or edit, read these two files in full, then follow the playbook that matches the task. Read them by path, because the `Skill` tool refuses most pstack skills:

1. `.claude/skills/pstack/docs/harness/claude-code.md` changes the Cursor names into Claude Code names.
2. `.claude/skills/pstack/skills/poteto-mode/SKILL.md` selects the playbook and the other skills.

When pstack and this file disagree, this file wins:

- **Merge:** the owner lets agents merge to `main`. Follow the Shipping playbook, so that an agent that did not write the code verifies it first. If a permission rule blocks the merge, stop and tell the owner.
- **Questions:** the Autonomy section tells you when to ask.
- **`control-ui` and `control-cli`:** use the `verify` skill of this project. **`/deslop`:** use `/simplify`. The plugin that contains the originals is not installed.
- **Subagents:** if the agent list has no `pstack:poteto-agent`, use `general-purpose`, and start its brief with "Read `.claude/skills/pstack/agents/poteto-agent.md` and obey it". The plugin loads only in a trusted folder, and cloud sessions never load it.
- **Models:** `.claude/rules/pstack-models.md` has the model of each role. Do not use `~/.claude/` for it, because pstack belongs to this project only. `.claude/rules/models.md` tells when a second review by Gemini is necessary.

## Checks

```sh
bun run test <a part of the file name>  # the related tests, for example: bun run test screens
bun run format                          # corrects the format and the lint faults that it can
bun run check                           # lint, types, all tests and the build
bun run smoke                           # the full system in Docker, after a change to Docker, configuration or startup
```

- **Before a push,** run the related tests yourself. The `pre-push` hook runs only lint and types, because no tool finds all tests that a change can break. GitHub runs everything on each pull request.
- **Before a merge,** all jobs must pass for the last commit. Also look at the last run of `main`. When it failed, correct `main` first, because a new failure hides behind the old one.
- **When a job fails,** correct the cause. Do not only run it again.
- **The files in `tests/acceptance/` define what "done" means.** Write them before the code. After that, change one only when the test is wrong, not when the code fails it. Give the reason in the pull request, because the agent that verifies the work must examine it.

## Rules

- Stop a process only by the ID that you saved when you started it. A command that selects by name stopped the open apps of the owner.
- Keep Shopify code in the Shopify connector and engine code in `packages/search`, because we will add other platforms and must be able to replace the engine. Lint examines the imports. You must examine names and data shapes, such as a Shopify ID format in a core type.
- Call the Shopify Admin API only from the server, because Shopify accepts only the IP addresses on our allowlist.
- Put only IDs, counts and error messages in logs and analytics. They can go to other companies, and names, emails, addresses or secrets there are a data breach.
- Speed is the reason that merchants change to Primrow. 95th percentile limits: 50 ms for a search on the server, 150 ms for the shopper, 10 seconds from a product change to the index. No test measures the second one.
- We build in public. All people can read the code, commits, pull requests, comments and posts, and a deletion does not remove the copies. Keep out the names and details of merchants, and the content of the Linear project, which is private.
- Only the owner releases to production, because a release changes the stores of merchants. A merge to `main` must not start a release.
- The title of a pull request sets the next versions, so select its type with care, and do not write `<` directly before a word in it. Only the owner merges the pull request `chore: release main`. See [Versions](CONTRIBUTING.md#versions).
- Write documentation in short sentences with the active voice, because many readers are not native English speakers.

## If you are not Claude Code

This section is for a different agent, such as Gemini in Antigravity. When it and a different section disagree, this one wins.

- **Do only your task.** The sections "Autonomy" and "pstack" are not for you. Unless the owner tells you to, do not change the code of the project, commit, push, merge, or write to Linear or X. A temporary test for a proof is permitted. If your task has a stricter rule, that rule wins.
- **Obey the list `deny` in `.claude/settings.json`.** It blocks these commands only in Claude Code, so read it before you start. Obey the purpose of each line, not only its exact text, and do not find another way to do the same action.
- **Leave the other things of the owner alone:** keys, sign-ins such as `~/.aws`, and each container that you did not start. The owner has other projects on this computer.
- **When you review,** also read `REVIEW.md` and `SECURITY.md`, and work in your own worktree. Give a file, a line and a concrete case for each fault, and tell how you proved it. Say when you only read the code.
