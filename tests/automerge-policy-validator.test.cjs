// Org auto-merge policy: Renovate may auto-merge patch, digest, pin and
// pinDigest updates only, and never a minor or major update.
//
// Two layers are tested. scripts/ci/automerge-policy.jq is run the way
// validate-renovate-config.sh runs it, against the shipped preset and against
// edits that must fail. Then the preset's auto-merge rules are resolved in
// order, as Renovate does, for the dependencies the policy names.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const SAFE_TYPES = ["patch", "digest", "pin", "pinDigest"];
const REVIEWED_TYPES = ["minor", "major"];

// Returns { ok, violations } from scripts/ci/automerge-policy.jq.
function check(config) {
  const result = spawnSync("jq", ["-e", "-r", "-f", "scripts/ci/automerge-policy.jq"], {
    input: JSON.stringify(config),
    encoding: "utf8",
  });
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`jq failed: ${result.stderr}`);
  }
  const lines = result.stdout.trim().split("\n");
  const verdict = lines.pop();
  assert.equal(verdict, result.status === 0 ? "true" : "false");
  return { ok: result.status === 0, violations: lines };
}

function assertRejected(config, pattern) {
  const { ok, violations } = check(config);
  assert.equal(ok, false);
  assert.ok(
    violations.some((line) => pattern.test(line)),
    `expected a violation matching ${pattern}, got ${JSON.stringify(violations)}`,
  );
}

const preset = JSON.parse(readFileSync("renovate-config.json", "utf8"));
const clone = () => structuredClone(preset);

const isLgtmCi = (rule) => (rule.matchPackageNames ?? []).some((name) => /lgtm-ci/.test(name));
const isLintro = (rule) => (rule.matchPackageNames ?? []).includes("lintro");
const indexOfRule = (config, predicate) => {
  const index = config.packageRules.findIndex(predicate);
  assert.notEqual(index, -1, "the shipped preset no longer has the rule this test edits");
  return index;
};

// Edit one rule of a copy of the preset; `edit` returns the replacement rules.
function withRule(predicate, edit) {
  const config = clone();
  const index = indexOfRule(config, predicate);
  config.packageRules.splice(index, 1, ...edit(config.packageRules[index]));
  return config;
}

test("the shipped preset passes with no violations", () => {
  assert.deepEqual(check(preset), { ok: true, violations: [] });
});

test("lintro minor auto-merge is rejected", () => {
  const config = withRule(
    (rule) => isLintro(rule) && rule.automerge === true,
    (rule) => [{ ...rule, matchUpdateTypes: [...rule.matchUpdateTypes, "minor"] }],
  );
  assertRejected(config, /packageRules\[\d+\] auto-merges update types other than/);
  assertRejected(config, /lintro: no rule auto-merges patch/);
});

test("lgtm-ci minor or major auto-merge is rejected", () => {
  for (const type of REVIEWED_TYPES) {
    const config = withRule(
      (rule) => isLgtmCi(rule) && rule.automerge === true,
      (rule) => [{ ...rule, matchUpdateTypes: [...rule.matchUpdateTypes, type] }],
    );
    assertRejected(config, /packageRules\[\d+\] auto-merges update types other than/);
  }
});

test("auto-merge on the lgtm-ci group rule, for every update type, is rejected", () => {
  const config = withRule(
    (rule) => rule.groupName === "lgtm-ci",
    (rule) => [{ ...rule, automerge: true }],
  );
  assertRejected(config, /packageRules\[\d+\] auto-merges update types other than.*null/);
  assertRejected(config, /lgtm-ci: expected one group rule/);
});

test("dropping an lgtm-ci or lintro rule is rejected", () => {
  assertRejected(
    withRule(
      (rule) => isLgtmCi(rule) && rule.automerge === true,
      () => [],
    ),
    /lgtm-ci: no rule auto-merges patch/,
  );
  assertRejected(
    withRule(
      (rule) => isLgtmCi(rule) && rule.automerge === false,
      () => [],
    ),
    /lgtm-ci: no rule sets automerge false for minor and major/,
  );
  assertRejected(
    withRule(
      (rule) => isLintro(rule) && rule.automerge === true,
      () => [],
    ),
    /lintro: no rule auto-merges patch/,
  );
});

test("the unscoped minor and major rule must stay, unscoped", () => {
  const isGuard = (rule) =>
    rule.automerge === false &&
    !rule.matchPackageNames &&
    !rule.matchManagers &&
    (rule.matchUpdateTypes ?? []).includes("major");
  const pattern = /no unscoped rule sets automerge false for minor and major/;
  assertRejected(
    withRule(isGuard, () => []),
    pattern,
  );
  assertRejected(
    withRule(isGuard, (rule) => [{ ...rule, matchUpdateTypes: ["major"] }]),
    pattern,
  );
  assertRejected(
    withRule(isGuard, (rule) => [{ ...rule, matchManagers: ["npm"] }]),
    pattern,
  );
  assertRejected(
    withRule(isGuard, (rule) => [{ ...rule, enabled: false }]),
    pattern,
  );
});

