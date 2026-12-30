import { classifyAutoMerge, parseNameStatus } from "../src/sync/auto-merge.js";

const base = process.argv[2] ?? "HEAD^";
const head = process.argv[3] ?? "HEAD";
const diff = Bun.spawnSync(["git", "diff", "--name-status", "--no-renames", base, head], {
  stdout: "pipe",
  stderr: "inherit",
});

if (diff.exitCode !== 0) process.exit(diff.exitCode ?? 1);

const loadPrevious = async (path: string) => {
  const file = Bun.spawnSync(["git", "show", `${base}:${path}`], {
    stdout: "pipe",
    stderr: "inherit",
  });
  if (file.exitCode !== 0) throw new Error(`Failed to read ${path} at ${base}`);
  return file.stdout.toString();
};

const decision = await classifyAutoMerge(parseNameStatus(diff.stdout.toString()), undefined, loadPrevious);
const summary = decision.safe
  ? `Within review thresholds: ${decision.created} created, ${decision.updated} updated, ${decision.deleted} deleted.`
  : `Manual review required: ${decision.reasons.join("; ")}.`;

console.log(summary);
