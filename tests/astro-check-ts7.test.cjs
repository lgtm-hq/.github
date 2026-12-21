const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const {
  compareVersions,
  decide,
  parseRange,
  parseVersion,
  prBody,
  removeHoldRule,
  satisfies,
} = require("../scripts/renovate/astro-check-ts7.cjs");

// --- satisfies: npm semver range forms ------------------------------------

const cases = [
  // [range, version, expected]
  ["^5.0.0 || ^6.0.0", "6.0.3", true],
  ["^5.0.0 || ^6.0.0", "7.0.0", false],
  ["^5.0.0 || ^6.0.0", "7.1.2", false],
  ["^5.0.0 || ^6.0.0 || ^7.0.0", "7.1.2", true],
  ["^5.0.0 || ^6.0.0 || ^7.1.0", "7.0.4", false],
  ["^5.0.0 || ^6.0.0 || ^7.1.0", "7.1.2", true],
  ["^7", "7.9.0", true],
  ["^7", "8.0.0", false],
  ["^7.x", "7.0.0", true],
  ["^0.9.0", "0.9.12", true],
  ["^0.9.0", "0.10.0", false],
  ["^0.0.3", "0.0.4", false],
  ["^0.0", "0.0.9", true],
  ["^0.0", "0.1.0", false],
  ["~7.1.0", "7.1.9", true],
  ["~7.1.0", "7.2.0", false],
  ["~7", "7.5.0", true],
  ["~>7.1", "7.1.3", true],
  [">=5.0.0", "7.1.2", true],
  [">= 5.0.0 < 7", "7.0.0", false],
  [">= 5.0.0 < 7", "6.9.9", true],
  [">=5 <8", "7.1.2", true],
  [">=5 <7.0.0", "7.0.0", false],
  [">6", "7.0.0", true],
  [">6", "6.9.9", false],
  [">6.9", "7.0.0", true],
  [">7.1.2", "7.1.2", false],
  ["<=7", "7.9.9", true],
  ["<=7", "8.0.0", false],
  ["<=7.1", "7.1.9", true],
  ["<=7.1.2", "7.1.3", false],
  ["<7.1", "7.0.9", true],
  ["<7.1", "7.1.0", false],
  ["5 - 7", "7.9.0", true],
  ["5 - 7", "8.0.0", false],
  ["5.0.0 - 7.0.0", "7.0.0", true],
  ["5.0.0 - 7.0.0", "7.0.1", false],
  ["6.x || 7.x", "7.1.2", true],
  ["7.1", "7.1.2", true],
  ["7.1", "7.2.0", false],
  ["=7.1.2", "7.1.2", true],
  ["7.1.2", "7.1.3", false],
  ["*", "7.1.2", true],
  ["", "7.1.2", true],
  ["x", "7.1.2", true],
  [">=7.0.0-beta", "7.0.0", true],
  ["^7.0.0-rc.1", "7.1.2", true],
  ["<*", "7.1.2", false],
];

for (const [range, version, expected] of cases) {
  test(`satisfies(${JSON.stringify(version)}, ${JSON.stringify(range)}) is ${expected}`, () => {
    assert.equal(satisfies(version, range), expected);
  });
}

test("satisfies rejects pre-release candidates outright", () => {
  assert.equal(satisfies("7.1.0-beta", ">=7.0.0-0"), false);
  assert.equal(satisfies("7.2.0-dev.20261217.1", "*"), false);
});

test("parseRange throws on syntax it does not understand", () => {
  for (const range of [
    "^7.0.0 &&",
    "workspace:*",
    "npm:typescript@7",
    "7.0.0.0",
    "latest",
    ">=a.b.c",
    // A number after a wildcard is not valid npm semver.
    "7.x.3",
    "x.7.0",
    ">=x.7",
    "^7.x.0",
    "7.1.x-rc.1",
    // A bare operator would otherwise mean "any version".
    ">=",
    "^6.0.0 || >=",
    "^",
    "~",
    "<",
    ">= <8",
  ]) {
    assert.throws(() => parseRange(range), /unsupported/, range);
  }
});

