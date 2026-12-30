#!/usr/bin/env bun
// Publishes @opencode-ai/models to npm, opencode-style:
// - the version is never stored in git: it is read from npm
//   plus a semver bump computed here (patch by default);
// - `--if-changed` (scheduled data releases) skips publishing when the
//   freshly generated snapshot payload is byte-identical to the one inside
//   the currently published tarball;
// - package.json is restored after publishing.
//
// Local preview by default. Only --publish=<exact package name> contacts npm.

import path from "node:path"
import { mkdtemp, rm } from "node:fs/promises"
import { parseArgs } from "node:util"
import { tmpdir } from "node:os"
import { $ } from "bun"
import { loadCatalog, snapshotPayload } from "./generate.ts"

const pkg = path.join(import.meta.dirname, "..")
const packageJsonPath = path.join(pkg, "package.json")
const packageJsonText = await Bun.file(packageJsonPath).text()
const packageJson = JSON.parse(packageJsonText)
const packageName: string = packageJson.name
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    bump: { type: "string", default: "patch" },
    publish: { type: "string" },
    "if-changed": { type: "boolean" },
  },
})
const bumpArg = values.bump
const ifChanged = values["if-changed"]
if (values.publish !== undefined && values.publish !== packageName) {
  throw new Error("Confirm the exact npm package name before publishing")
}

if (!["patch", "minor", "major"].includes(bumpArg)) {
  console.error(`Invalid --bump=${bumpArg}; expected patch, minor, or major`)
  process.exit(1)
}

async function currentVersion(): Promise<string> {
  return (await $`npm view ${packageName} version`.text()).trim()
}

function bump(version: string, kind: string): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => Number.parseInt(part, 10))
  if (kind === "major") return `${major + 1}.0.0`
  if (kind === "minor") return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** The `const data = ...` line of the published dist/snapshot.js, or undefined. */
async function publishedSnapshotLine(): Promise<string | undefined> {
  const directory = await mkdtemp(path.join(tmpdir(), "models-dev-publish-"))
  try {
    const tarball = (await $`npm pack ${packageName}@latest --pack-destination ${directory}`.cwd(directory).text())
      .trim()
      .split("\n")
      .at(-1)!
    await $`tar -xzf ${path.join(directory, tarball)} -C ${directory}`
    const file = Bun.file(path.join(directory, "package", "dist", "snapshot.js"))
    if (!(await file.exists())) return undefined
    const text = await file.text()
    return text.split("\n").find((line) => line.startsWith("const data = "))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

await $`bun run check`.cwd(path.join(pkg, "../.."))
if (values.publish === undefined) {
  await $`bun run build`.cwd(pkg)
  await $`npm pack --dry-run --ignore-scripts --offline`.cwd(pkg)
  console.log("Local package preview only. Version and snapshot comparison require an explicit release.")
  process.exit(0)
}

if (ifChanged) {
  const catalog = await loadCatalog()
  const fresh = `const data = /* @__PURE__ */ JSON.parse(${JSON.stringify(snapshotPayload(catalog))})`
  const published = await publishedSnapshotLine()
  if (published === fresh) {
    console.log("Snapshot unchanged since the published version; skipping publish")
    process.exit(0)
  }
}

const current = await currentVersion()
const next = bump(current, bumpArg)

console.log(`Publishing ${packageName}@${next} (${bumpArg} bump from ${current})`)

try {
  packageJson.version = next
  await Bun.write(packageJsonPath, JSON.stringify(packageJson, null, 2) + "\n")

  await $`npm publish --access public`.cwd(pkg)
  console.log(`Published ${packageName}@${next}`)
  if (!ifChanged) console.log(`Manual release tag: sdk-v${next}`)
} finally {
  await Bun.write(packageJsonPath, packageJsonText)
}
