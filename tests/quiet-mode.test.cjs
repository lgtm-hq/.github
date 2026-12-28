// Quiet mode: routine updates wait for Dependency Dashboard approval, security
// updates do not. The preset's rules are resolved in order, as Renovate does,
// for repositories inside and outside quiet mode.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const preset = JSON.parse(readFileSync("renovate-config.json", "utf8"));
const quiet = JSON.parse(readFileSync("renovate-quiet.json", "utf8"));

const UPDATE_TYPES = ["major", "minor", "patch", "digest", "pin", "lockFileMaintenance"];

// Renovate's own default for the vulnerabilityAlerts object. Renovate applies
// it, merged with the preset's object, on top of every package rule.
const SECURITY_DEFAULTS = { dependencyDashboardApproval: false };

// Repository patterns are either /regex/ or an exact name in this preset.
const matchesRepository = (patterns, repository) =>
  patterns.some((pattern) =>
    pattern.startsWith("/")
      ? new RegExp(pattern.slice(1, pattern.lastIndexOf("/"))).test(repository)
      : pattern === repository,
  );

// Returns whether an update waits for approval. A rule that sets approval may
// be limited by repository only, so that it covers every kind of update.
function waits({ repository, extraPreset = {}, security = false }) {
  const config = { ...preset, ...extraPreset };
  let approval = config.dependencyDashboardApproval === true;
  for (const rule of config.packageRules) {
    if (!("dependencyDashboardApproval" in rule)) continue;
    const limits = Object.keys(rule).filter((key) => /^(match|exclude)/.test(key));
    assert.deepEqual(limits, ["matchRepositories"], "approval must not depend on the update");
    if (matchesRepository(rule.matchRepositories, repository)) {
      approval = rule.dependencyDashboardApproval;
    }
  }
  if (!security) return approval;
  return { ...SECURITY_DEFAULTS, ...config.vulnerabilityAlerts }.dependencyDashboardApproval;
}

for (const suffix of ["sandbox", "lab", "scratch", "canary", "ops", "infra"]) {
  test(`-${suffix} repositories hold routine updates but not security updates`, () => {
    const repository = `lgtm-hq/example-${suffix}`;
    assert.equal(waits({ repository }), true);
    assert.equal(waits({ repository, security: true }), false);
  });
}

test("other repositories are not held", () => {
  for (const name of [
    "example",
    "example-plugins",
    "laboratory",
    "ops-example",
    "example-ops-ui",
  ]) {
    assert.equal(waits({ repository: `lgtm-hq/${name}` }), false, name);
  }
});

test("the opt-in preset holds routine updates but not security updates", () => {
  const repository = "lgtm-hq/example";
  assert.equal(waits({ repository, extraPreset: quiet }), true);
  assert.equal(waits({ repository, extraPreset: quiet, security: true }), false);
});

test("no update type carries its own approval setting", () => {
  for (const type of UPDATE_TYPES) {
    for (const config of [preset, quiet]) {
      assert.equal(config[type]?.dependencyDashboardApproval, undefined, type);
    }
  }
});
