// Drives scripts/ci/lift-typescript-7-hold-pr.sh against a stubbed `gh`
// (tests/fixtures/gh-stub/gh) that keeps refs, commits and PRs in a JSON file.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, writeFileSync, chmodSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const SCRIPT = path.resolve("scripts/ci/lift-typescript-7-hold-pr.sh");
const STUB_DIR = path.resolve("tests/fixtures/gh-stub");
const BRANCH = "automation/lift-typescript-7-hold";

chmodSync(path.join(STUB_DIR, "gh"), 0o755);

const hold = { matchPackageNames: ["typescript"], allowedVersions: "<7" };
const config = (rules) => `${JSON.stringify({ packageRules: rules }, null, 2)}\n`;
const WITH_HOLD = config([{ matchPackageNames: ["a"] }, hold]);
const WITHOUT_HOLD = config([{ matchPackageNames: ["a"] }]);

function blobSha(content) {
  return createHash("sha1")
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest("hex");
}

// Add a commit whose renovate-config.json is `content`; return its SHA.
function addCommit(state, content, parents = []) {
  const blob = blobSha(content);
  const tree = `tree${Object.keys(state.trees).length}`;
  const sha = createHash("sha1").update(`${content}${parents.join()}${tree}`).digest("hex");
  state.blobs[blob] = content;
  state.trees[tree] = blob;
  state.commits[sha] = { tree, parents };
  return sha;
}

function baseState() {
  const state = { refs: {}, commits: {}, trees: {}, blobs: {}, prs: [] };
  state.refs.main = addCommit(state, WITH_HOLD);
  return state;
}

