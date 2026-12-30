import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"

function blocked(script, args, expected) {
  const result = spawnSync("bun", [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, npm_config_offline: "true" },
    timeout: 10000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 1)
  assert.match(result.stderr, expected)
}

test("deploy requires an explicit stage, upstream domain opt-in and credentials", () => {
  blocked("scripts/deploy.ts", ["--apply"], /Choose an explicit --stage/)
  blocked("scripts/deploy.ts", ["--apply", "--stage=dev"], /Only their owner/)
  blocked("scripts/deploy.ts", ["--apply", "--stage=staging"], /Required: CLOUDFLARE_API_TOKEN/)
})

test("SDK publication rejects a wrong package or invalid bump before any registry operation", () => {
  blocked("packages/sdk/script/publish.ts", ["--publish=wrong-package"], /Confirm the exact npm package/)
  blocked("packages/sdk/script/publish.ts", ["--bump=other"], /Invalid --bump/)
})
