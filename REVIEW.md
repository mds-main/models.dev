# Review and maintenance on this fork

Run these commands from a trusted checkout of the fork's default branch. The helper uses Node.js and the authenticated GitHub CLI to **read** `mds-main/models.dev`. It never checks out or executes a contributor's code. No scheduled bot comments, closes issues, changes labels, dispatches jobs, or submits patches.

## Review a pull request

```sh
node scripts/review.mjs queue
node scripts/review.mjs pr 42
```

Replace the example number with a PR from the queue. The second command writes `pull-request.json` and `diff.patch` to a new private folder under the ignored `.sync/` directory and prints its path. It checks for a unique open head into `dev`, skips draft and automated sync branches, and rejects a changing head or base. Treat every part of the snapshot as untrusted data.

Read the diff against the trusted source, following [the review checklist](AGENTS.md#review-checklist) and [reviewer criteria](.opencode/agent/pr-reviewer.md). For optional OpenCode assistance, select an approved local model explicitly. The bundled profile defaults to a hosted model, so omit this step if you have no local provider.

```sh
snapshot=$(node scripts/review.mjs pr 42) &&
  PR_REVIEW_READY_FILE="$PWD/$snapshot/ready" opencode run --agent pr-reviewer \
    -m "${LOCAL_MODEL:?Set LOCAL_MODEL to your local provider/model}" \
    "Review the snapshot in $snapshot and draft findings for the maintainer."
```

Review the output manually. A `ready` file is a local suggestion only. Before sharing feedback, compare the snapshot's `sha` with `gh pr view 42 --repo mds-main/models.dev --json headRefOid`. Discard stale findings and start again if the commit changed. Only a maintainer can approve, post feedback or record a result. Remove private snapshots after use.

## Triage and fixes

- `node scripts/review.mjs queue [reviewer]` reports PRs awaiting review and flags old `reviewer: ready` labels against the latest commit's `pr-reviewer` status. The status must succeed for that specific PR. Reconfirm the head and status before correcting a label. A pending result can be retried after 30 minutes.
- The queue also flags 30 days of inactivity, or seven days without activity after the named reviewer's last feedback (default `mds-main`). Check for new activity before considering closure and let the author know they can reopen.
- The retry list contains up to three oldest automated missing-model issues at least one hour old, excluding OpenAI, already retried items and issues linked to closing PRs. For each, use `node scripts/review.mjs issue 123`, review the local `issue.json` against first-party sources and follow [the issue fixer](.opencode/agent/issue-fixer.md). Check for an existing fix first and mark reviewed retries with `fixer:retried` only after a real retry. The command also accepts issues from project collaborators or marked `fixer:run`.
- For a failed local check, reproduce once in a clean checkout. Use [the failure checklist](.opencode/agent/ci-fixer.md) with redacted logs. Check for an existing fix before making the smallest relevant change. Skip transient outages and missing credentials. No agent runs automatically.
- Inspect `git status --short` and `git diff` before committing a fix. Limit issue fixes to catalog TOMLs. Run `bun validate`, `bun run v1:check` for catalog edits, and the affected tests locally. Share evidence and results with a maintainer before publication.

Run `node --test scripts/review.test.mjs` to check the review rules without network access.