function run(state) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lift-ts7-"));
  const statePath = path.join(dir, "state.json");
  const logPath = path.join(dir, "calls.log");
  const bodyPath = path.join(dir, "body.md");
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(logPath, "");
  writeFileSync(bodyPath, "body\n");
  const result = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${STUB_DIR}${path.delimiter}${process.env.PATH}`,
      GH_STUB_STATE: statePath,
      GH_STUB_LOG: logPath,
      GH_TOKEN: "test",
      REPOSITORY: "lgtm-hq/.github",
      BODY_PATH: bodyPath,
      BRANCH,
      BASE_BRANCH: "main",
    },
  });
  const calls = readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  return { ...result, state: JSON.parse(readFileSync(statePath, "utf8")), calls };
}

const fileAt = (state, sha) => state.blobs[state.trees[state.commits[sha].tree]];
const writes = (calls) =>
  calls.filter((call) => call.includes("--method") || call[1] === "create" || call[1] === "edit");

test("first run creates the branch from the base tip and opens one PR", () => {
  const state = baseState();
  const { status, stderr, state: after } = run(state);
  assert.equal(status, 0, stderr);
  const head = after.refs[BRANCH];
  assert.deepEqual(after.commits[head].parents, [state.refs.main]);
  assert.equal(fileAt(after, head), WITHOUT_HOLD);
  assert.equal(after.created, 1);
});

test("first run builds from the current base tip, not an older checkout", () => {
  const state = baseState();
  // main moved on after the workflow checkout: a new rule landed.
  const newer = config([{ matchPackageNames: ["a"] }, { matchPackageNames: ["new"] }, hold]);
  state.refs.main = addCommit(state, newer, [state.refs.main]);
  const { status, stderr, state: after } = run(state);
  assert.equal(status, 0, stderr);
  assert.equal(
    fileAt(after, after.refs[BRANCH]),
    config([{ matchPackageNames: ["a"] }, { matchPackageNames: ["new"] }]),
  );
});

test("first run does nothing when the base no longer has the hold", () => {
  const state = baseState();
  state.refs.main = addCommit(state, WITHOUT_HOLD, [state.refs.main]);
  const { status, stderr, state: after, calls } = run(state);
  assert.equal(status, 0, stderr);
  assert.equal(after.refs[BRANCH], undefined);
  assert.deepEqual(writes(calls), []);
});

test("a second run with an open PR and no hold on the branch leaves the branch alone", () => {
  const state = baseState();
  const bot = addCommit(state, WITHOUT_HOLD, [state.refs.main]);
  const human = addCommit(state, config([{ matchPackageNames: ["a"] }, { note: "human" }]), [bot]);
  state.refs[BRANCH] = human;
  state.refs.main = addCommit(state, config([hold, { matchPackageNames: ["b"] }]), [
    state.refs.main,
  ]);
  state.prs.push({
    number: 7,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  const { status, stderr, state: after, calls } = run(state);
  assert.equal(status, 0, stderr);
  assert.equal(after.refs[BRANCH], human);
  assert.deepEqual(after.edited, [7]);
  assert.equal(after.created, undefined);
  assert.equal(
    calls.some((call) => call.includes("PATCH") || call.includes("POST")),
    false,
  );
});

test("a branch that still has the hold gets one fast-forward commit, keeping human commits", () => {
  const state = baseState();
  const human = addCommit(state, config([{ matchPackageNames: ["a"] }, { note: "human" }, hold]), [
    state.refs.main,
  ]);
  state.refs[BRANCH] = human;
  state.prs.push({
    number: 7,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  const { status, stderr, state: after } = run(state);
  assert.equal(status, 0, stderr);
  const head = after.refs[BRANCH];
  assert.deepEqual(after.commits[head].parents, [human]);
  assert.equal(after.forced, false);
  assert.equal(fileAt(after, head), config([{ matchPackageNames: ["a"] }, { note: "human" }]));
  assert.deepEqual(after.edited, [7]);
});

test("a PR closed without merging stops the workflow", () => {
  const state = baseState();
  state.prs.push({
    number: 7,
    state: "CLOSED",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  const { status, stdout, calls } = run(state);
  assert.equal(status, 0);
  assert.match(stdout, /closed without merging/);
  assert.deepEqual(writes(calls), []);
});

test("fork PRs from a branch of the same name are ignored", () => {
  const state = baseState();
  state.prs.push({
    number: 8,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: true,
    headRefName: BRANCH,
  });
  state.prs.push({
    number: 9,
    state: "CLOSED",
    mergedAt: null,
    isCrossRepository: true,
    headRefName: BRANCH,
  });
  const { status, stderr, state: after } = run(state);
  assert.equal(status, 0, stderr);
  assert.equal(after.edited, undefined);
  assert.equal(after.created, 1);
});

test("a ref lookup error other than 404 fails the run", () => {
  const state = baseState();
  state.failRef = true;
  const { status, stderr, calls } = run(state);
  assert.notEqual(status, 0);
  assert.match(stderr, /looking up heads/);
  assert.deepEqual(writes(calls), []);
});

test("a malformed ref SHA fails the run", () => {
  const state = baseState();
  state.refs[BRANCH] = "not-a-sha";
  const { status, stderr, calls } = run(state);
  assert.notEqual(status, 0);
  assert.match(stderr, /no valid commit SHA/);
  assert.deepEqual(writes(calls), []);
});

test("a failed file fetch on the base fails the run instead of reading as no hold", () => {
  const state = baseState();
  state.failContents = true;
  const { status, stderr, calls } = run(state);
  assert.notEqual(status, 0);
  assert.match(stderr, /fetching renovate-config\.json/);
  assert.deepEqual(writes(calls), []);
});

test("a failed file fetch on the branch fails the run", () => {
  const state = baseState();
  state.refs[BRANCH] = addCommit(state, WITH_HOLD, [state.refs.main]);
  state.prs.push({
    number: 7,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  state.failContents = true;
  const { status, stderr, calls } = run(state);
  assert.notEqual(status, 0);
  assert.match(stderr, /fetching renovate-config\.json/);
  assert.deepEqual(writes(calls), []);
});

test("an unreadable preset on the branch fails the run", () => {
  const state = baseState();
  state.refs[BRANCH] = addCommit(state, "{ not json", [state.refs.main]);
  state.prs.push({
    number: 7,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  const { status, stderr, calls } = run(state);
  assert.notEqual(status, 0);
  assert.match(stderr, /removing the hold/);
  assert.deepEqual(writes(calls), []);
});

test("a failed parent tree lookup fails the run and opens no PR", () => {
  const state = baseState();
  state.failCommitGet = true;
  const { status, state: after, calls } = run(state);
  assert.notEqual(status, 0);
  assert.equal(after.refs[BRANCH], undefined);
  assert.equal(after.created, undefined);
  assert.deepEqual(writes(calls), []);
});

test("a failed parent tree lookup on an existing branch fails the run", () => {
  const state = baseState();
  state.refs[BRANCH] = addCommit(state, WITH_HOLD, [state.refs.main]);
  state.prs.push({
    number: 7,
    state: "OPEN",
    mergedAt: null,
    isCrossRepository: false,
    headRefName: BRANCH,
  });
  state.failCommitGet = true;
  const { status, state: after, calls } = run(state);
  assert.notEqual(status, 0);
  assert.equal(after.edited, undefined);
  assert.deepEqual(writes(calls), []);
});
