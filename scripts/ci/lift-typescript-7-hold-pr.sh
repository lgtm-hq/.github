#!/usr/bin/env bash
# Open or update the one PR that lifts the TypeScript < 7 hold (#105).
#
# Inputs (environment):
#   GH_TOKEN      installation token with contents: write, pull-requests: write
#   REPOSITORY    owner/name
#   CONFIG_PATH   edited renovate-config.json from astro-check-ts7.cjs
#   BODY_PATH     PR body from astro-check-ts7.cjs
#   BRANCH        fixed head branch (one PR, ever)
#   BASE_BRANCH   base branch, default main
#
# The commit is made through the Git Database API without an author, so GitHub
# signs it as the App. The branch is only moved when it is not already a single
# commit on the current base carrying the same file, so repeat runs are no-ops.
set -euo pipefail

: "${GH_TOKEN:?}" "${REPOSITORY:?}" "${CONFIG_PATH:?}" "${BODY_PATH:?}" "${BRANCH:?}"
BASE_BRANCH="${BASE_BRANCH:-main}"
FILE="renovate-config.json"
TITLE="chore(renovate): lift the TypeScript 7 hold for Astro sites"

open_pr="$(gh pr list --repo "$REPOSITORY" --head "$BRANCH" --base "$BASE_BRANCH" \
	--state open --json number --jq '.[0].number // empty')"

if [[ -z "$open_pr" ]]; then
	closed_unmerged="$(gh pr list --repo "$REPOSITORY" --head "$BRANCH" \
		--base "$BASE_BRANCH" --state closed --json number,mergedAt \
		--jq '[.[] | select(.mergedAt == null)][0].number // empty')"
	if [[ -n "$closed_unmerged" ]]; then
		echo "::notice title=TypeScript 7 hold PR closed::PR #${closed_unmerged} from" \
			"${BRANCH} was closed without merging; leaving it closed. Reopen it" \
			"to resume updates."
		exit 0
	fi
fi

base_sha="$(gh api "repos/${REPOSITORY}/git/ref/heads/${BASE_BRANCH}" --jq .object.sha)"
base_tree="$(gh api "repos/${REPOSITORY}/git/commits/${base_sha}" --jq .tree.sha)"
want_blob="$(git hash-object --no-filters "$CONFIG_PATH")"

head_sha="$(gh api "repos/${REPOSITORY}/git/ref/heads/${BRANCH}" --jq .object.sha 2>/dev/null || true)"
up_to_date=false
if [[ -n "$head_sha" ]]; then
	head_parent="$(gh api "repos/${REPOSITORY}/git/commits/${head_sha}" --jq '.parents[0].sha')"
	head_blob="$(gh api "repos/${REPOSITORY}/contents/${FILE}?ref=${head_sha}" --jq .sha)"
	if [[ "$head_parent" == "$base_sha" && "$head_blob" == "$want_blob" ]]; then
		up_to_date=true
	fi
fi

if [[ "$up_to_date" == true ]]; then
	echo "${BRANCH} already carries the change on ${BASE_BRANCH}@${base_sha}; not moving it."
else
	payload="$(mktemp)"
	trap 'rm -f "$payload"' EXIT

	jq -n --rawfile content "$CONFIG_PATH" '{content: $content, encoding: "utf-8"}' >"$payload"
	blob_sha="$(gh api "repos/${REPOSITORY}/git/blobs" --input "$payload" --jq .sha)"
	if [[ "$blob_sha" != "$want_blob" ]]; then
		echo "::error::uploaded blob ${blob_sha} does not match local ${want_blob}"
		exit 1
	fi

	jq -n --arg base "$base_tree" --arg path "$FILE" --arg sha "$blob_sha" \
		'{base_tree: $base, tree: [{path: $path, mode: "100644", type: "blob", sha: $sha}]}' \
		>"$payload"
	tree_sha="$(gh api "repos/${REPOSITORY}/git/trees" --input "$payload" --jq .sha)"

	message="$(printf '%s\n\n%s\n%s\n' "$TITLE" \
		"@astrojs/check latest now accepts TypeScript 7, so the hold is no longer needed." \
		"Refs lgtm-hq/.github#105, lgtm-hq/.github#103.")"
	jq -n --arg message "$message" --arg tree "$tree_sha" --arg parent "$base_sha" \
		'{message: $message, tree: $tree, parents: [$parent]}' >"$payload"
	commit_sha="$(gh api "repos/${REPOSITORY}/git/commits" --input "$payload" --jq .sha)"

	if [[ -n "$head_sha" ]]; then
		gh api --method PATCH "repos/${REPOSITORY}/git/refs/heads/${BRANCH}" \
			-f sha="$commit_sha" -F force=true --silent
	else
		gh api --method POST "repos/${REPOSITORY}/git/refs" \
			-f ref="refs/heads/${BRANCH}" -f sha="$commit_sha" --silent
	fi
	echo "Moved ${BRANCH} to ${commit_sha} (parent ${base_sha})."
fi

if [[ -n "$open_pr" ]]; then
	gh pr edit "$open_pr" --repo "$REPOSITORY" --title "$TITLE" --body-file "$BODY_PATH"
	echo "Updated PR #${open_pr}."
else
	gh pr create --repo "$REPOSITORY" --base "$BASE_BRANCH" --head "$BRANCH" \
		--title "$TITLE" --body-file "$BODY_PATH" --label dependencies
fi
