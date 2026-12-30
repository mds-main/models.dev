import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyAutoMerge, type CatalogChange } from "../src/sync/auto-merge.js";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// Check the *actual* staged changes, including every newly created path, before saving a patch.
async function review(dir: string, id: string) {
  const fields = git(dir, "diff", "--cached", "--raw", "--no-renames", "-z").split("\0");
  const changes: CatalogChange[] = [];
  const prefix = `providers/${id}/models/`;
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [before, after] = fields[i]!.slice(1).split(" ");
    const file = fields[i + 1]!;
    if (!/^(models|providers)\/[^\x00-\x1f]+\.toml$/.test(file)
      || ![before, after].every((mode) => ["000000", "100644", "120000"].includes(mode!))) {
      throw new Error(`Unexpected catalog change: ${file}`);
    }
    if (after === "120000") {
      const link = path.join(dir, file);
      const target = await readlink(link);
      const resolved = path.relative(await realpath(path.join(dir, "providers")), await realpath(link));
      if (path.isAbsolute(target) || !target.endsWith(".toml") || !resolved.endsWith(".toml")
        || resolved.startsWith(`..${path.sep}`) || path.isAbsolute(resolved)) {
        throw new Error(`Unsafe catalog symlink: ${file}`);
      }
    }
    changes.push({ path: file, status: before === "000000" ? "created" : after === "000000" ? "deleted" : "updated" });
  }
  if (!changes.length) return "unchanged";
  execFileSync(process.execPath, ["./packages/core/script/validate.ts"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  const { reasons, created, deleted } = await classifyAutoMerge(
    changes,
    (file) => readFile(path.join(dir, file), "utf8"),
    async (file) => git(dir, "show", `HEAD:${file}`),
  );
  const previous = git(dir, "ls-tree", "-r", "--name-only", "HEAD", "--", prefix)
    .split("\n").filter((file) => file.endsWith(".toml")).length;
  if (changes.some(({ path }) => !path.startsWith(prefix))) reasons.push(`changes outside ${prefix}`);
  if (previous + created - deleted <= 0) reasons.push("no models left");
  if (deleted * 2 > previous) reasons.push("over half the models removed");
  return reasons.length ? `manual review required: ${reasons.join("; ")}` : "within review thresholds";
}

// Pin one committed base. Each provider has its own disposable clone, so even a failed sync
// cannot contaminate the next patch or touch staged, unstaged or untracked catalog edits.
export async function collectPatches(ids: readonly string[], newOnly: boolean, source = process.cwd()) {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE) {
    throw new Error("Run patch collection outside Git hooks with a normal checkout");
  }
  if (!ids.every((id) => /^[a-z0-9][a-z0-9-]*$/.test(id))) throw new Error("Invalid provider ID");
  const base = git(source, "rev-parse", "HEAD").trim();
  const reports = path.join(source, ".sync");
  await mkdir(reports, { recursive: true });
  const out = await mkdtemp(path.join(reports, "patches-"));
  console.log(`Sync reports: ${out}`);
  const summary = [`Catalog base: ${base}`, ""];
  let success = true;
  for (const id of ids) {
    const dir = await mkdtemp(path.join(tmpdir(), "models-sync-"));
    try {
      git(source, "clone", "--quiet", "--no-checkout", "--no-hardlinks", source, dir);
      git(dir, "checkout", "--quiet", "--detach", base);
      for (const deps of ["node_modules", "packages/core/node_modules"]) {
        const modules = path.join(source, deps);
        if (existsSync(modules)) await symlink(modules, path.join(dir, deps), "dir");
      }
      execFileSync(process.execPath, ["./packages/core/script/sync-models.ts", id, "--no-issues", ...(newOnly ? ["--new-only"] : [])],
        { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
      git(dir, "add", "--", "models", "providers");
      const status = await review(dir, id);
      const report = await readFile(path.join(dir, ".sync/model-sync-report.md"), "utf8");
      await writeFile(path.join(out, `${id}.md`), `${report}\nReview: ${status}\n`);
      if (status !== "unchanged") {
        await writeFile(path.join(out, `${id}.patch`), git(dir, "diff", "--cached", "--binary", "--no-renames"));
      }
      summary.push(`- ${id}: ${status}`);
    } catch (error) {
      success = false;
      console.error(id, error instanceof Error ? error.message : error);
      summary.push(`- ${id}: failed, see terminal diagnostics`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  await writeFile(path.join(out, "summary.md"), summary.join("\n") + "\n");
  console.log(summary.join("\n"));
  return success;
}
