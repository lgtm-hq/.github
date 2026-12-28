<!-- markdownlint-disable MD033 MD013 MD041 -->

<div align="center">

# .github

**Organization-wide GitHub configs and shared presets for
[LGTM HQ](https://github.com/lgtm-hq).**

</div>

<!-- markdownlint-enable MD033 MD013 -->

## 📂 What's Here

- `profile/README.md`: Organization profile shown on the
  [LGTM HQ GitHub page](https://github.com/lgtm-hq).
- `CODE_OF_CONDUCT.md`: Contributor Covenant v2.1 for repos without their own.
- `CONTRIBUTING.md`: Org-wide contributing guide.
- `SECURITY.md`: Security policy and vulnerability reporting instructions.
- `SUPPORT.md`: Where and how to get help.
- `renovate-config.json`: Shared [Renovate](https://docs.renovatebot.com/)
  preset.
- `renovate-quiet.json`: Optional preset that holds routine updates for
  approval.
- `.github/ISSUE_TEMPLATE/`: Default issue templates.
- `.github/PULL_REQUEST_TEMPLATE.md`: Default PR template.
- `.github/FUNDING.yml`: GitHub Sponsors configuration.

## ⚙️ How It Works

GitHub automatically uses files in this repository as **defaults** for any
repository in the `lgtm-hq` organization that does not have its own version of
that file.

Shared configs like `renovate-config.json` are extended by individual repos:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["local>lgtm-hq/.github:renovate-config"]
}
```

### Quiet mode

Quiet mode keeps routine updates from using CI minutes. Renovate lists them on
the Dependency Dashboard and opens a pull request only after someone ticks the
box. Security updates still open pull requests straight away.

- Repositories whose names end in `-sandbox`, `-lab`, `-scratch`, `-canary`,
  `-ops` or `-infra` get it automatically.
- Any other repository opts in by adding a second preset:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": [
    "local>lgtm-hq/.github:renovate-config",
    "local>lgtm-hq/.github:renovate-quiet"
  ]
}
```

Never list private repository names in the shared preset.

See [GitHub's documentation on default community health files][docs] for
details.

<!-- Reference URL is intentionally unwrapped for readability. -->
<!-- markdownlint-disable MD013 -->

[docs]:
  https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file

<!-- markdownlint-enable MD013 -->

### Shared runner expression

Consumer-owned jobs can use the organization runner variable with a pinned
fallback:

```yaml
runs-on: ${{ vars.LGTM_CI_RUNNER || 'ubuntu-26.04' }}
```

`LGTM_CI_RUNNER` overrides the fallback when the variable is available to the
repository and has a value; otherwise, the job uses the pinned fallback.

The shared preset tracks these single-line runner selections in valid workflows
under `.github/workflows/*.yml` and `*.yaml`, using two-space YAML indentation
(`jobs` at column zero, job keys at two spaces):

- A job's `runs-on:` at four spaces with the complete, unquoted YAML expression
  `${{ vars.LGTM_CI_RUNNER || 'ubuntu-NN.NN' }}`. Horizontal whitespace inside
  the expression is optional; additional operators or string content are
  excluded.
- A job-level `with:` at four spaces with `runner-image:` at six spaces, using
  either that same expression or a complete `ubuntu-NN.NN` label. Literal labels
  may be unquoted, single-quoted, or double-quoted. Earlier inputs may have
  quoted keys or deeper-indented multiline bodies. Quoted scalar continuations
  must have at least seven leading spaces through the closing quote. If an
  earlier quoted scalar continues at six spaces or fewer, extraction skips that
  `with:` block, including any real runner override after it. This conservative
  rule applies even when a YAML parser accepts the shallower continuation.

Both forms allow trailing YAML comments. Fallback expressions and literal input
overrides exclude commented-out keys, scripts, unrelated strings, `env` values,
and suffixed runner labels. Step-level inputs, quoted runner selection keys,
quoted YAML expressions, other indentation styles, and reusable workflow input
defaults are outside this custom extraction scope. Earlier inputs with flow
collections, anchors, tags, or sequences at the key's indentation are also
unsupported and can prevent extraction. Input defaults are maintained by
lgtm-ci.

Both custom managers use the built-in `github-runners` datasource and dependency
name `ubuntu`, so they update alongside literal `runs-on: ubuntu-*` labels in
the same runner image PR. Replacement revalidates the extracted dependency at
each candidate occurrence: identical text in `env` or scripts is rejected and
the search continues to the actual runner selection.

## GitHub Actions SHA Pinning + Renovate

LGTM HQ policy: pin GitHub Actions to **full commit SHAs only** — not movable
version tags (`@v4`, `@v1.2.3`). Each SHA pin must include a trailing version
comment so Renovate can discover and update it.

### Required format

```yaml
uses: org/action@abc123def4567890abcdef1234567890abcdef12 # v1.2.3
```

The same rule applies to lgtm-ci reusable workflows and tooling pins:

```yaml
uses: lgtm-hq/lgtm-ci/.github/workflows/reusable-quality.yml@abc123... # v0.18.4
with:
  tooling-ref: "abc123..." # v0.18.4
```

Manual checkouts of `lgtm-hq/lgtm-ci` must annotate the `ref:` field the same
way:

```yaml
- uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4.1.1
  with:
    repository: lgtm-hq/lgtm-ci
    ref: "abc123..." # v0.18.4
```

Use the **release commit SHA**, not the annotated tag object SHA.

### Why version comments matter

The org Renovate preset sets `pinDigests: true` for the `github-actions`
manager, which keeps SHA-pinned `uses:` lines up to date — but only when
Renovate can read the dependency. [Bare SHA pins without a version comment are
disabled by Renovate][renovate-digest] and require manual repins.

Fields outside `uses:` — such as `tooling-ref:` and checkout `ref:` — are not
scanned by the github-actions manager. The org preset adds regex
`customManagers` for annotated lgtm-ci pins in those fields. Those managers
capture the full release tag from the comment (e.g. `v0.29.1`, not `0.29.1`) so
Renovate can resolve the matching Git tag commit SHA for `{{newDigest}}`.

### Enforcement

CI enforcement lives in
[lgtm-ci action pinning policy](https://github.com/lgtm-hq/lgtm-ci/blob/main/docs/workflow-contract.md#action-pinning-policy)
(`validate-action-pinning`). Workflow changes that use bare SHAs or tag refs
fail that check.

[renovate-digest]:
  https://docs.renovatebot.com/modules/manager/github-actions/#digest-pinning-and-updating

### Auto-merge policy

The org preset lets Renovate auto-merge **patch-level updates only**: update
types `patch`, `digest`, `pin` and `pinDigest`. A `minor` or `major` update is
never auto-merged and always waits for review. The rule is the same for every
dependency in every repository that extends the preset.

| Update type                           | Auto-merged |
| ------------------------------------- | ----------- |
| `patch`, `digest`, `pin`, `pinDigest` | Yes         |
| `minor`, `major`                      | No          |
| Security (`vulnerabilityAlerts`)      | No          |

lintro (`lintro`, `ghcr.io/lgtm-hq/py-lintro`) and lgtm-ci (`lgtm-hq/lgtm-ci`
workflow and tooling pins) follow the same rule and have no exception in either
direction. Both are on `0.x` versions, where Renovate still reads the second
number as the minor: `v0.125.0` to `v0.125.1` is a patch and auto-merges,
`v0.125.0` to `v0.126.0` is a minor and waits.

A grouped pull request auto-merges only when every update in it is patch-level.
Auto-merge still needs green required checks.

Lock file maintenance is a separate Renovate update type and is auto-merged
(`lockFileMaintenance.automerge`). It refreshes lock files inside the ranges the
manifests already allow, which can move a locked version up a minor release when
the range permits it.

A repository may turn auto-merge **off** for more dependencies in its own
`renovate.json`. It must not turn it on for `minor` or `major` updates.

`scripts/ci/automerge-policy.jq` enforces the policy on the preset in CI:
`automerge: true` is accepted only in a `packageRules` entry whose
`matchUpdateTypes` lists nothing but those four patch-level types. Because a
Renovate preset such as `:automergeAll` can turn auto-merge on without that key,
the preset's top-level `extends` must stay exactly `["config:best-practices"]`
and `extends` is not allowed anywhere else in the file. The lgtm-ci rules must
keep their exact managers, package pattern, group name and slug, so workflow
pins and tooling pins stay in one pull request.

### OSV vulnerability alerting

The org Renovate preset enables `osvVulnerabilityAlerts` so Renovate opens PRs
when OSV reports a vulnerability in a **direct manifest dependency** (for
example, a semver range in `package.json`, `pyproject.toml`, or `Cargo.toml`).
The dependency dashboard lists unresolved OSV findings via
`dependencyDashboardOSVVulnerabilitySummary: unresolved`. Security-related
Renovate PRs add the `security` label (alongside `dependencies`) and include a
`[SECURITY]` commit-message suffix.

**Transitive lockfile CVEs** are not fully covered by Renovate OSV alerting.
Those still rely on GitHub Dependabot alerts and CI `osv-scanner` runs in
[lgtm-ci](https://github.com/lgtm-hq/lgtm-ci). Keep both layers enabled on org
repos.

Repos with JavaScript or Bun dependencies need `registry.npmjs.org:443` in the
`renovate.yml` workflow egress allowlist for normal npm package resolution and
updates. OSV vulnerability data is provided from the OSV database via
`@renovatebot/osv-offline` (managed locally by the tool) and is not retrieved
from the npm registry.

### Bot commits on Renovate branches

Renovate treats a branch as modified, and stops rebasing, bumping or automerging
it, as soon as a commit from another Git author lands on it. The org preset
lists org bots that legitimately commit on top of Renovate PRs in
`gitIgnoredAuthors`, so those PRs stay under Renovate's control. Today those
are:

- `lgtm-digest-bump[bot]`, which pins a freshly built tools-image candidate
  digest on py-lintro Renovate branches.
- `lgtm-ai-bot[bot]`, the org automation identity that pushes follow-up commits
  onto Renovate branches (regenerated artifacts, review fixes, signed CI
  re-trigger commits).

For each bot, both its legacy author email and the
`<bot-user-id>+<login>@users.noreply.github.com` email GitHub uses for App bot
accounts are listed, because Renovate matches the author email exactly. The bot
user id is the bot account's id, not the App id:
`gh api 'users/<login>' --jq .id`.

Because those branches are updatable again, every rebase drops the bots'
commits. For `lgtm-digest-bump[bot]` the rebase triggers a fresh candidate
build. For `lgtm-ai-bot[bot]`, regenerated artifacts are recreated by the repo's
regen workflow, and no-op CI re-trigger commits do not matter. A substantive fix
that must survive rebases needs Renovate's `stop-updating` label on the PR, or
it must land in a separate PR.

`updateNotScheduled: false` confines updates to existing branches (rebases and
version bumps) to the preset's schedule window. That limits when rebases happen,
not how many: a PR usually rebases once per window, but can rebase again if the
base branch moves between two Renovate runs inside it. A package or group with
its own `schedule` refreshes only in that window. Vulnerability-fix PRs are
unaffected, because Renovate always ignores `schedule` for them. Dependency
Dashboard and PR rebase checkboxes bypass the schedule and take effect on the
next Renovate run.

## 📜 License

MIT License — see [LICENSE](LICENSE) for details.
