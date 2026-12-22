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
  assertRejected(config, /lgtm-ci: expected exactly one group rule/);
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

// Package name patterns as the preset uses them: /regex/, an exact name, or a
// glob where a trailing `/**` (or a bare `**`) crosses slashes and any other
// run of `*` stays inside one path segment.
function matchesName(pattern, name) {
  if (pattern.startsWith("/")) {
    return new RegExp(pattern.slice(1, pattern.lastIndexOf("/"))).test(name);
  }
  assert.ok(!/[?![\]{}]/.test(pattern), `glob ${pattern} is not modelled by this test`);
  if (pattern === "**") return true;
  const deep = pattern.endsWith("/**");
  const body = (deep ? pattern.slice(0, -2) : pattern)
    .split(/\*+/)
    .map((part) => part.replace(/[.+^$()|\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${body}${deep ? ".*" : ""}$`).test(name);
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

// A preset can enable auto-merge without an `automerge` key in this file.
test("extends in a packageRules entry is rejected", () => {
  const config = clone();
  // Passed the first version of the check while Renovate resolved lintro
  // minor and major updates to automerge: true.
  config.packageRules.push({
    matchPackageNames: ["lintro"],
    matchUpdateTypes: ["minor", "major"],
    extends: [":automergeAll"],
  });
  assertRejected(
    config,
    new RegExp(
      `extends is not allowed outside the top level, found at packageRules\\.${
        config.packageRules.length - 1
      }\\.extends$`,
    ),
  );
});

test("extends is rejected in every nested block, whatever it names", () => {
  const pattern = /extends is not allowed outside the top level, found at /;
  const edits = [
    (config) => (config.packageRules[0].extends = [":automergeMinor"]),
    (config) => (config.packageRules[0].extends = ["config:best-practices"]),
    (config) => (config.packageRules[0].extends = []),
    (config) => (config.lockFileMaintenance.extends = [":automergeAll"]),
    (config) => (config.vulnerabilityAlerts.extends = [":automergeAll"]),
    (config) => (config.minor = { extends: [":automergeMinor"] }),
    (config) => (config["github-actions"] = { extends: [":automergeAll"] }),
    (config) => (config.npm = { major: { extends: [":automergeMajor"] } }),
  ];
  for (const edit of edits) {
    const config = clone();
    edit(config);
    assertRejected(config, pattern);
  }
});

test("the top-level extends must be exactly the reviewed preset", () => {
  const pattern = /top-level extends must be exactly \["config:best-practices"\]/;
  const values = [
    ["config:best-practices", ":automergeAll"],
    [":automergeMinor", "config:best-practices"],
    ["config:best-practices", "local>lgtm-hq/.github:other"],
    ["config:recommended"],
    [],
    undefined,
    "config:best-practices",
  ];
  for (const value of values) {
    const config = clone();
    config.extends = value;
    assertRejected(config, pattern);
  }
});

const isLgtmCiGroup = (rule) => rule.groupName === "lgtm-ci";

test("the lgtm-ci group rule must keep its exact matchers, name and slug", () => {
  const pattern = /lgtm-ci: expected exactly one group rule/;
  const edits = [
    // Passed the first version of the check: a pattern that no longer
    // matches lgtm-hq/lgtm-ci at all.
    (rule) => [{ ...rule, matchPackageNames: ["lgtm-hq/lgtm-ci-tools"] }],
    (rule) => [{ ...rule, matchPackageNames: ["/^lgtm-hq\\/lgtm-ci-tools/"] }],
    (rule) => [{ ...rule, matchPackageNames: [...rule.matchPackageNames, "lgtm-hq/other"] }],
    (rule) => [{ ...rule, matchManagers: ["github-actions"] }],
    (rule) => [{ ...rule, matchManagers: ["custom.regex"] }],
    (rule) => [{ ...rule, matchManagers: [...rule.matchManagers, "npm"] }],
    (rule) => [{ ...rule, matchUpdateTypes: ["major"] }],
    (rule) => [{ ...rule, matchFileNames: [".github/workflows/ci.yml"] }],
    (rule) => [{ ...rule, groupSlug: "lgtm-ci-pins" }],
    (rule) => [{ ...rule, groupSlug: undefined }],
    (rule) => [{ ...rule, groupName: "lgtm-ci pins" }],
    // A second rule that splits one manager into another branch.
    (rule) => [rule, { ...rule, matchManagers: ["custom.regex"], groupSlug: "lgtm-ci-tooling" }],
    (rule) => [rule, { ...rule, matchManagers: ["github-actions"] }],
  ];
  for (const edit of edits) {
    assertRejected(withRule(isLgtmCiGroup, edit), pattern);
  }
});

test("narrowed lgtm-ci and lintro auto-merge rules are rejected", () => {
  const narrowings = [
    (rule) => [{ ...rule, matchManagers: ["github-actions"] }],
    (rule) => [{ ...rule, matchPackageNames: ["lgtm-hq/lgtm-ci-tools"] }],
    (rule) => [{ ...rule, matchFileNames: [".github/workflows/ci.yml"] }],
  ];
  for (const narrow of narrowings) {
    assertRejected(
      withRule((rule) => isLgtmCi(rule) && rule.automerge === true, narrow),
      /lgtm-ci: no rule auto-merges patch/,
    );
    assertRejected(
      withRule((rule) => isLgtmCi(rule) && rule.automerge === false, narrow),
      /lgtm-ci: no rule sets automerge false for minor and major/,
    );
  }
  assertRejected(
    withRule(
      (rule) => isLintro(rule) && rule.automerge === true,
      (rule) => [{ ...rule, matchManagers: ["npm"] }],
    ),
    /lintro: no rule auto-merges patch/,
  );
});

// Resolve the group for one update: each matching packageRules entry is
// applied in order, so the last one that sets groupName or groupSlug wins.
// Renovate builds the branch name from the slug, so two pins share a pull
// request only when both resolve to the same group and slug.
const GROUP_MODELLED = new Set([...MODELLED, "matchDatasources"]);
const setsGroup = (rule) => "groupName" in rule || "groupSlug" in rule;

function resolveGroup(rules, { manager, datasource, name, updateType }) {
  const group = {};
  for (const rule of rules.filter(setsGroup)) {
    if (rule.matchManagers && !rule.matchManagers.includes(manager)) continue;
    if (rule.matchDatasources && !rule.matchDatasources.includes(datasource)) continue;
    if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType)) continue;
    if (rule.matchPackageNames && !rule.matchPackageNames.some((p) => matchesName(p, name))) {
      continue;
    }
    if ("groupName" in rule) group.groupName = rule.groupName;
    if ("groupSlug" in rule) group.groupSlug = rule.groupSlug;
  }
  return group;
}

// The two ways an lgtm-ci pin reaches Renovate: `uses:` lines through the
// github-actions manager, tooling-ref and checkout ref pins through the
// custom regex managers.
const LGTM_CI_PINS = [
  { manager: "github-actions", datasource: "github-tags", name: "lgtm-hq/lgtm-ci" },
  { manager: "custom.regex", datasource: "github-releases", name: "lgtm-hq/lgtm-ci" },
];

test("rules that set a group use only the matchers this test resolves", () => {
  for (const rule of preset.packageRules.filter(setsGroup)) {
    for (const key of Object.keys(rule).filter((name) => name.startsWith("match"))) {
      assert.ok(GROUP_MODELLED.has(key), `${key} on a group rule is not modelled by this test`);
    }
  }
});

test("lgtm-ci workflow and tooling pins resolve to the same group, slug and decision", () => {
  for (const updateType of [...SAFE_TYPES, ...REVIEWED_TYPES]) {
    const [workflow, tooling] = LGTM_CI_PINS.map((pin) => ({
      ...resolveGroup(preset.packageRules, { ...pin, updateType }),
      automerge: resolveAutomerge({ ...pin, updateType }),
    }));
    const expected = {
      groupName: "lgtm-ci",
      groupSlug: "lgtm-ci",
      automerge: SAFE_TYPES.includes(updateType),
    };
    assert.deepEqual(workflow, expected, `github-actions ${updateType}`);
    assert.deepEqual(tooling, expected, `custom.regex ${updateType}`);
  }
});

test("the group resolver sees a split when the lgtm-ci group rule is loosened", () => {
  const loosened = withRule(isLgtmCiGroup, (rule) => [
    { ...rule, matchPackageNames: ["lgtm-hq/lgtm-ci-tools"] },
  ]);
  const [workflow, tooling] = LGTM_CI_PINS.map((pin) =>
    resolveGroup(loosened.packageRules, { ...pin, updateType: "patch" }),
  );
  assert.deepEqual(workflow, { groupName: "github-actions" });
  assert.deepEqual(tooling, {});
});

test("the name matcher follows the preset's glob and regex forms", () => {
  assert.equal(matchesName("**", "lgtm-hq/lgtm-ci"), true);
  assert.equal(matchesName("@vitest/**", "@vitest/coverage-v8"), true);
  assert.equal(matchesName("@vitest/**", "vitest"), false);
  assert.equal(matchesName("pytest-**", "pytest-cov"), true);
  assert.equal(matchesName("pytest-**", "pytest"), false);
  assert.equal(matchesName("lintro", "lintro-tools"), false);
  assert.equal(matchesName("/^lgtm-hq\\/lgtm-ci/", "lgtm-hq/lgtm-ci"), true);
  assert.equal(matchesName("/^lgtm-hq\\/lgtm-ci/", "other/lgtm-hq/lgtm-ci"), false);
});
