// Local triage only. Never check out a contributor branch, post feedback, or run an agent.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repo = "mds-main/models.dev";
const day = 86_400_000;
const ready = "reviewer: ready";
const has = (item, label) => item.labels.some(l => l.name === label);
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const get = path => JSON.parse(gh("api", "--method", "GET", "repos/" + repo + "/" + path));
const list = path => JSON.parse(gh("api", "--method", "GET", "--paginate", "--slurp",
  "repos/" + repo + "/" + path + (path.includes("?") ? "&" : "?") + "per_page=100")).flat();

function eligible(pr, pulls) {
  return pr.state === "open" && pr.base.ref === "dev" && !pr.draft &&
    !pr.head.ref.startsWith("automation/sync-models-") &&
    pulls.filter(p => p.base.ref === "dev" && p.head.sha === pr.head.sha).length === 1;
}

export function reviewQueue(pulls, statuses, feedback, now = Date.now()) {
  const rows = [];
  for (const pr of pulls) {
    const { number, head } = pr;
    const updated = Date.parse(pr.updated_at);
    const last = feedback[number];
    const status = statuses[head.sha]?.find(s => s.context === "pr-reviewer");
    const state = status?.description?.startsWith("PR #" + number + ":") ? status.state : undefined;
    const tasks = [];
    if (has(pr, ready) && state !== "success") tasks.push("remove stale ready label");
    if (eligible(pr, pulls)) {
      if (state === "success" && !has(pr, ready)) tasks.push("restore ready label");
      if (!state || state === "error" || (state === "pending" && Date.parse(status.created_at) <= now - 1_800_000))
        tasks.push("review");
    }
    if (updated < now - 30 * day) tasks.push("inactive for 30 days");
    else if (last && last < now - 7 * day && updated <= last) tasks.push("unanswered feedback for 7 days");
    if (tasks.length) rows.push({ number, sha: head.sha, tasks });
  }
  return rows;
}

export function retries(issues, hasPull, now = Date.now()) {
  const selected = [];
  for (const item of [...issues].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    if (item.pull_request || !(Date.parse(item.created_at) <= now - 3_600_000)) continue;
    if (!["automation", "model-sync", "missing-model"].every(label => has(item, label))) continue;
    if (!item.labels.some(l => /^provider:.+/.test(l.name)) || has(item, "provider:openai") ||
        has(item, "fixer:retried") || hasPull(item.number)) continue;
    selected.push(item.number);
    if (selected.length === 3) break;
  }
  return selected;
}

function hasClosingPull(number) {
  const query = 'query($number:Int!){repository(owner:"mds-main",name:"models.dev"){issue(number:$number){closedByPullRequestsReferences(first:1,includeClosedPrs:true){totalCount}}}}';
  const result = JSON.parse(gh("api", "graphql", "-f", "query=" + query, "-F", "number=" + number));
  return result.data.repository.issue.closedByPullRequestsReferences.totalCount > 0;
}

function queue(reviewer) {
  const pulls = list("pulls?state=open");
  const statuses = {}, feedback = {};
  for (const { number, head, updated_at } of pulls) {
    statuses[head.sha] ??= list("commits/" + head.sha + "/statuses");
    const age = Date.now() - Date.parse(updated_at);
    if (age <= 7 * day || age > 30 * day) continue;
    const comments = [...list("issues/" + number + "/comments"), ...list("pulls/" + number + "/comments"),
      ...list("pulls/" + number + "/reviews")];
    feedback[number] = Math.max(0, ...comments.filter(c => c.user?.login === reviewer)
      .map(c => Date.parse(c.submitted_at ?? c.updated_at) || 0));
  }
  const issues = list("issues?state=open&labels=automation,model-sync,missing-model");
  return { pulls: reviewQueue(pulls, statuses, feedback), retryIssues: retries(issues, hasClosingPull) };
}

export function preparePull(number, pulls, patch, refresh) {
  const pr = pulls.find(p => p.number === number);
  if (!pr || !eligible(pr, pulls)) throw new Error("Expected an open, non-draft, non-sync PR with a unique head into dev.");
  const diff = patch();
  const current = refresh();
  if (!diff.trim() || current.head.sha !== pr.head.sha || current.base.sha !== pr.base.sha || !eligible(current, pulls))
    throw new Error("Missing patch or PR changed. Prepare it again.");
  const { title, body, user, base, head } = current;
  return { "pull-request.json": { number, title, body, author: user.login, base: base.ref, head: head.ref, sha: head.sha },
    "diff.patch": diff };
}

export function prepareIssue(issue) {
  if (issue.pull_request || issue.state !== "open" || has(issue, "provider:openai") ||
      !(has(issue, "fixer:run") || ["OWNER", "MEMBER", "COLLABORATOR"].includes(issue.author_association) ||
        ["automation", "model-sync", "missing-model"].every(label => has(issue, label))))
    throw new Error("Expected an eligible open catalog issue.");
  const { number, title, body, labels } = issue;
  return { "issue.json": { number, title, body, labels: labels.map(l => l.name) } };
}

function main([command, arg, ...extra]) {
  const usage = "node scripts/review.mjs queue [reviewer] | pr NUMBER | issue NUMBER";
  if (extra.length) throw new Error(usage);
  if (command === "queue") return console.log(JSON.stringify(queue(arg ?? "mds-main"), null, 2));
  if (!["pr", "issue"].includes(command) || !/^[1-9]\d{0,9}$/.test(arg)) throw new Error(usage);
  const files = command === "issue" ? prepareIssue(get("issues/" + arg)) :
    preparePull(Number(arg), list("pulls?state=open&base=dev"),
      () => gh("pr", "diff", arg, "--repo", repo, "--patch", "--color", "never"), () => get("pulls/" + arg));
  mkdirSync(".sync", { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(".sync/review-" + command + "-" + arg + "-");
  for (const [name, data] of Object.entries(files))
    writeFileSync(dir + "/" + name, typeof data === "string" ? data : JSON.stringify(data, null, 2),
      { mode: 0o600, flag: "wx" });
  console.log(dir);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