test("compareVersions orders pre-releases before the release", () => {
  const order = [
    "7.0.0-alpha",
    "7.0.0-alpha.1",
    "7.0.0-beta",
    "7.0.0-beta.2",
    "7.0.0-beta.11",
    "7.0.0-rc.1",
    "7.0.0",
  ];
  for (let index = 1; index < order.length; index += 1) {
    assert.equal(
      compareVersions(parseVersion(order[index - 1]), parseVersion(order[index])),
      -1,
      order[index],
    );
  }
});

// --- decide ----------------------------------------------------------------

function checkPackument(latest, peerByVersion, extraTags = {}) {
  const versions = {};
  for (const [version, peer] of Object.entries(peerByVersion)) {
    versions[version] = peer === undefined ? {} : { peerDependencies: { typescript: peer } };
  }
  return { "dist-tags": { latest, ...extraTags }, versions };
}

const typescript = {
  "dist-tags": { latest: "7.1.2", beta: "7.1.0-beta", next: "7.2.0-dev.20261217.1" },
  versions: Object.fromEntries(
    [
      "5.9.3",
      "6.0.3",
      "7.0.0-beta",
      "7.0.4",
      "7.1.0-beta",
      "7.1.1-rc",
      "7.1.2",
      "7.2.0-dev.20261217.1",
    ].map((version) => [version, {}]),
  ),
};

test("decide keeps the hold for today's @astrojs/check 0.9.12", () => {
  const decision = decide(checkPackument("0.9.12", { "0.9.12": "^5.0.0 || ^6.0.0" }), typescript);
  assert.equal(decision.lift, false);
  assert.equal(decision.peerRange, "^5.0.0 || ^6.0.0");
});

test("decide lifts the hold when latest admits a stable TypeScript 7", () => {
  const decision = decide(
    checkPackument("0.10.0", { "0.10.0": "^5.0.0 || ^6.0.0 || ^7.0.0" }),
    typescript,
  );
  assert.equal(decision.lift, true);
  assert.equal(decision.typescriptLatest, "7.1.2");
  assert.equal(decision.checkVersion, "0.10.0");
});

test("decide keeps the hold when only an older TypeScript 7 is admitted", () => {
  // Renovate proposes typescript latest (7.1.2), which ~7.0.0 rejects.
  const decision = decide(checkPackument("0.10.0", { "0.10.0": "^5 || ^6 || ~7.0.0" }), typescript);
  assert.equal(decision.lift, false);
  assert.match(decision.reason, /does not admit typescript latest 7\.1\.2/);
});

test("decide ignores pre-release dist-tags of @astrojs/check", () => {
  const packument = checkPackument(
    "0.9.12",
    { "0.9.12": "^5.0.0 || ^6.0.0", "0.10.0-beta.1": "^7.0.0" },
    { beta: "0.10.0-beta.1" },
  );
  assert.equal(decide(packument, typescript).lift, false);
});

test("decide never lifts on a pre-release latest", () => {
  const packument = checkPackument("0.10.0-rc.1", { "0.10.0-rc.1": "^7.0.0" });
  const decision = decide(packument, typescript);
  assert.equal(decision.lift, false);
  assert.match(decision.reason, /not a stable version/);
});

test("decide ignores pre-release TypeScript dist-tags", () => {
  const preLatest = { "dist-tags": { latest: "7.1.1-rc", stable: "6.0.3" } };
  const decision = decide(checkPackument("0.10.0", { "0.10.0": ">=7.0.0-0" }), preLatest);
  assert.equal(decision.lift, false);
  assert.match(decision.reason, /not a stable version/);
});

test("decide keeps the hold while typescript latest is still 6", () => {
  const six = { "dist-tags": { latest: "6.0.3", next: "7.0.0-beta" } };
  const decision = decide(checkPackument("0.10.0", { "0.10.0": ">=6" }), six);
  assert.equal(decision.lift, false);
});

