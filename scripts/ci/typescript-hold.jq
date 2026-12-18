# TypeScript 6 hold for Astro sites that run `astro check` (withastro/astro#17268).
# Scoped by repo and package file so non-Astro packages keep getting TypeScript 7.
#
# The hold may be absent: .github/workflows/lift-typescript-7-hold.yml opens a
# PR that removes it once @astrojs/check accepts TypeScript 7 (#105). Any rule
# that limits typescript versions counts as a hold, so a wrongly scoped one
# (unscoped, `<7.0.0`, extra package names) cannot pass as "absent": if one
# exists, there must be exactly one and it must be the exact scoped hold.
#
# Used by validate-renovate-config.sh (`jq -e -f`) and
# tests/typescript-hold-validator.test.cjs.
[
  .packageRules[]?
  | select(any((.matchPackageNames // [])[]; . == "typescript"))
  | select(has("allowedVersions"))
] as $holds
| ($holds | length) == 0
  or (
    ($holds | length) == 1
    and ($holds[0] | (
      .matchPackageNames == ["typescript"]
      and .allowedVersions == "<7"
      and (.matchRepositories // []) == [
        "lgtm-hq/ai-skills",
        "lgtm-hq/holy-grail",
        "lgtm-hq/lgtm-ci",
        "lgtm-hq/podex",
        "lgtm-hq/py-lintro",
        "lgtm-hq/Rustume"
      ]
      and (.matchFileNames // []) == [
        "package.json",
        "apps/site/package.json",
        "frontend/package.json"
      ]
      and (.description | test("astro/issues/17268"))
    ))
  )
