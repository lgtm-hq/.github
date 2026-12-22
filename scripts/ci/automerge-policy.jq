# Org auto-merge policy for the shared Renovate preset.
#
# Renovate may auto-merge patch-level updates only: `patch`, `digest`, `pin`
# and `pinDigest`. A `minor` or `major` update is never auto-merged, for any
# dependency, lintro and lgtm-ci included.
#
# The check is structural, so it holds whatever order the rules are in:
#
#   - `automerge: true` may appear only in a `packageRules` entry whose
#     `matchUpdateTypes` is a non-empty list of exactly those four names.
#     A rule without `matchUpdateTypes`, with `minor`/`major`, or with a
#     pattern such as `*` or `!major` is a violation. So is `automerge: true`
#     anywhere else: top level, `vulnerabilityAlerts`, a manager block, or an
#     update-type block such as `minor`.
#   - `lockFileMaintenance.automerge` is the one exception. It is its own
#     update type and refreshes lock files inside the ranges the manifests
#     already allow.
#   - A preset can turn auto-merge on without the word `automerge` appearing
#     here (`:automergeAll`, `:automergeMinor`, ...). So the top-level
#     `extends` must be exactly the reviewed `config:best-practices`, and
#     `extends` is not allowed anywhere else: not in a `packageRules` entry,
#     not in any nested block.
#   - The unscoped "never auto-merge minor or major" rule must stay.
#   - lgtm-ci and lintro each keep their explicit rules, so a later edit
#     cannot quietly widen or drop them. The three lgtm-ci rules must use the
#     exact managers and package pattern, and the group rule the exact group
#     name and slug, so workflow pins (github-actions) and tooling pins
#     (custom.regex) stay on one branch and under one auto-merge decision.
#
# Not checked here: whether another rule sets a branch option
# (`separateMinorPatch`, `separateMajorMinor`, ...) for only one of the two
# lgtm-ci managers and so splits their pull request. That depends on which
# rules match, not on the shape of a rule, so
# tests/automerge-policy-validator.test.cjs resolves the rules in order and
# fails when the two managers end up with different options or branches.
#
# Prints one line per violation, then `true` or `false`. With `jq -e` the last
# value sets the exit status.
#
# Used by validate-renovate-config.sh (`jq -e -f`) and
# tests/automerge-policy-validator.test.cjs.
def safe_types: ["patch", "digest", "pin", "pinDigest"];

def patch_level_only:
  (.matchUpdateTypes | type) == "array"
  and (.matchUpdateTypes | length) > 0
  and ((.matchUpdateTypes - safe_types) | length) == 0;

def exactly_safe_types:
  (.matchUpdateTypes | type) == "array"
  and (.matchUpdateTypes | sort) == (safe_types | sort);

def exactly_minor_major:
  (.matchUpdateTypes | type) == "array"
  and (.matchUpdateTypes | sort) == ["major", "minor"];

def matchers: [keys[] | select(startswith("match"))];

def reviewed_extends: ["config:best-practices"];

# Exact managers and package pattern, with no further matcher beyond
# `$extra`, so a rule cannot be narrowed until it stops applying.
def lgtm_ci_rule($extra):
  ((.matchManagers // []) | sort) == ["custom.regex", "github-actions"]
  and (.matchPackageNames // []) == ["/^lgtm-hq\\/lgtm-ci/"]
  and matchers == (["matchManagers", "matchPackageNames"] + $extra | sort);

def lintro_rule:
  ((.matchPackageNames // []) | sort) == ["ghcr.io/lgtm-hq/py-lintro", "lintro"]
  and matchers == ["matchPackageNames", "matchUpdateTypes"];

. as $config
| (.packageRules // []) as $rules
| [paths(. == true) | select(.[-1] == "automerge")] as $enabled
| [
    (
      $enabled[]
      | . as $path
      | if $path == ["lockFileMaintenance", "automerge"] then
          empty
        elif ($path | length) == 3 and $path[0] == "packageRules" then
          ($config | getpath($path[0:2])) as $rule
          | if ($rule | patch_level_only) then
              empty
            else
              "packageRules[\($path[1])] auto-merges update types other than "
              + "patch, digest, pin, pinDigest: "
              + ($rule.matchUpdateTypes | tojson)
            end
        else
          "automerge is enabled outside packageRules at "
          + ($path | map(tostring) | join("."))
        end
    ),
    (
      if .extends == reviewed_extends then empty
      else "top-level extends must be exactly \(reviewed_extends | tojson), got "
           + (.extends | tojson)
      end
    ),
    (
      paths
      | select(.[-1] == "extends" and length > 1)
      | "extends is not allowed outside the top level, found at "
        + (map(tostring) | join("."))
    ),
    (
      if any($rules[]; .automerge == false and exactly_minor_major
                       and matchers == ["matchUpdateTypes"]
                       and .enabled != false)
      then empty
      else "no unscoped rule sets automerge false for minor and major updates"
      end
    ),
    (
      if ([$rules[] | select(lgtm_ci_rule([]) and .groupName == "lgtm-ci"
                             and .groupSlug == "lgtm-ci"
                             and (has("automerge") | not))] | length) == 1
         and ([$rules[] | select(.groupName == "lgtm-ci" or .groupSlug == "lgtm-ci")]
              | length) == 1
      then empty
      else "lgtm-ci: expected exactly one group rule (groupName and groupSlug "
           + "lgtm-ci) with the exact managers and package pattern, no "
           + "automerge and no other matcher"
      end
    ),
    (
      if any($rules[]; lgtm_ci_rule(["matchUpdateTypes"]) and .automerge == true
                       and exactly_safe_types)
      then empty
      else "lgtm-ci: no rule auto-merges patch, digest, pin and pinDigest updates"
      end
    ),
    (
      if any($rules[]; lgtm_ci_rule(["matchUpdateTypes"]) and .automerge == false
                       and exactly_minor_major)
      then empty
      else "lgtm-ci: no rule sets automerge false for minor and major updates"
      end
    ),
    (
      if any($rules[]; lintro_rule and .automerge == true and exactly_safe_types)
      then empty
      else "lintro: no rule auto-merges patch, digest, pin and pinDigest updates"
      end
    )
  ] as $violations
| ($violations[] | "automerge policy: \(.)"), ($violations | length == 0)
