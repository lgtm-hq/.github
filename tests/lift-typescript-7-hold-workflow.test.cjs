// Contract for .github/workflows/lift-typescript-7-hold.yml (#109): the job
// runs trusted code from main only, holds no credential but its own
// GITHUB_TOKEN, and keeps the runner hardening intact. The workflow is read as
// text: this repo has no YAML parser and the checks are about exact wording.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const raw = readFileSync(".github/workflows/lift-typescript-7-hold.yml", "utf8");
const squash = (text) => text.replace(/\s+/g, " ").trim();
// Without YAML comment lines, so prose about the release App is not "code".
const stripComments = (text) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

const [preamble, jobs] = raw.split(/^jobs:\n/m);
const [jobHeader, stepsText] = jobs.split(/^ {4}steps:\n/m);
// name -> the step's full text, comments and inline shell included.
const steps = new Map(
  stepsText
    .split(/^ {6}- name: /m)
    .slice(1)
    .map((chunk) => [chunk.slice(0, chunk.indexOf("\n")), chunk]),
);
const code = stripComments(raw);
const step = (name) => stripComments(steps.get(name));

const HARDEN = "Harden runner";
const VERIFY = "Verify harden-runner agent";
const CHECKOUT = "Checkout";
const CHECK = "Check @astrojs/check peer range";
const OPEN_PR = "Open or update the PR";
const RECHECK = "Recheck harden-runner agent";

// The lines of a generated lgtm-ci block, markers included, without the
// indentation the workflow adds.
function inlineBlock(name, marker) {
  const lines = steps.get(name).split("\n");
  const begin = lines.findIndex((line) => line.trim() === `# lgtm-ci-inline:begin ${marker}`);
  const end = lines.findIndex((line) => line.trim() === `# lgtm-ci-inline:end ${marker}`);
  assert.ok(begin >= 0 && end > begin, `${marker} markers are missing`);
  const body = lines.slice(begin, end + 1).map((line) => line.replace(/^ {10}/, ""));
  return `${body.join("\n")}\n`;
}

test("the workflow has one job and only the schedule and manual triggers", () => {
  const on = preamble.slice(preamble.indexOf('"on":'), preamble.indexOf("permissions:"));
  assert.deepEqual(on.match(/^ {2}[a-z_]+:/gm), ["  schedule:", "  workflow_dispatch:"]);
  // No inputs: a manual run cannot pass a ref, a branch or a script path.
  assert.match(on, /^ {2}workflow_dispatch:\n\n/m);
  assert.deepEqual(jobs.match(/^ {2}[\w-]+:/gm), ["  lift:"]);
});

test("the job runs only for the main branch of lgtm-hq/.github", () => {
  const header = squash(stripComments(jobHeader));
  const guard = "if: >- github.repository == 'lgtm-hq/.github' && github.ref == 'refs/heads/main'";
  // The guard ends at runs-on: nothing is OR-ed onto it.
  assert.ok(header.includes(`${guard} runs-on:`), header);
  assert.equal(code.match(/github\.ref\b/g).length, 1);
  // No step reads the ref or SHA the run was started from.
  assert.doesNotMatch(code, /github\.(head_ref|ref_name|sha|event\.inputs)|inputs\./);
});

