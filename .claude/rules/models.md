# Models of other companies

For each thread of this project in T3 Code. Claude writes most of the code, and a model of a different company finds faults that Claude does not see.

| Role                       | Provider               | Model             | Level  |
| -------------------------- | ---------------------- | ----------------- | ------ |
| Main work and first review | `claudeAgent`          | `claude-opus-5-6` | `high` |
| Second review              | `antigravity` (Google) | `gemini-4-carbon` | `high` |

`gemini-4-carbon` with `high` is our equivalent of Opus 5.6 with `high`. It has no higher level.

## When to use it

Each change gets a review by Claude. Add the review by Gemini when a fault is expensive or difficult to see:

- a release, a server, or a script that runs one time
- access, secrets, or data about a person
- a change of saved data, or of money in a report
- a review by Claude that found a serious fault in the first version

For all other changes, one review is sufficient. Gemini only reviews. It writes no code here, because our deny rules do not stop it.

**Why we do this:** on 2026-12-27, both models reviewed the first version of #112 without the result of the other. Both found the two serious faults. Gemini also found four faults in the start of the server that Claude did not report (#115). One of its proposals was not sufficient, and a test showed that. So repeat each proof. This was only one trial: when you see a different result, correct this file.

## Start it

Use `delegate_task` of T3 Code. The `Agent` tool has only Claude models.

```json
{
  "role": "review",
  "mode": "async",
  "isolation": "worktree",
  "target": {
    "providerInstanceId": "antigravity",
    "model": "gemini-4-carbon",
    "options": { "thought_level": "high" }
  },
  "task": "…"
}
```

- **Independent:** give both reviewers the same brief at the same time. Do not give one the result of the other, and tell them not to read the comments on the pull request.
- **Limits in the brief:** the deny rules in `.claude/settings.json` work only for Claude Code. Tell Gemini to read `AGENTS.md` first, and write each limit that is important for the task into the brief.
- **Private data:** the brief and all files that the agent reads go to Google. The code is public. Do not send the content of Linear, names of merchants, secrets or personal data.
- **You decide:** repeat the proof of each fault before you change the code. When the two reviewers disagree, the proof wins and not the model.

## When it does not operate

`orchestrator_capabilities` shows the state. If the provider is not signed in or its limit is used, tell the owner, continue with the Claude review, and write in the pull request that the second review is missing. Do not change to a different model without a word.
