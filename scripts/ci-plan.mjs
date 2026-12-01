// The CI plan (CI speed plan, Task 3): decides whether a pull request to main needs ci.yml's heavy jobs (the Rust job, the
// end-to-end job and the installer) or only the quick ones. `heavy=false` ("light") is said only when every file the pull request
// changes is on a short list of files no heavy job reads (INERT). Anything else, and anything this script does not understand, is
// heavy: a missing event, another base, a push, a manual run, a checkout that is not a merge, an empty list of files, a git error,
// a path of an odd shape. The rule is an allow-list of exact names and three plain folders; there is no pattern to get wrong.
//
// What the heavy jobs read was checked by grep (the build report lists each command): crates/, ui/, e2e/, Cargo.*, the toolchain
// files, LICENSE and THIRD-PARTY-NOTICES.md (the installer's licence step reads it), build-installer.yml and ci.yml, and every
// script but the site's own. `scan` and `ui` read docs/ and the workflows in their tests, so they always run, never by path.
//
// On a pull request GitHub checks out a merge commit of the pull request into the base branch: HEAD's first parent is the base
// branch's tip, so `git diff HEAD^1 HEAD` is exactly what merging would change. `--no-renames` lists a file moved out of crates/
// as a deletion there as well as an addition (git's default shows only the new name, which could be inert).
//
// Trust: a pull request brings its own copy of this script, so it proves what that pull request's files say; main's push run always
// uses main's own, and always runs everything (the plan's "Trust assumption").
//
//   EVENT=pull_request BASE=main node scripts/ci-plan.mjs     writes heavy=true|false and event=... to $GITHUB_OUTPUT

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Files and folders no heavy job reads. Exact names, and three folders; no other pattern. An entry a heavy job reads is dropped,
 * never worked around. Never inert: THIRD-PARTY-NOTICES.md, LICENSE, ci.yml, build-installer.yml, this script and its test, ci-gate.mjs,
 * every other script, Cargo.*, rust-toolchain.toml, about.toml, ui/, e2e/, crates/.
 */
export const INERT = {
  prefixes: ["docs/", "site/", "site-deploy/"],
  files: [
    "README.md",
    "SECURITY.md",
    "ARCHITECTURE.md",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "RELEASING.md",
    ".github/workflows/site.yml",
    ".github/workflows/release.yml",
    "scripts/site-browser.mjs",
    "scripts/site-build.mjs",
    "scripts/site-picture.mjs",
    "scripts/site-verify.mjs",
    "scripts/site.test.mjs",
  ],
};

const ODD = "an odd path";
const NOT_LISTED = "not on the inert list";

/** Whether a path has the plain shape of a repository path: no empty, `.` or `..` piece, no backslash, no control character. */
function plainShape(path) {
  if (typeof path !== "string" || path === "") return false;
  for (const piece of path.split("/")) {
    if (piece === "" || piece === "." || piece === "..") return false;
    if (piece.includes("\\")) return false;
    for (let i = 0; i < piece.length; i += 1) {
      const code = piece.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) return false;
    }
  }
  return true;
}

/** One path's classification: `{ inert, rule }`, the rule being what it matched (or why it did not). Exact, case-sensitive. */
export function classify(path) {
  if (!plainShape(path)) return { inert: false, rule: `${ODD}: ${NOT_LISTED}` };
  if (INERT.files.includes(path)) return { inert: true, rule: path };
  for (const prefix of INERT.prefixes) {
    if (path.startsWith(prefix) && path.length > prefix.length) return { inert: true, rule: `${prefix}**` };
  }
  return { inert: false, rule: NOT_LISTED };
}

const SHA = /^[0-9a-f]{40,64}$/;

/**
 * "false" (light) only for a pull request to main whose checkout is a two-parent merge and whose list of changed files is not empty
 * and has only inert files; "true" (heavy) for everything else, an error included. Pure: it reads nothing but its argument.
 */
