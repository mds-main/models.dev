import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectPatches } from "../script/sync-patches.js";

test("a failed provider cannot change the checkout or another provider's validated patch", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "patch-fixture-"));
  const file = (name: string) => path.join(root, name);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  try {
    await Bun.write(file("models/keep.toml"), "# baseline\n");
    await Bun.write(file("providers/ok/models/a.toml"), "# keep\n");
    await Bun.write(file("packages/core/script/sync-models.ts"), `
      if (!process.argv.includes("--no-issues") || await Bun.file("models/keep.toml").text() !== "# baseline\\n") process.exit(1);
      const id = process.argv[2];
      if (id === "broken") await Bun.write("models/keep.toml", "# invalid\\n");
      if (id === "outside") await Bun.write("providers/oops.ts", "invalid");
      if (id === "ok") await Bun.write("providers/ok/models/b.toml", 'schema = 2\\nname = "Test"\\n[capabilities]\\nreasoning = { supported = false }\\n');
      await Bun.write(".sync/model-sync-report.md", id);
    `);
    await Bun.write(file("packages/core/script/validate.ts"), `
      if (await Bun.file("models/keep.toml").text() !== "# baseline\\n") process.exit(1);
    `);
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "test baseline");
    await Bun.write(file("models/keep.toml"), "# staged change\n");
    git("add", "models/keep.toml");
    await Bun.write(file("models/keep.toml"), "# working change\n");

    expect(await collectPatches(["broken", "outside", "unchanged", "ok"], false, root)).toBe(false);
    const [run] = await readdir(file(".sync"));
    const out = file(`.sync/${run}`);
    expect((await readdir(out)).sort()).toEqual(["ok.md", "ok.patch", "summary.md", "unchanged.md"]);
    git("apply", "--check", path.join(out, "ok.patch"));
    expect(await Bun.file(path.join(out, "summary.md")).text()).toContain("unchanged: unchanged");
    expect(git("show", ":models/keep.toml")).toBe("# staged change\n");
    expect(await Bun.file(file("models/keep.toml")).text()).toBe("# working change\n");
    expect(await Bun.file(file("providers/ok/models/b.toml")).exists()).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