test("decide treats an empty peer range as absent", () => {
  for (const peer of ["", "   "]) {
    const decision = decide(checkPackument("0.10.0", { "0.10.0": peer }), typescript);
    assert.equal(decision.lift, false, JSON.stringify(peer));
    assert.match(decision.reason, /no typescript peer range/);
  }
});

test("decide keeps the hold when the peer range is missing", () => {
  const decision = decide(checkPackument("0.10.0", { "0.10.0": undefined }), typescript);
  assert.equal(decision.lift, false);
  assert.match(decision.reason, /no typescript peer range/);
});

test("decide keeps the hold when latest is missing from versions", () => {
  const decision = decide({ "dist-tags": { latest: "0.10.0" }, versions: {} }, typescript);
  assert.equal(decision.lift, false);
});

test("decide throws on an unparsable peer range", () => {
  assert.throws(
    () => decide(checkPackument("0.10.0", { "0.10.0": "workspace:^7" }), typescript),
    /unsupported/,
  );
});

// --- removeHoldRule -------------------------------------------------------

const preset = readFileSync("renovate-config.json", "utf8");
const presetHasHold = JSON.parse(preset).packageRules.some(
  (rule) => rule.allowedVersions === "<7" && rule.matchPackageNames?.[0] === "typescript",
);

test(
  "removeHoldRule removes only the hold from the real preset",
  { skip: !presetHasHold && "hold already lifted" },
  () => {
    const edited = removeHoldRule(preset);
    const before = JSON.parse(preset);
    const after = JSON.parse(edited);
    assert.equal(after.packageRules.length, before.packageRules.length - 1);
    assert.equal(
      after.packageRules.some((rule) => rule.allowedVersions === "<7"),
      false,
    );
    // Every remaining line is byte-identical: the edit only deletes lines.
    const removed = preset.split("\n").length - edited.split("\n").length;
    assert.ok(removed > 0);
    const editedLines = edited.split("\n");
    const originalLines = preset.split("\n");
    let cursor = 0;
    for (const line of editedLines) {
      while (cursor < originalLines.length && originalLines[cursor] !== line) {
        cursor += 1;
      }
      assert.ok(cursor < originalLines.length, `line not found in order: ${line}`);
      cursor += 1;
    }
    assert.equal(removeHoldRule(edited), null);
  },
);

const hold = {
  matchPackageNames: ["typescript"],
  allowedVersions: "<7",
  description: 'has "quotes" and {braces}',
};

function render(rules) {
  return `${JSON.stringify({ extends: ["x"], packageRules: rules, after: [{ a: 1 }] }, null, 2)}\n`;
}

test("removeHoldRule handles the hold as first, middle, last and only rule", () => {
  const a = { matchPackageNames: ["a"] };
  const b = { matchPackageNames: ["b"], description: "[not] a {rule}" };
  for (const rules of [[hold, a, b], [a, hold, b], [a, b, hold], [hold]]) {
    const edited = removeHoldRule(render(rules));
    assert.deepEqual(JSON.parse(edited), JSON.parse(render(rules.filter((rule) => rule !== hold))));
  }
});

test("removeHoldRule returns null without a hold and throws on two", () => {
  assert.equal(
    removeHoldRule(render([{ matchPackageNames: ["typescript"], allowedVersions: "<6" }])),
    null,
  );
  assert.throws(() => removeHoldRule(render([hold, hold])), /found 2/);
});

test("prBody links the issue and #103 and names the versions", () => {
  const body = prBody({
    lift: true,
    checkVersion: "0.10.0",
    peerRange: "^6.0.0 || ^7.0.0",
    typescriptLatest: "7.1.2",
  });
  assert.match(body, /issues\/105/);
  assert.match(body, /pull\/103/);
  assert.match(body, /0\.10\.0/);
  assert.match(body, /\*\*7\.1\.2\*\*/);
  // The PR is opened with GITHUB_TOKEN, so no check starts by itself (#109).
  assert.match(body, /- \[ \] Close and reopen this PR to start its checks/);
});
