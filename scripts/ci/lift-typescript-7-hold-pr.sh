#!/usr/bin/env bash
# Open or update the one PR that lifts the TypeScript < 7 hold (#105).
#
# Inputs (environment):
#   GH_TOKEN      the workflow's GITHUB_TOKEN with contents: write and
#                 pull-requests: write; never the org release App (#109)
#   REPOSITORY    owner/name
#   BODY_PATH     PR body from astro-check-ts7.cjs
#   BRANCH        fixed head branch (one PR, ever)
#   BASE_BRANCH   base branch, default main
#
# Commits are made through the Git Database API without an author, so GitHub
# signs them as github-actions[bot]. GitHub starts no workflow for an event
# caused by GITHUB_TOKEN, so the PR opens without checks; its body tells the
# maintainer to close and reopen it. Every edit is built from renovate-config.json as it is
# on GitHub at that moment, never from the workflow checkout, so preset changes
# that land on the base after the checkout are not reverted.
#   - No branch yet: one commit on the current base tip that removes the hold.
#   - Branch exists and its renovate-config.json still has the hold: one
#     commit on top of the branch head that removes it (fast-forward only, so
#     human commits on the branch are kept).
#   - Branch exists without the hold: left alone, even if the base moved on.
# Only same-repository PRs count; a fork PR from a branch of the same name is
# ignored.
set -euo pipefail
# Without this, a failing command inside $(...) (e.g. make_commit's tree
# lookup) does not abort the substitution and an empty value flows on.
shopt -s inherit_errexit

: "${GH_TOKEN:?}" "${REPOSITORY:?}" "${BODY_PATH:?}" "${BRANCH:?}"
BASE_BRANCH="${BASE_BRANCH:-main}"
FILE="renovate-config.json"
TITLE="chore(renovate): lift the TypeScript 7 hold for Astro sites"
SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Print the commit SHA a branch points at, or nothing when it does not exist.
# Any failure other than 404, or a malformed SHA, aborts the run.
ref_sha() {
	local branch="$1" out sha
	if out="$(gh api "repos/${REPOSITORY}/git/ref/heads/${branch}" 2>"${work}/ref.err")"; then
		sha="$(jq -r '.object.sha // empty' <<<"$out")"
		if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
			echo "::error::ref heads/${branch} returned no valid commit SHA" >&2
			return 1
		fi
		printf '%s\n' "$sha"
		return 0
	fi
	if jq -e '(.status // "") == "404" or (.message // "") == "Not Found"' \
		<<<"$out" >/dev/null 2>&1; then
		return 0
	fi
	echo "::error::looking up heads/${branch} failed: ${out} $(cat "${work}/ref.err")" >&2
	return 1
}

# Commit FILE=<content path> on top of <parent>; print the new commit SHA.
make_commit() {
	local parent="$1" content="$2" parent_tree want_blob blob_sha tree_sha message
	parent_tree="$(gh api "repos/${REPOSITORY}/git/commits/${parent}" --jq .tree.sha)"
	want_blob="$(git hash-object --no-filters "$content")"

	jq -n --rawfile content "$content" '{content: $content, encoding: "utf-8"}' \
		>"${work}/payload.json"
	blob_sha="$(gh api "repos/${REPOSITORY}/git/blobs" --input "${work}/payload.json" --jq .sha)"
	if [[ "$blob_sha" != "$want_blob" ]]; then
		echo "::error::uploaded blob ${blob_sha} does not match local ${want_blob}" >&2
		return 1
	fi

	jq -n --arg base "$parent_tree" --arg path "$FILE" --arg sha "$blob_sha" \
		'{base_tree: $base, tree: [{path: $path, mode: "100644", type: "blob", sha: $sha}]}' \
		>"${work}/payload.json"
	tree_sha="$(gh api "repos/${REPOSITORY}/git/trees" --input "${work}/payload.json" --jq .sha)"

	message="$(printf '%s\n\n%s\n%s\n' "$TITLE" \
		"@astrojs/check latest now accepts TypeScript 7, so the hold is no longer needed." \
		"Refs lgtm-hq/.github#105, lgtm-hq/.github#103.")"
	jq -n --arg message "$message" --arg tree "$tree_sha" --arg parent "$parent" \
		'{message: $message, tree: $tree, parents: [$parent]}' >"${work}/payload.json"
	gh api "repos/${REPOSITORY}/git/commits" --input "${work}/payload.json" --jq .sha
}