export function decide({ event, base, parents, paths, error } = {}) {
  if (error) return "true";
  if (event !== "pull_request") return "true";
  if (base !== "main") return "true";
  if (!Array.isArray(parents) || parents.length !== 2 || !parents.every((p) => typeof p === "string" && SHA.test(p))) return "true";
  if (!Array.isArray(paths) || paths.length === 0) return "true";
  return paths.every((path) => classify(path).inert) ? "false" : "true";
}

function git(args) {
  const done = spawnSync("git", args, { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28 });
  if (done.error) return { error: `git ${args[0]} could not start: ${done.error.message}` };
  if (done.status !== 0) return { error: `git ${args.join(" ")} failed (${done.status}): ${String(done.stderr).trim()}` };
  return { out: done.stdout };
}

/**
 * Reads what the decision needs from the repository in the current folder: HEAD's parents and the files changed between its first
 * parent and itself. Any failure comes back as `error`, and the decision on an error is heavy.
 */
export function readChange() {
  const log = git(["rev-list", "--parents", "-n", "1", "HEAD"]);
  if (log.error) return { parents: [], paths: [], error: log.error };
  const parents = log.out.trim().split(/\s+/).slice(1);
  if (parents.length !== 2) return { parents, paths: [], error: parents.length < 2 ? "HEAD is not a merge commit" : "HEAD has more than two parents" };
  const diff = git(["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"]);
  if (diff.error) return { parents, paths: [], error: diff.error };
  const paths = diff.out.split("\0");
  if (paths.at(-1) === "") paths.pop(); // -z ends every name with a NUL
  return { parents, paths, error: null };
}

const printable = (value) => JSON.stringify(value);

/** What the job prints: the inputs, every changed path with the rule it matched, and the verdict, so a run's log shows why. */
export function report({ event, base, parents, paths, error }, heavy) {
  const lines = [`CI plan: event ${printable(event ?? "")}, base ${printable(base ?? "")}`];
  if (error) lines.push(`  not decided from the files: ${error}`);
  else if (event === "pull_request" && base === "main") {
    lines.push(`  HEAD is a merge of ${parents.length} parents; ${paths.length} changed path${paths.length === 1 ? "" : "s"}:`);
    for (const path of paths) {
      const { inert, rule } = classify(path);
      lines.push(`    ${printable(path)}  ${inert ? "inert" : "not inert"} (${rule})`);
    }
  } else lines.push("  not a pull request to main: every job runs");
  lines.push(`CI plan: heavy=${heavy}${heavy === "true" ? " (the heavy jobs run)" : " (every changed path is inert: the heavy jobs are skipped)"}`);
  return lines.join("\n");
}

/** Runs the plan for an environment; returns what to print, what to write to GITHUB_OUTPUT, and the exit code. */
export function run(env, read = readChange) {
  const event = env.EVENT;
  const base = env.BASE;
  let change = { parents: [], paths: [], error: null };
  // Only a pull request to main can be light, so only then is the repository asked anything.
  if (event === "pull_request" && base === "main") {
    try {
      change = read();
    } catch (error) {
      change = { parents: [], paths: [], error: `reading the change failed: ${error.message}` };
    }
  }
  const heavy = decide({ event, base, ...change });
  // The event is echoed for the log and the gate's readers; only plain event names are, so no value can add a line to the output.
  const echoed = /^[a-z_]{0,40}$/.test(event ?? "") ? (event ?? "") : "other";
  return { out: report({ event, base, ...change }, heavy), output: `heavy=${heavy}\nevent=${echoed}\n`, code: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code = 0;
  let result;
  try {
    result = run(process.env);
  } catch (error) {
    // Nothing should reach here; if it does, the answer is heavy.
    result = { out: `CI plan: unexpected failure (${error.message}): heavy=true`, output: "heavy=true\nevent=other\n", code: 0 };
  }
  console.log(result.out);
  const target = process.env.GITHUB_OUTPUT;
  if (target) {
    try {
      appendFileSync(target, result.output);
    } catch (error) {
      console.error(`CI plan: could not write the answer to GITHUB_OUTPUT (${error.message})`);
      code = 1; // the job fails, and so does the gate: no answer is never "light"
    }
  } else console.log(result.output.trimEnd());
  process.exitCode = code || result.code;
}