test("the checkout names main and keeps no credential", () => {
  const checkout = step(CHECKOUT);
  assert.match(checkout, /^ {10}ref: refs\/heads\/main$/m);
  assert.match(checkout, /^ {10}persist-credentials: false$/m);
  assert.doesNotMatch(checkout, /\$\{\{|repository:|token:/);
  assert.equal(code.match(/uses: actions\/checkout@/g).length, 1);
});

test("the steps run in the trusted order, with the token step after the checkout", () => {
  assert.deepEqual([...steps.keys()], [HARDEN, VERIFY, CHECKOUT, CHECK, OPEN_PR, RECHECK]);
});

test("no App token is minted and no secret is read", () => {
  assert.doesNotMatch(code, /secrets\s*\./);
  assert.doesNotMatch(code, /create-github-app-token/);
  assert.doesNotMatch(code, /app[-_]id|client[-_]id|private[-_]key|RELEASE_(APP|TOKEN)/i);
  // Only the two hardening actions; a new action needs a deliberate edit here.
  assert.deepEqual(code.match(/uses: [^@\s]+/g), [
    "uses: step-security/harden-runner",
    "uses: actions/checkout",
  ]);
});

test("the only credential is GITHUB_TOKEN, given to the PR step alone", () => {
  assert.match(preamble, /^permissions: \{\}$/m);
  const permissions = stripComments(jobHeader.slice(jobHeader.indexOf("    permissions:\n")));
  assert.equal(squash(permissions), "permissions: contents: write pull-requests: write");
  assert.equal(code.match(/github\.token|GITHUB_TOKEN/g).length, 1);
  const openPr = step(OPEN_PR);
  assert.match(openPr, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(openPr, /^ {8}if: steps\.check\.outputs\.changed == 'true'$/m);
  assert.match(openPr, /^ {8}run: scripts\/ci\/lift-typescript-7-hold-pr\.sh$/m);
});

test("no expression is expanded inside a shell script", () => {
  for (const [name, text] of steps) {
    const run = text.indexOf("\n        run:");
    if (run >= 0) {
      assert.doesNotMatch(text.slice(run), /\$\{\{/, name);
    }
  }
});

test("every action is pinned to a commit SHA and egress stays blocked", () => {
  const uses = code.match(/uses: .*/g);
  for (const line of uses) {
    assert.match(line, /^uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  }
  const harden = step(HARDEN);
  assert.match(harden, /^ {10}egress-policy: block$/m);
  assert.equal(code.match(/^ +egress-policy:/gm).length, 1);
  const endpoints = squash(harden.slice(harden.indexOf("allowed-endpoints: >-") + 21));
  assert.deepEqual(endpoints.split(" ").sort(), [
    "api.github.com:443",
    "codeload.github.com:443",
    "github.com:443",
    "objects.githubusercontent.com:443",
    "pipelines.actions.githubusercontent.com:443",
    "raw.githubusercontent.com:443",
    "registry.npmjs.org:443",
    "release-assets.githubusercontent.com:443",
    "uploads.github.com:443",
  ]);
});

test("the harden-runner agent is verified before the checkout and rechecked last", () => {
  const verify = step(VERIFY);
  assert.match(verify, /^ {8}id: verify-harden-runner$/m);
  // Runs on every runner and cannot be skipped or waved through.
  assert.doesNotMatch(verify, /^ {8}(if|continue-on-error):/m);
  assert.match(verify, /^ {10}EGRESS_POLICY: block$/m);
  assert.match(verify, /^ {10}EGRESS_POLICY_INPUT: block$/m);
  assert.match(
    verify,
    /^ {10}REPOSITORY_PRIVATE: \$\{\{ github\.event\.repository\.private \}\}$/m,
  );

  // Squashed: the formatter may wrap a long value onto the next line.
  const recheck = squash(step(RECHECK).split("\n        run:")[0]);
  const condition = "!cancelled() && steps.verify-harden-runner.outcome == 'success'";
  assert.ok(recheck.includes(` if: \${{ ${condition} }} timeout-minutes: 1 `), recheck);
  assert.doesNotMatch(recheck, /continue-on-error/);
  assert.ok(
    recheck.includes(" HARDEN_RUNNER_AGENT: ${{ steps.verify-harden-runner.outputs.agent }} "),
  );
});

test("the generated harden-runner blocks are lgtm-ci v0.125.0's, unchanged", () => {
  // To update: copy both blocks from one lgtm-ci release (the one whose
  // harden-runner pin the workflow uses), then replace these digests with
  // the SHA-256 the failing assertion prints.
  const sha256 = (text) => createHash("sha256").update(text).digest("hex");
  assert.equal(
    sha256(inlineBlock(VERIFY, "verify-harden-runner-agent")),
    "de3a26d63f151f909ba01e6124c98d9f366170f99cfe33631314c6ab830d27ac",
  );
  assert.equal(
    sha256(inlineBlock(RECHECK, "recheck-harden-runner-agent")),
    "ed82d850a4debf2b3b80af6b8cae9d19843d76d19e85be2f0fb3ae3b41bb9123",
  );
});