# Write <commit>'s renovate-config.json minus the hold to <out> and set
# hold_state to "removed", or to "absent" when that commit has no hold rule.
# Fails closed: a fetch error, a node error or any other answer returns 1, so
# an error is never mistaken for "no hold rule". Call it as a plain command
# (`edit_from ... || exit 1`), never inside $(...).
hold_state=""
edit_from() {
	local commit="$1" out="$2" result
	hold_state=""
	if ! gh api -H "Accept: application/vnd.github.raw+json" \
		"repos/${REPOSITORY}/contents/${FILE}?ref=${commit}" >"${work}/current.json"; then
		echo "::error::fetching ${FILE} at ${commit} failed" >&2
		return 1
	fi
	if ! result="$(node "${SCRIPTS_DIR}/renovate/astro-check-ts7.cjs" remove \
		"${work}/current.json" "$out")"; then
		echo "::error::removing the hold from ${FILE} at ${commit} failed" >&2
		return 1
	fi
	case "$result" in
	removed | absent) hold_state="$result" ;;
	*)
		echo "::error::unexpected answer from astro-check-ts7.cjs remove: ${result}" >&2
		return 1
		;;
	esac
}

same_repo_pr() {
	local state="$1" filter="$2"
	gh pr list --repo "$REPOSITORY" --head "$BRANCH" --base "$BASE_BRANCH" \
		--state "$state" --json number,mergedAt,isCrossRepository \
		--jq "[.[] | select(.isCrossRepository == false)${filter}][0].number // empty"
}

open_pr="$(same_repo_pr open "")"

if [[ -z "$open_pr" ]]; then
	closed_unmerged="$(same_repo_pr closed " | select(.mergedAt == null)")"
	if [[ -n "$closed_unmerged" ]]; then
		echo "::notice title=TypeScript 7 hold PR closed::PR #${closed_unmerged} from" \
			"${BRANCH} was closed without merging; leaving it closed. Reopen it" \
			"to resume updates."
		exit 0
	fi
fi

head_sha="$(ref_sha "$BRANCH")"

if [[ -z "$head_sha" ]]; then
	base_sha="$(ref_sha "$BASE_BRANCH")"
	if [[ -z "$base_sha" ]]; then
		echo "::error::base branch ${BASE_BRANCH} does not exist" >&2
		exit 1
	fi
	edit_from "$base_sha" "${work}/edited.json" || exit 1
	if [[ "$hold_state" == "absent" ]]; then
		echo "${BASE_BRANCH}@${base_sha} has no hold rule; nothing to do."
		exit 0
	fi
	commit_sha="$(make_commit "$base_sha" "${work}/edited.json")"
	gh api --method POST "repos/${REPOSITORY}/git/refs" \
		-f ref="refs/heads/${BRANCH}" -f sha="$commit_sha" --silent
	echo "Created ${BRANCH} at ${commit_sha} (parent ${BASE_BRANCH}@${base_sha})."
else
	edit_from "$head_sha" "${work}/edited.json" || exit 1
	if [[ "$hold_state" == "removed" ]]; then
		commit_sha="$(make_commit "$head_sha" "${work}/edited.json")"
		gh api --method PATCH "repos/${REPOSITORY}/git/refs/heads/${BRANCH}" \
			-f sha="$commit_sha" -F force=false --silent
		echo "Added ${commit_sha} on top of ${BRANCH}@${head_sha}."
	else
		echo "${BRANCH}@${head_sha} has no hold rule; leaving the branch alone."
	fi
fi

if [[ -n "$open_pr" ]]; then
	gh pr edit "$open_pr" --repo "$REPOSITORY" --title "$TITLE" --body-file "$BODY_PATH"
	echo "Updated PR #${open_pr}."
else
	gh pr create --repo "$REPOSITORY" --base "$BASE_BRANCH" --head "$BRANCH" \
		--title "$TITLE" --body-file "$BODY_PATH" --label dependencies
fi
