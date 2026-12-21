#!/usr/bin/env node
// Decide whether the shared Renovate preset can drop its TypeScript < 7 hold
// for Astro sites (#103), and produce the edited preset and PR body (#105).
//
// The hold exists because @astrojs/check peer-requires TypeScript < 7.
// Renovate cannot condition one package's allowedVersions on another package's
// peerDependencies, so this script reads the npm registry instead:
//
//   1. dist-tags.latest of @astrojs/check (other dist-tags are ignored, and a
//      pre-release `latest` never lifts the hold);
//   2. that version's peerDependencies.typescript;
//   3. dist-tags.latest of typescript, the version Renovate will propose.
//
// The hold is lifted when typescript latest is stable, at least 7.0.0, and
// satisfies the peer range under npm semver rules. Anything unexpected fails
// closed: an absent or empty peer range keeps the hold, and an unparsable
// range (including a bare operator) throws.
//
// No dependencies: runs on the runner's preinstalled Node.
"use strict";

const { readFileSync, writeFileSync, appendFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");

const REGISTRY = "https://registry.npmjs.org";
const CHECK_PACKAGE = "@astrojs/check";
const ISSUE_URL = "https://github.com/lgtm-hq/.github/issues/105";
const HOLD_PR_URL = "https://github.com/lgtm-hq/.github/pull/103";
const ASTRO_ISSUE_URL = "https://github.com/withastro/astro/issues/17268";

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

const VERSION_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * Parse a full semver version. Returns null when the string is not one.
 * @param {string} text
 * @returns {{major: number, minor: number, patch: number, prerelease: string[]} | null}
 */
function parseVersion(text) {
  const match = VERSION_RE.exec(String(text).trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    return Math.sign(Number(a) - Number(b));
  }
  if (aNum) {
    return -1;
  }
  if (bNum) {
    return 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare two parsed versions with semver precedence.
 * @returns {number} -1, 0 or 1
 */
function compareVersions(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) {
      return a[key] < b[key] ? -1 : 1;
    }
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    // A release sorts after any of its pre-releases.
    return Math.sign(b.prerelease.length - a.prerelease.length);
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    if (a.prerelease[index] === undefined) {
      return -1;
    }
    if (b.prerelease[index] === undefined) {
      return 1;
    }
    const result = compareIdentifiers(a.prerelease[index], b.prerelease[index]);
    if (result !== 0) {
      return result;
    }
  }
  return 0;
}

function isStable(text) {
  const version = parseVersion(text);
  return version !== null && version.prerelease.length === 0;
}

// ---------------------------------------------------------------------------
// Ranges (npm semver grammar: ||, hyphen ranges, ^, ~, x-ranges, comparators)
// ---------------------------------------------------------------------------

const PARTIAL_RE =
  /^v?(\*|x|X|0|[1-9]\d*)(?:\.(\*|x|X|0|[1-9]\d*)(?:\.(\*|x|X|0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?)?$/;

function isWildcard(part) {
  return part === undefined || part === "*" || part === "x" || part === "X";
}

/**
 * Parse a partial version such as `7`, `7.1`, `7.x`, `7.1.2-rc.1`.
 * A number after a wildcard (`7.x.3`, `x.7.0`) is not valid npm semver, and
 * neither is a pre-release on a wildcard patch: both throw (fail closed).
 */
function parsePartial(text, range) {
  if (text === "" || text === "*" || text === "x" || text === "X") {
    return { major: null, minor: null, patch: null, prerelease: [] };
  }
  const match = PARTIAL_RE.exec(text);
  if (!match) {
    throw new Error(`unsupported version "${text}" in range "${range}"`);
  }
  const parts = [match[1], match[2], match[3]];
  const numbers = [];
  for (const part of parts) {
    if (isWildcard(part)) {
      numbers.push(null);
    } else if (numbers.includes(null)) {
      throw new Error(`unsupported version "${text}" in range "${range}"`);
    } else {
      numbers.push(Number(part));
    }
  }
  if (match[4] && numbers[2] === null) {
    throw new Error(`unsupported version "${text}" in range "${range}"`);
  }
  return {
    major: numbers[0],
    minor: numbers[1],
    patch: numbers[2],
    prerelease: numbers[2] !== null && match[4] ? match[4].split(".") : [],
  };
}

function version(major, minor, patch, prerelease = []) {
  return { major, minor, patch, prerelease };
}

// Lowest version of the next major/minor: `<X.0.0-0` excludes its pre-releases.
function nextMajor(p) {
  return version(p.major + 1, 0, 0, ["0"]);
}
function nextMinor(p) {
  return version(p.major, p.minor + 1, 0, ["0"]);
}
function nextPatch(p) {
  return version(p.major, p.minor, p.patch + 1, ["0"]);
}
function floor(p) {
  return version(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease);
}

/** Desugar one comparator token into primitive {op, version} comparators. */
function desugar(token, range) {
  const match = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(token);
  const op = match[1] ?? "";
  if (op !== "" && match[2] === "") {
    // `>=` with no version would otherwise mean "any version".
    throw new Error(`unsupported bare operator "${op}" in range "${range}"`);
  }
  const p = parsePartial(match[2], range);

  if (p.major === null) {
    // `*`, `x`, `>=*`: any version. `<*` and `>*`: nothing.
    return op === "<" || op === ">" ? [{ op: "<", version: version(0, 0, 0, ["0"]) }] : [];
  }

  switch (op) {
    case "^": {
      const lower = { op: ">=", version: floor(p) };
      if (p.major !== 0 || p.minor === null) {
        return [lower, { op: "<", version: nextMajor(p) }];
      }
      if (p.minor !== 0 || p.patch === null) {
        return [lower, { op: "<", version: nextMinor(p) }];
      }
      return [lower, { op: "<", version: nextPatch(p) }];
    }
    case "~":
    case "~>": {
      const lower = { op: ">=", version: floor(p) };
      if (p.minor === null) {
        return [lower, { op: "<", version: nextMajor(p) }];
      }
      return [lower, { op: "<", version: nextMinor(p) }];
    }
    case "":
    case "=": {
      if (p.minor === null) {
        return [
          { op: ">=", version: floor(p) },
          { op: "<", version: nextMajor(p) },
        ];
      }
      if (p.patch === null) {
        return [
          { op: ">=", version: floor(p) },
          { op: "<", version: nextMinor(p) },
        ];
      }
      return [{ op: "=", version: floor(p) }];
    }
    case ">":
      if (p.minor === null) {
        return [{ op: ">=", version: version(p.major + 1, 0, 0) }];
      }
      if (p.patch === null) {
        return [{ op: ">=", version: version(p.major, p.minor + 1, 0) }];
      }
      return [{ op: ">", version: floor(p) }];
    case ">=":
      return [{ op: ">=", version: floor(p) }];
    case "<":
      return [
        {
          op: "<",
          version: version(
            p.major,
            p.minor ?? 0,
            p.patch ?? 0,
            p.patch === null ? ["0"] : p.prerelease,
          ),
        },
      ];
    case "<=":
      if (p.minor === null) {
        return [{ op: "<", version: nextMajor(p) }];
      }
      if (p.patch === null) {
        return [{ op: "<", version: nextMinor(p) }];
      }
      return [{ op: "<=", version: floor(p) }];
    default:
      throw new Error(`unsupported operator "${op}" in range "${range}"`);
  }
}

function desugarHyphen(from, to, range) {
  const low = parsePartial(from, range);
  const high = parsePartial(to, range);
  const comparators = [];
  if (low.major !== null) {
    comparators.push({ op: ">=", version: floor(low) });
  }
  if (high.major !== null) {
    if (high.minor === null) {
      comparators.push({ op: "<", version: nextMajor(high) });
    } else if (high.patch === null) {
      comparators.push({ op: "<", version: nextMinor(high) });
    } else {
      comparators.push({ op: "<=", version: floor(high) });
    }
  }
  return comparators;
}

/**
 * Parse an npm semver range into a list of comparator sets (OR of ANDs).
 * Throws on anything it does not understand, so callers fail closed.
 * @param {string} range
 */
function parseRange(range) {
  if (typeof range !== "string") {
    throw new Error(`range must be a string, got ${typeof range}`);
  }
  return range.split("||").map((raw) => {
    // Glue operators to their version: `>= 7` -> `>=7`.
    const set = raw.trim().replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, "$1");
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(set);
    if (hyphen) {
      return desugarHyphen(hyphen[1], hyphen[2], range);
    }
    if (set === "") {
      return [];
    }
    return set.split(/\s+/).flatMap((token) => desugar(token, range));
  });
}

function testComparator(comparator, candidate) {
  const order = compareVersions(candidate, comparator.version);
  switch (comparator.op) {
    case "=":
      return order === 0;
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    default:
      throw new Error(`unknown comparator ${comparator.op}`);
  }
}

/**
 * npm `semver.satisfies` for stable candidate versions. Pre-release candidates
 * are rejected outright: the hold is only lifted for stable TypeScript.
 */
function satisfies(text, range) {
  const candidate = parseVersion(text);
  if (candidate === null || candidate.prerelease.length > 0) {
    return false;
  }
  return parseRange(range).some((set) =>
    set.every((comparator) => testComparator(comparator, candidate)),
  );
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

/**
 * Decide from registry metadata whether the hold can be lifted.
 * @param {object} checkPackument abbreviated packument of @astrojs/check
 * @param {object} typescriptPackument abbreviated packument of typescript
 */
function decide(checkPackument, typescriptPackument) {
  const latest = checkPackument?.["dist-tags"]?.latest;
  if (typeof latest !== "string" || !isStable(latest)) {
    return {
      lift: false,
      reason: `${CHECK_PACKAGE} dist-tags.latest is ${JSON.stringify(latest)}, not a stable version`,
    };
  }
  const manifest = checkPackument.versions?.[latest];
  if (!manifest) {
    return {
      lift: false,
      reason: `${CHECK_PACKAGE}@${latest} is missing from the registry metadata`,
    };
  }
  const peerRange = manifest.peerDependencies?.typescript;
  if (typeof peerRange !== "string" || peerRange.trim() === "") {
    return {
      lift: false,
      checkVersion: latest,
      reason: `${CHECK_PACKAGE}@${latest} declares no typescript peer range; keeping the hold`,
    };
  }
  // parseRange throws on an unparsable range: fail the run, do not guess.
  parseRange(peerRange);
  // Renovate proposes typescript's `latest`, so that is the version the peer
  // range must accept; an older 7.x passing would not make the update safe.
  const typescriptLatest = typescriptPackument?.["dist-tags"]?.latest;
  const base = { checkVersion: latest, peerRange, typescriptLatest };
  if (typeof typescriptLatest !== "string" || !isStable(typescriptLatest)) {
    return {
      lift: false,
      ...base,
      reason: `typescript dist-tags.latest is ${JSON.stringify(typescriptLatest)}, not a stable version`,
    };
  }
  if (parseVersion(typescriptLatest).major < 7) {
    return {
      lift: false,
      ...base,
      reason: `typescript latest is ${typescriptLatest}; the hold only matters from 7.0.0`,
    };
  }
  if (!satisfies(typescriptLatest, peerRange)) {
    return {
      lift: false,
      ...base,
      reason: `${CHECK_PACKAGE}@${latest} peer range "${peerRange}" does not admit typescript latest ${typescriptLatest}`,
    };
  }
  return {
    lift: true,
    ...base,
    reason: `${CHECK_PACKAGE}@${latest} peer range "${peerRange}" admits typescript latest ${typescriptLatest}`,
  };
}

// ---------------------------------------------------------------------------
// Editing renovate-config.json
// ---------------------------------------------------------------------------

/** True for the TS<7 hold rule added in #103. */
function isHoldRule(rule) {
  return (
    Array.isArray(rule?.matchPackageNames) &&
    rule.matchPackageNames.length === 1 &&
    rule.matchPackageNames[0] === "typescript" &&
    rule.allowedVersions === "<7"
  );
}

/**
 * Find the [start, end) offsets of each element of the top-level
 * `packageRules` array. A small JSON scanner, string- and escape-aware.
 */
function packageRuleSpans(text) {
  let depth = 0;
  let index = 0;
  let lastKey = null;
  let inRules = false;
  let elementStart = -1;
  const spans = [];

  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      const start = index;
      index += 1;
      while (text[index] !== '"') {
        index += text[index] === "\\" ? 2 : 1;
        if (index >= text.length) {
          throw new Error("unterminated string in renovate-config.json");
        }
      }
      index += 1;
      if (depth === 1 && !inRules) {
        lastKey = JSON.parse(text.slice(start, index));
      }
      if (inRules && depth === 2 && elementStart === -1) {
        throw new Error("packageRules holds a non-object element");
      }
      continue;
    }
    if (char === "{" || char === "[") {
      if (depth === 1 && char === "[" && lastKey === "packageRules" && !inRules) {
        inRules = true;
      } else if (inRules && depth === 2 && char === "{") {
        elementStart = index;
      }
      depth += 1;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      if (inRules && depth === 2 && char === "}") {
        spans.push([elementStart, index + 1]);
        elementStart = -1;
      } else if (inRules && depth === 1) {
        return spans;
      }
    }
    index += 1;
  }
  throw new Error("renovate-config.json has no top-level packageRules array");
}

/**
 * Remove the TS<7 hold rule from the preset text, keeping every other byte.
 * Returns null when the rule is not present.
 * @param {string} text contents of renovate-config.json
 */
function removeHoldRule(text) {
  const config = JSON.parse(text);
  const rules = config.packageRules;
  if (!Array.isArray(rules)) {
    throw new Error("renovate-config.json has no packageRules array");
  }
  const matches = rules
    .map((rule, index) => (isHoldRule(rule) ? index : -1))
    .filter((index) => index >= 0);
  if (matches.length === 0) {
    return null;
  }
  if (matches.length > 1) {
    throw new Error(`expected one TypeScript < 7 hold rule, found ${matches.length}`);
  }
  const target = matches[0];
  const spans = packageRuleSpans(text);
  if (spans.length !== rules.length) {
    throw new Error(`scanner found ${spans.length} packageRules, JSON.parse found ${rules.length}`);
  }
  let start;
  let end;
  if (target > 0) {
    // Drop `,<ws>{rule}` after the previous element.
    start = spans[target - 1][1];
    end = spans[target][1];
  } else if (spans.length > 1) {
    // First element: drop `{rule},<ws>` up to the next element.
    start = spans[0][0];
    end = spans[1][0];
  } else {
    start = spans[0][0];
    end = spans[0][1];
  }
  const edited = text.slice(0, start) + text.slice(end);

  // Belt and braces: the result must equal the original minus that one rule.
  const expected = { ...config, packageRules: rules.filter((_, index) => index !== target) };
  if (JSON.stringify(JSON.parse(edited)) !== JSON.stringify(expected)) {
    throw new Error("removing the hold rule changed more than the rule itself");
  }
  return edited;
}

// ---------------------------------------------------------------------------
// PR body
// ---------------------------------------------------------------------------

function prBody(decision) {
  return [
    "## Summary",
    "",
    'Removes the `typescript` `allowedVersions: "<7"` hold for Astro sites from the shared Renovate preset.',
    `The latest stable \`${CHECK_PACKAGE}\` now accepts TypeScript 7, so the reason for the hold is gone.`,
    "",
    "## Why",
    "",
    `- \`${CHECK_PACKAGE}\` \`latest\` is **${decision.checkVersion}**.`,
    `- Its \`peerDependencies.typescript\` is \`${decision.peerRange}\`.`,
    `- That range admits \`typescript\` \`latest\`, **${decision.typescriptLatest}**, the version Renovate will propose.`,
    "",
    "Checked with npm semver range rules.",
    "Pre-release dist-tags of both packages are ignored.",
    "",
    "## Before merging",
    "",
    "- [ ] Close and reopen this PR to start its checks. It was opened with the workflow's",
    "      `GITHUB_TOKEN`, and GitHub starts no workflow for an event caused by that token.",
    `- [ ] Confirm ${ASTRO_ISSUE_URL} is closed, and name the Astro release that carries the fix`,
    "      (`astro check` itself refused TypeScript 7 when the hold was added). Astro release: _______",
    "- [ ] Confirm the held sites use that Astro release or newer.",
    "- [ ] After merging, the held repos receive TypeScript 7 PRs from Renovate. Their duplicate local holds were removed in #103's follow-ups.",
    "",
    "## Related Issues",
    "",
    `- Closes ${ISSUE_URL}`,
    `- Lifts the hold added in ${HOLD_PR_URL}`,
    "",
    "---",
    "",
    "Opened by `.github/workflows/lift-typescript-7-hold.yml`. Later runs update this PR in place.",
    "Closing it without merging stops the workflow from reopening it.",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function fetchPackument(name) {
  const url = `${REGISTRY}/${name.replace("/", "%2f")}`;
  const response = await fetch(url, {
    headers: { accept: "application/vnd.npm.install-v1+json" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`);
  }
  return response.json();
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    appendFileSync(file, `${name}=${value}\n`);
  }
}

/**
 * Usage:
 *   astro-check-ts7.cjs <renovate-config.json> <out-dir>
 *     Decide from the registry. Outputs (GITHUB_OUTPUT): lift, changed, and
 *     when changed the paths config-path and body-path inside <out-dir>.
 *   astro-check-ts7.cjs remove <in> <out>
 *     Remove the hold from <in> into <out>; prints "removed" or "absent".
 */
async function main(argv) {
  if (argv[0] === "remove") {
    const [, input, output] = argv;
    if (!input || !output) {
      throw new Error("usage: astro-check-ts7.cjs remove <in> <out>");
    }
    const edited = removeHoldRule(readFileSync(input, "utf8"));
    if (edited === null) {
      console.log("absent");
      return;
    }
    writeFileSync(output, edited);
    console.log("removed");
    return;
  }
  const [configPath, outDir] = argv;
  if (!configPath || !outDir) {
    throw new Error("usage: astro-check-ts7.cjs <renovate-config.json> <out-dir>");
  }
  const [checkPackument, typescriptPackument] = await Promise.all([
    fetchPackument(CHECK_PACKAGE),
    fetchPackument("typescript"),
  ]);
  const decision = decide(checkPackument, typescriptPackument);
  console.log(decision.reason);
  setOutput("lift", String(decision.lift));
  if (!decision.lift) {
    setOutput("changed", "false");
    return;
  }
  const edited = removeHoldRule(readFileSync(configPath, "utf8"));
  if (edited === null) {
    console.log("The hold rule is already gone from renovate-config.json; nothing to do.");
    setOutput("changed", "false");
    return;
  }
  mkdirSync(outDir, { recursive: true });
  const editedPath = path.join(outDir, "renovate-config.json");
  const bodyPath = path.join(outDir, "pr-body.md");
  writeFileSync(editedPath, edited);
  writeFileSync(bodyPath, prBody(decision));
  setOutput("changed", "true");
  setOutput("config-path", editedPath);
  setOutput("body-path", bodyPath);
}

module.exports = {
  compareVersions,
  decide,
  isHoldRule,
  parseRange,
  parseVersion,
  prBody,
  removeHoldRule,
  satisfies,
};

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error title=TypeScript 7 hold check failed::${error.message}`);
    process.exit(1);
  });
}
