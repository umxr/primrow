# Models of other companies

For each thread of this project in T3 Code. Claude writes most of the code, and a model of a different company finds faults that Claude does not see.

The models of Claude for each role are in `pstack-models.md`. The second reviewer is Gemini:

| Provider               | Model             | Level  |
| ---------------------- | ----------------- | ------ |
| `antigravity` (Google) | `gemini-4-carbon` | `high` |

`high` is the highest level of this model, and our equivalent of Opus 5.6 with `high`.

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

The child does not see this chat, and its worktree has only commits. So write these into the brief:

- **Code:** the full SHA, the commands to get it, and the base to compare with.
- **Purpose and questions:** what the change must do, and what you are least sure of.
- **Rules:** tell Gemini to read `AGENTS.md` first, with its last section "If you are not Claude Code". Write each rule that is important for the task again, because the deny rules in `.claude/settings.json` work only for Claude Code.
- **Result:** the first line is PASS, PASS+NOTES or FAIL with the full SHA. Then each fault with a file, a line, a concrete case and its proof. Say if the agent must post it on the pull request or only return it.

Do not write the content of Linear, names of merchants, secrets or personal data into the brief. The brief and all files that the agent reads go to Google.

## Independent reviews

- Start both reviews at the same time, with the same brief. Tell both not to read the comments on the pull request.
- If a result of Claude is the reason for the second review, give Gemini the same brief with the new SHA. Do not tell it the result.
- The review by Claude gives the verdict for the merge. Prove or refute each fault of Gemini before the merge, and write the result in the pull request. A proved serious fault stops the merge, also when the review by Claude is PASS.
- When the two reviewers disagree, the proof wins and not the model.

## When it does not operate

If `canRunChildTask` in `orchestrator_capabilities` is false, or the review stops with an error about the sign-in or the quota, tell the owner. Continue with the review by Claude, and write in the pull request that the second review is missing. Do not use a different model without telling the owner.
