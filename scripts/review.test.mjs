import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareIssue, preparePull, retries, reviewQueue } from "./review.mjs";

const now = Date.parse("2026-03-10T00:00:00Z");
const before = days => new Date(now - days * 86_400_000).toISOString();
const labels = (...names) => names.map(name => ({ name }));
const pr = { number: 42, state: "open", base: { ref: "dev", sha: "base" }, head: { ref: "update", sha: "head" },
  updated_at: before(8), user: { login: "tester" }, labels: labels("reviewer: ready") };
const issue = { number: 3, state: "open", created_at: before(1),
  labels: labels("automation", "model-sync", "missing-model", "provider:test") };

test("PR context refuses drafts, shared heads and changed patches", () => {
  const snapshot = (pulls, next = pr) => preparePull(42, pulls, () => "patch", () => next);
  assert.throws(() => snapshot([{ ...pr, draft: true }]));
  assert.throws(() => snapshot([pr, { ...pr, number: 43 }]));
  assert.throws(() => snapshot([pr], { ...pr, head: { ref: "update", sha: "new" } }));
  assert.throws(() => snapshot([pr], { ...pr, base: { ref: "dev", sha: "new" } }));
  assert.equal(snapshot([pr])["pull-request.json"].sha, "head");
});

test("actions depend on the exact PR, head status, feedback and activity", () => {
  const status = { context: "pr-reviewer", state: "success", description: "PR #42: clear" };
  const actions = (p, statuses) => reviewQueue([p], statuses, { 42: Date.parse(before(8)) }, now)[0]?.tasks;
  assert.deepEqual(actions(pr, { head: [status] }), ["unanswered feedback for 7 days"]);
  assert.deepEqual(actions({ ...pr, updated_at: before(1) }, { head: [status] }), undefined);
  assert.deepEqual(actions(pr, { head: [{ ...status, description: "PR #43: clear" }] }),
    ["remove stale ready label", "review", "unanswered feedback for 7 days"]);
  assert.deepEqual(actions({ ...pr, updated_at: before(31) }, { head: [status] }), ["inactive for 30 days"]);
  assert.deepEqual(actions({ ...pr, updated_at: before(1), labels: [] }, { head: [status] }), ["restore ready label"]);
});

test("issue intake respects authorization and exclusions", () => {
  assert.throws(() => prepareIssue({ ...issue, labels: [] }));
  assert.throws(() => prepareIssue({ ...issue, labels: labels("provider:openai", "fixer:run") }));
  assert.equal(prepareIssue(issue)["issue.json"].number, 3);
});

test("retry up to three oldest eligible issues without existing PRs", () => {
  const issues = Array.from({ length: 10 }, (_, number) => ({ ...issue, number, created_at: before(number) }));
  issues[9].labels = [...issue.labels, { name: "fixer:retried" }];
  issues[8].labels = [...issue.labels, { name: "provider:openai" }];
  assert.deepEqual(retries(issues, n => n === 7, now), [6, 5, 4]);
  assert.deepEqual(retries(issues.slice(0, 1), () => false, now), []);
});
