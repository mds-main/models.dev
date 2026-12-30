#!/usr/bin/env bun
// Preflight without cloud access. Only an explicit stage + --apply can deploy.
import { parseArgs } from "node:util"
import { $ } from "bun"

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    stage: { type: "string" },
    apply: { type: "boolean" },
    "upstream-domains": { type: "boolean" },
  },
})
const stage = values.stage
if (stage && !/^[a-z][a-z0-9-]*$/.test(stage)) throw new Error("Invalid stage")
if (values.apply) {
  if (!stage) throw new Error("Choose an explicit --stage=<name>")
  if (stage === "dev" && !values["upstream-domains"]) {
    throw new Error("dev binds models.dev and models.opencode.ai. Only their owner may use --upstream-domains.")
  }
  for (const key of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_DEFAULT_ACCOUNT_ID"]) {
    if (!process.env[key]?.trim()) throw new Error(`Required: ${key}`)
  }
}

await $`bun run check`
if (values.apply && stage) {
  // The SST config builds the assets before deploying.
  await $`bun run sst deploy --stage=${stage}`
} else {
  await $`bun run build:web`
  console.log("Built packages/web/dist locally. No deployment requested.")
}
