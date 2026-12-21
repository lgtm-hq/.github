#!/usr/bin/env bash
# Validate shared Renovate preset JSON structure for org-wide consistency.
set -euo pipefail

jq empty renovate-config.json
jq -e '.extends | index("config:best-practices") != null' renovate-config.json
jq -e '.osvVulnerabilityAlerts == true' renovate-config.json
jq -e '.dependencyDashboardOSVVulnerabilitySummary == "unresolved"' renovate-config.json
jq -e '
  (.vulnerabilityAlerts.addLabels | index("security") != null)
  and (.vulnerabilityAlerts.commitMessageSuffix == "[SECURITY]")
  and (.vulnerabilityAlerts.automerge == false)
' renovate-config.json
jq -e '.packageRules | type == "array" and length > 0' renovate-config.json
jq -e '
  .packageRules as $rules
  | ($rules | to_entries | map(select(.value.groupName == "all major dependencies")) | first) as $majors
  | ($rules | to_entries | map(select(
      ((.value.matchDatasources // []) | index("github-runners") != null)
      and (.value.groupName == "github runner images")
    )) | first) as $runners
  | $majors != null
  and $runners != null
  and ($runners.key > $majors.key)
  and ($runners.value.groupSlug == "github-runner-images")
  and ($runners.value.groupSlug != $majors.value.groupSlug)
  and ($runners.value.matchUpdateTypes == ["major"])
  and ($runners.value.enabled != false)
  and ($runners.value | has("automerge") | not)
  and ($majors.value.groupSlug == "all-major")
' renovate-config.json
jq -e '
  [.packageRules[]?
   | select(.groupName == "lgtm-ci")
   | select(.automerge == false)
   | select((.matchManagers // []) | index("github-actions") != null)
   | select((.matchManagers // []) | index("custom.regex") != null)
   | select(
       any((.matchPackageNames // [])[]; test("lgtm-hq"))
     )
  ] | length >= 1
' renovate-config.json
jq -e '
  (.customManagers // [])
  | map(select(.depNameTemplate == "lgtm-hq/lgtm-ci"))
  | . as $managers
  | ($managers | length) == 4
  and ($managers | all(has("autoReplaceStringTemplate")))
  and ($managers | map(select(.description | test("tooling-ref.*single-quoted"))) | length) == 1
  and ($managers | map(select(.description | test("tooling-ref.*double-quoted"))) | length) == 1
  and (
    $managers
    | map(select(.description | test("checkout ref pins \\(single-quoted\\)")))
    | length
  ) == 1
  and (
    $managers
    | map(select(.description | test("checkout ref pins \\(double-quoted\\)")))
    | length
  ) == 1
  and (
    $managers
    | map(select(.matchStrings[]? | test("replaceString")))
    | length
  ) == 2
  and ($managers | all(has("extractVersionTemplate") | not))
  and (
    $managers
    | all(any(.matchStrings[]?; test("\\(\\?<currentValue>v\\[0-9]")))
  )
  and (
    $managers
    | all(any(.matchStrings[]?; test("\\(\\?<currentDigest>\\[a-f0-9]")))
  )
  and (
    $managers
    | all(.autoReplaceStringTemplate | test("\\{\\{newDigest\\}\\}"))
  )
  and (
    $managers
    | all(
        .autoReplaceStringTemplate
        | test("[^[:space:]] # \\{\\{newVersion\\}\\}$")
      )
  )
' renovate-config.json

# Exercise runner extraction with JavaScript regexes and fixture workflows,
# the TypeScript 7 hold lift decision (#105) and its workflow contract (#109).
node --test tests/renovate-runner-images.test.cjs tests/astro-check-ts7.test.cjs \
	tests/lift-typescript-7-hold-pr.test.cjs tests/typescript-hold-validator.test.cjs \
	tests/lift-typescript-7-hold-workflow.test.cjs
# TypeScript 6 hold for Astro sites (#103); may be absent once lifted (#105).
jq -e -f scripts/ci/typescript-hold.jq renovate-config.json
