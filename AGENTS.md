# AGENTS.md

For an agent that is not Claude Code, such as Gemini in Antigravity. Claude Code reads `CLAUDE.md` itself.

Before you start, read these files in full and obey them: `CLAUDE.md`, `REVIEW.md` and `SECURITY.md`. If your task has a limit that is stricter, the limit of the task wins.

## Limits that no tool enforces for you

`.claude/settings.json` has a list with the name `deny`. Claude Code blocks these commands itself. Your tool does not, so you must obey the list yourself. Do not find another way to do the same action. These are the most important limits of that list and of `CLAUDE.md`:

- Do not read `.env` files, keys, or the sign-ins of the owner, such as `~/.aws`.
- Do not push to `main`, do not force a push, and do not discard work with Git, such as `reset --hard`, `restore`, `clean` or `stash drop`.
- Do not release or publish: no npm, Docker image, Shopify app or theme, Railway or AWS.
- Do not delete Docker volumes, and do not touch a container that you did not start. The owner has other projects on this computer.
- Stop a process only by an ID that you saved. Do not use `pkill` or `killall`.
- Do not change `.claude/hooks/`, `.claude/settings.json` or `scripts/check.sh`.

## When you review

Work alone, in your own worktree. Do not commit, push or merge. Give a file, a line and a concrete case for each fault, and tell how you proved it. Say when you only read the code. Do not report a guess as a fact.
