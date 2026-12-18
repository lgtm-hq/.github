const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

// Runs scripts/ci/typescript-hold.jq the way validate-renovate-config.sh does.
function passes(config) {
  const result = spawnSync("jq", ["-e", "-f", "scripts/ci/typescript-hold.jq"], {
    input: JSON.stringify(config),
    encoding: "utf8",
  });
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`jq failed: ${result.stderr}`);
  }
  return result.status === 0;
}

const preset = JSON.parse(readFileSync("renovate-config.json", "utf8"));
const isTsRule = (rule) =>
  (rule.matchPackageNames ?? []).includes("typescript") && "allowedVersions" in rule;
const hold = preset.packageRules.find(isTsRule) ?? {
  description: "Hold TypeScript below 7 (https://github.com/withastro/astro/issues/17268).",
  matchRepositories: [
    "lgtm-hq/ai-skills",
    "lgtm-hq/holy-grail",
    "lgtm-hq/lgtm-ci",
    "lgtm-hq/podex",
    "lgtm-hq/py-lintro",
    "lgtm-hq/Rustume",
  ],
  matchFileNames: ["package.json", "apps/site/package.json", "frontend/package.json"],
  matchPackageNames: ["typescript"],
  allowedVersions: "<7",
};
const others = preset.packageRules.filter((rule) => !isTsRule(rule));

function withRules(...extra) {
  return { ...preset, packageRules: [...others, ...extra] };
}

test("the exact scoped hold passes", () => {
  assert.equal(passes(withRules(hold)), true);
});

test("no typescript version rule at all passes (hold lifted)", () => {
  assert.equal(passes(withRules()), true);
});

test("an unscoped <7.0.0 hold does not pass as absent", () => {
  assert.equal(
    passes(withRules({ matchPackageNames: ["typescript"], allowedVersions: "<7.0.0" })),
    false,
  );
});

test("a hold that also names tsx does not pass as absent", () => {
  assert.equal(passes(withRules({ ...hold, matchPackageNames: ["typescript", "tsx"] })), false);
});

test("a wrongly scoped hold fails", () => {
  assert.equal(passes(withRules({ ...hold, matchFileNames: ["package.json"] })), false);
  assert.equal(passes(withRules({ ...hold, matchRepositories: undefined })), false);
});

test("two holds fail", () => {
  assert.equal(passes(withRules(hold, hold)), false);
});

test("typescript rules without allowedVersions are not holds", () => {
  assert.equal(passes(withRules({ matchPackageNames: ["typescript"], groupName: "ts" })), true);
});
