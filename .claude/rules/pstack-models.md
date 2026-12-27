# pstack model configuration for this project. One line per role. Delete a line to use the skill default.

# `inherit-parent` or `auto`: the role runs on the model of the main chat. A list runs one subagent for each entry.

# defaults: 3

# budget: large (xhigh)

feature, refactoring: opus xhigh
bug-fix: opus xhigh
perf-issue: opus xhigh
hillclimb: opus xhigh
judgment and prose: opus xhigh
arena runners: fable high, opus high, inherit-parent
arena cross-judge pool: opus high, inherit-parent
swarm workers: opus high
interrogate reviewers: fable high, opus high, inherit-parent

# One more reviewer for a change with a high risk: Gemini, through `delegate_task`. See `models.md` in this folder.