test("update type lists that are missing, empty or patterns are rejected", () => {
  const pattern = /packageRules\[\d+\] auto-merges update types other than/;
  for (const matchUpdateTypes of [undefined, [], ["*"], ["!major"], ["/^(patch|minor)$/"]]) {
    const config = clone();
    config.packageRules.push({
      matchPackageNames: ["left-pad"],
      matchUpdateTypes,
      automerge: true,
    });
    assertRejected(config, pattern);
  }
});

test("auto-merge outside packageRules is rejected", () => {
  const pattern = /automerge is enabled outside packageRules at /;
  const edits = [
    (config) => (config.automerge = true),
    (config) => (config.vulnerabilityAlerts.automerge = true),
    (config) => (config.minor = { automerge: true }),
    (config) => (config.major = { automerge: true }),
    (config) => (config["github-actions"] = { automerge: true }),
    (config) => (config.npm = { minor: { automerge: true } }),
  ];
  for (const edit of edits) {
    const config = clone();
    edit(config);
    assertRejected(config, pattern);
  }
});

test("a narrower auto-merge rule and lock file maintenance are allowed", () => {
  const config = clone();
  config.packageRules.push({
    matchPackageNames: ["left-pad"],
    matchUpdateTypes: ["patch"],
    automerge: true,
  });
  config.lockFileMaintenance = { ...config.lockFileMaintenance, automerge: true };
  assert.equal(check(config).ok, true);
});

// Resolve `automerge` for one update the way Renovate does: every matching
// packageRules entry is applied in order, so the last one that sets it wins,
// and the default is false. Only rules that set `automerge` matter here.
const MODELLED = new Set(["matchManagers", "matchPackageNames", "matchUpdateTypes"]);
const automergeRules = preset.packageRules.filter((rule) => "automerge" in rule);

function matchesName(pattern, name) {
  if (pattern.startsWith("/")) {
    return new RegExp(pattern.slice(1, pattern.lastIndexOf("/"))).test(name);
  }
  assert.ok(!/[*?!]/.test(pattern), `glob ${pattern} is not modelled by this test`);
  return pattern === name;
}

function resolveAutomerge({ manager, name, updateType }) {
  let automerge = false;
  for (const rule of automergeRules) {
    if (rule.matchManagers && !rule.matchManagers.includes(manager)) continue;
    if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType)) continue;
    if (rule.matchPackageNames && !rule.matchPackageNames.some((p) => matchesName(p, name))) {
      continue;
    }
    automerge = rule.automerge;
  }
  return automerge;
}

test("rules that set automerge use only the matchers this test resolves", () => {
  for (const rule of automergeRules) {
    for (const key of Object.keys(rule).filter((name) => name.startsWith("match"))) {
      assert.ok(MODELLED.has(key), `${key} on an automerge rule is not modelled by this test`);
    }
  }
});

test("only patch-level updates resolve to auto-merge, for every dependency", () => {
  const dependencies = [
    { manager: "pep621", name: "lintro" },
    { manager: "dockerfile", name: "ghcr.io/lgtm-hq/py-lintro" },
    { manager: "github-actions", name: "ghcr.io/lgtm-hq/py-lintro" },
    { manager: "github-actions", name: "lgtm-hq/lgtm-ci" },
    { manager: "github-actions", name: "lgtm-hq/lgtm-ci/.github/workflows/reusable-validate.yml" },
    { manager: "custom.regex", name: "lgtm-hq/lgtm-ci" },
    { manager: "github-actions", name: "actions/checkout" },
    { manager: "custom.regex", name: "ubuntu" },
    { manager: "npm", name: "typescript" },
    { manager: "cargo", name: "serde" },
    { manager: "uv", name: "pytest" },
  ];
  for (const dependency of dependencies) {
    for (const updateType of SAFE_TYPES) {
      assert.equal(
        resolveAutomerge({ ...dependency, updateType }),
        true,
        `${dependency.manager} ${dependency.name} ${updateType}`,
      );
    }
    for (const updateType of [...REVIEWED_TYPES, "replacement", "rollback", "bump"]) {
      assert.equal(
        resolveAutomerge({ ...dependency, updateType }),
        false,
        `${dependency.manager} ${dependency.name} ${updateType}`,
      );
    }
  }
});
