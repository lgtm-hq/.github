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
#   - The unscoped "never auto-merge minor or major" rule must stay.
#   - lgtm-ci and lintro each keep their explicit rules, so a later edit
#     cannot quietly widen or drop them.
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

def lgtm_ci_rule:
  ((.matchManagers // []) | index("github-actions") != null)
  and ((.matchManagers // []) | index("custom.regex") != null)
  and any((.matchPackageNames // [])[]; test("lgtm-hq.*lgtm-ci"));

def lintro_rule:
  ((.matchPackageNames // []) | sort) == ["ghcr.io/lgtm-hq/py-lintro", "lintro"];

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
      if any($rules[]; .automerge == false and exactly_minor_major
                       and matchers == ["matchUpdateTypes"]
                       and .enabled != false)
      then empty
      else "no unscoped rule sets automerge false for minor and major updates"
      end
    ),
    (
      if ([$rules[] | select(lgtm_ci_rule and .groupName == "lgtm-ci"
                             and (has("automerge") | not)
                             and (has("matchUpdateTypes") | not))] | length) == 1
      then empty
      else "lgtm-ci: expected one group rule without automerge or matchUpdateTypes"
      end
    ),
    (
      if any($rules[]; lgtm_ci_rule and .automerge == true and exactly_safe_types)
      then empty
      else "lgtm-ci: no rule auto-merges patch, digest, pin and pinDigest updates"
      end
    ),
    (
      if any($rules[]; lgtm_ci_rule and .automerge == false and exactly_minor_major)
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
