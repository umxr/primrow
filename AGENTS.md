# AGENTS.md

For an agent that is not Claude Code, such as Gemini in Antigravity. Claude Code reads `CLAUDE.md` itself.

Before you start, read these files in full: `CLAUDE.md`, `REVIEW.md` and `SECURITY.md`. They tell you the rules of the project. The sections "Autonomy" and "pstack" of `CLAUDE.md` are not for you.

Do only your task. Unless the owner tells you to, do not change the code of the project, do not commit, push or merge, and do not write to Linear or X. A temporary test for a proof is permitted. When this file and `CLAUDE.md` disagree, this file wins. If your task has a stricter rule, the rule of the task wins.

## Rules that no tool enforces for you

`.claude/settings.json` has a list with the name `deny`. Claude Code blocks these commands itself. Your tool does not, so you must obey the list yourself. Do not find another way to do the same action.

These are the most important rules. Some of them are only in this file.

- Do not read `.env` files, keys, or the sign-ins of the owner, such as `~/.aws`.
- Do not push to `main`, do not force a push, and do not discard work with Git, such as `reset --hard`, `restore`, `clean` or `stash drop`.
- Do not release, deploy or publish anything, and do not change or delete the GitHub repository.
- Do not write names of merchants, personal data, secrets or the content of Linear in a comment, a commit or a log. All people can read them, and a deletion does not remove the copies.
- Do not delete Docker volumes, and do not touch a container that you did not start. The owner has other projects on this computer.
- Stop a process only by an ID that you saved. Do not use `pkill` or `killall`.
- Do not change `.claude/hooks/`, `.claude/settings.json` or `scripts/check.sh`.

## When you review

Work alone, in your own worktree. Give a file, a line and a concrete case for each fault, and tell how you proved it. Say when you only read the code. Do not report a guess as a fact.
