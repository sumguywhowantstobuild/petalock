// CI speed plan, Task A: test vaults are made at the read floor's key-derivation cost (64 MiB, 3 passes) instead of the
// one-second calibration a real vault gets, and no shipped build can reach that. Three checks keep it so:
//
//   1. Call sites (files only): `use_floor_for_test_vaults`, the switch that turns the floor on, is called only from test code:
//      files under a crate's `tests/` folder, and the desktop shell's `testing.rs`, whose first live line is `#![cfg(test)]`
//      (a commented one does not count). Anywhere else its name may appear only in a comment, and once as the definition in
//      the engine's seam. An allow-list of shapes, not a search for bad ones: an alias, a string or a re-export in app code
//      fails too. The files are the ones Git tracks or would add, so nothing is skipped by folder name.
//   2. Release refusal (cargo): `cargo check -p petalock-core --release --features test-internals` fails with the engine's
//      own message (a `compile_error!` in crates/petalock-core/src/lib.rs), and the same without the feature builds.
//   3. Shipped builds (cargo): for each command that builds the app that ships, the engine's resolved feature set (what
//      `cargo tree` lists for a build, dev-dependencies left out) does not hold `test-internals`.
//   4. The installer's inputs (files only): the feature set in 3 is recorded for `cargo tauri build` as the workflow runs it.
//      Tauri can take features from its flags (`-f`, `--features`) and from its configuration (`build.features`, in any
//      config it merges), so any such input, and any config that is not one of the two recorded, fails here.
//
//   node scripts/test-cost-guard.mjs     runs the four; exit 0 all held, 1 any failed. Run by CI's `rust` job (both legs)
//                                        and by `node scripts/check.mjs`.
//
// The tests (scripts/test-cost-guard.test.mjs) run in the scan job, which has no Rust: they use a fake `cargo` and files.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The engine's `compile_error!` message (crates/petalock-core/src/lib.rs says it; a test keeps the two equal). */
export const GUARD_MESSAGE = "the test-internals feature must not be built without debug assertions";

/** The tauri-cli the installer build installs. Its `build_options` (tauri-cli 2.12.5, src/interface/rust.rs) adds `--bins` and `tauri/custom-protocol`. */
export const TAURI_CLI_VERSION = "2.12.5";

/**
 * Every command that builds the app that ships, as the engine's feature set is resolved for it. `package` and `features`
 * are what `cargo build` is given (tauri-cli passes the app's package by the folder it runs in).
 */
export const SHIPPED_BUILDS = [
  {
    name: "CI's release build and the local check's: cargo build -p petalock-desktop --release --locked --features custom-protocol",
    package: "petalock-desktop",
    features: ["custom-protocol"],
  },
  {
    name: `the installer (build-installer.yml, and so release.yml): cargo tauri build, tauri-cli ${TAURI_CLI_VERSION}, which adds tauri/custom-protocol`,
    package: "petalock-desktop",
    features: ["tauri/custom-protocol"],
  },
];

/** The target the app is shipped for; asked for by name, so either CI leg checks the same tree. */
const SHIPPED_TARGET = "x86_64-pc-windows-msvc";

// ---- 1. the call sites ------------------------------------------------------------------------------------------------

const SWITCH = "use_floor_for_test_vaults";
const SEAM = "crates/petalock-core/src/vault/mod.rs";
const DESKTOP_TESTING = "crates/petalock-desktop/src/testing.rs";
const TESTS_FOLDER = /^crates\/[^/]+\/tests\//;
const DEFINITION = /^\s*pub fn use_floor_for_test_vaults\(\) \{\s*$/;
const FILE_IS_TEST_ONLY = "#![cfg(test)]";

/** The Rust files Git tracks, or would add (not ignored), under `root`: paths relative, with `/`. Throws if Git cannot say. */
export function gitRustFiles(root) {
  // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- every argument is a fixed string in this file
  const result = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.rs"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) throw new Error(`git ls-files failed (${result.status === null ? "git did not run" : `exit ${result.status}`}): ${result.stderr ?? ""}`);
  return result.stdout.split("\0").filter((path) => path !== "");
}

/**
 * Every Rust file Git lists for `root` as `{ path, text }`. No folder is skipped by name: what Git ignores is the only
 * exclusion. A file Git still lists but that is gone from the disk (deleted, not yet staged) is not read.
 */
export function readRepoFiles(root, { list = gitRustFiles } = {}) {
  return list(root)
    .filter((path) => existsSync(join(root, path)))
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

/**
 * Whether `text` starts, after whitespace and comments (line and nested block ones), with `attribute`: that is, the
 * attribute is live code and the first item of the file, not words inside a comment.
 */
export function startsWithLiveAttribute(text, attribute) {
  let at = 0;
  for (;;) {
    while (at < text.length && /\s/.test(text[at])) at += 1;
    if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      if (end === -1) return false;
      at = end + 1;
    } else if (text.startsWith("/*", at)) {
      let depth = 0;
      for (;;) {
        if (at >= text.length) return false;
        if (text.startsWith("/*", at)) { depth += 1; at += 2; }
        else if (text.startsWith("*/", at)) { depth -= 1; at += 2; if (depth === 0) break; }
        else at += 1;
      }
    } else {
      return text.startsWith(attribute, at);
    }
  }
}

/**
 * Looks at every line that names the switch, in `files` (`{ path, text }`). Allowed: a comment-only line anywhere; any line
 * of a file under `crates/<crate>/tests/`; any line of the desktop's `testing.rs`, when that file is itself test-only (its
 * first live line is `#![cfg(test)]`, whatever declares the module); and, in the engine's seam, its one definition line.
 * Anything else is a problem, with its file and line. It also fails when it saw too little to prove anything: no files, no
 * definition, or no call site of either kind.
 */
export function scanFloorCalls(files) {
  const problems = [];
  const calls = [];
  const definitions = [];
  if (files.length === 0) problems.push("no Rust files were read, so nothing was checked");
  for (const { path, text } of files) {
    if (!text.includes(SWITCH)) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      if (!line.includes(SWITCH) || /^\s*\/\//.test(line)) return;
      const at = { path, line: index + 1 };
      if (TESTS_FOLDER.test(path) || path === DESKTOP_TESTING) calls.push(at);
      else if (path === SEAM && DEFINITION.test(line)) definitions.push(at);
      else problems.push(`${path}:${index + 1}: ${SWITCH} outside test code: ${line.trim()}`);
    });
  }
  if (calls.some((call) => call.path === DESKTOP_TESTING)) {
    const testing = files.find((file) => file.path === DESKTOP_TESTING);
    if (!testing || !startsWithLiveAttribute(testing.text, FILE_IS_TEST_ONLY)) {
      problems.push(`${DESKTOP_TESTING} calls ${SWITCH}, but its first live line is not ${FILE_IS_TEST_ONLY} (a commented one does not count)`);
    }
  }
  if (definitions.length !== 1) problems.push(`expected the one definition of ${SWITCH} in ${SEAM}, found ${definitions.length}`);
  if (!calls.some((call) => TESTS_FOLDER.test(call.path))) problems.push(`found no call in a tests/ folder (found ${calls.length} call lines in all): the scan may be looking at nothing`);
  if (!calls.some((call) => call.path === DESKTOP_TESTING)) problems.push(`found no call in ${DESKTOP_TESTING} (found ${calls.length} call lines in all): the scan may be looking at nothing`);
  return { ok: problems.length === 0, calls, definitions, problems };
}

// ---- 2 and 3. the cargo checks ----------------------------------------------------------------------------------------

/** Runs `cargo <args>` in the repository; `{ status, stdout, stderr }`, with a null status when cargo could not start. */
export function cargoRun(args) {
  // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- every argument is a fixed string in this file
  const result = spawnSync("cargo", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const said = (result) => `${result.stdout}\n${result.stderr}`;
const trouble = (result) => (result.status === null ? "cargo did not run" : `exit ${result.status}`);

/** The command line `cargo build` is given for a shipped build that is a plain `cargo build` (the first of `SHIPPED_BUILDS`). */
export function cargoBuildLine(build) {
  return `cargo build -p ${build.package} --release --locked --features ${build.features.join(",")}`;
}

/** The refusal: the feature in a release build fails with the engine's message, and without the feature the same build passes. */
export function checkReleaseRefusal(run) {
  const problems = [];
  const withFeature = run(["check", "-p", "petalock-core", "--release", "--locked", "--features", "test-internals"]);
  if (withFeature.status === null) problems.push(`the release build with test-internals did not run (${trouble(withFeature)})`);
  else if (withFeature.status === 0) problems.push("the release build with test-internals was not refused: it built in release");
  else if (!said(withFeature).includes(GUARD_MESSAGE)) problems.push(`the release build with test-internals failed (${trouble(withFeature)}) without the guard's message: "${GUARD_MESSAGE}"`);
  const without = run(["check", "-p", "petalock-core", "--release", "--locked"]);
  if (without.status !== 0) problems.push(`the release build without test-internals did not pass (${trouble(without)})`);
  return { ok: problems.length === 0, problems };
}

/** The `{lib}|{f}` lines of a `cargo tree` for `petalock_core`: how many there were, and every feature on them. */
export function coreFeaturesIn(treeText) {
  const features = new Set();
  let lines = 0;
  for (const line of treeText.split(/\r?\n/)) {
    const match = /^petalock_core\|(\S*)/.exec(line);
    if (!match) continue;
    lines += 1;
    for (const feature of match[1].split(",")) if (feature !== "") features.add(feature);
  }
  return { lines, features };
}

/** The `cargo tree` arguments for a shipped build: what it compiles (normal and build dependencies), for the shipped target. */
export function treeArgs(build) {
  return ["tree", "--locked", "-p", build.package, "--features", build.features.join(","), "--target", SHIPPED_TARGET, "-e", "normal,build", "--prefix", "none", "-f", "{lib}|{f}"];
}

/** Every shipped build's resolved engine features lack `test-internals`, and the engine was seen in each tree. */
export function checkShippedBuilds(run) {
  const problems = [];
  for (const build of SHIPPED_BUILDS) {
    const result = run(treeArgs(build));
    if (result.status !== 0) {
      problems.push(`${build.name}: cargo tree failed (${trouble(result)})`);
      continue;
    }
    const core = coreFeaturesIn(result.stdout);
    if (core.lines === 0) problems.push(`${build.name}: the tree holds no petalock_core line (the output changed, or the engine is gone)`);
    else if (core.features.has("test-internals")) problems.push(`${build.name}: petalock-core is built with the test-internals feature`);
  }
  return { ok: problems.length === 0, problems };
}

// ---- 4. the installer's inputs ------------------------------------------------------------------------------------------

const INSTALLER_WORKFLOW = ".github/workflows/build-installer.yml";
const DESKTOP_FOLDER = "crates/petalock-desktop";
/** Every Tauri configuration file `cargo tauri build` can read in the app's folder (platform ones and `Tauri.toml` too). */
const TAURI_CONFIG_NAME = /^tauri(\.[a-z0-9_-]+)*\.(conf\.json5?|toml)$/i;
/** The two the installer build is recorded with: the app's own, and the one `--config` merges in for the notices. */
const RECORDED_CONFIGS = ["tauri.conf.json", "tauri.notices.conf.json"];
/** What `--config` may name on the installer's command lines: the notices file, and the version file the workflow writes. */
const RECORDED_CONFIG_ARGS = ["tauri.notices.conf.json", "$config"];
/** A flag that changes what cargo builds, or the features it builds with. */
const BUILD_CHANGING_FLAG = /(?:^|\s)(?:-f|-F|--features|--no-default-features|--profile|--target|--bins|--release)(?=[\s=]|$)/;
/** The one line that writes the version file for a candidate build: the only content `$config` may have. */
const VERSION_FILE_LINE = /WriteAllText\(\$config, '\{"version":"' \+ \$version \+ '"\}'\)/;

/** Reads the installer workflow and the Tauri configuration files of the app's folder under `root`. */
export function readInstallerInputs(root) {
  const configs = {};
  for (const name of readdirSync(join(root, DESKTOP_FOLDER))) {
    if (TAURI_CONFIG_NAME.test(name)) configs[name] = readFileSync(join(root, DESKTOP_FOLDER, name), "utf8");
  }
  return { workflow: readFileSync(join(root, INSTALLER_WORKFLOW), "utf8"), configs };
}

/**
 * The installer's cargo features are recorded (`SHIPPED_BUILDS[1]`: what tauri-cli adds, nothing else). Tauri also takes
 * features from `-f`/`--features` and from `build.features` of any configuration it merges, so this fails when an input
 * departs from the recorded build: a feature or build-changing flag on a `cargo tauri build` line, a `--config` that is not
 * one of the recorded two, a configuration file that is not one of them, `build.features` in any of them, or a version
 * file written with anything but the version. It also fails on seeing too little (no command line, a missing config).
 */
export function checkInstallerInputs({ workflow, configs }) {
  const problems = [];
  for (const name of Object.keys(configs)) {
    if (!RECORDED_CONFIGS.includes(name)) problems.push(`${DESKTOP_FOLDER}/${name}: a Tauri configuration the installer build reads that is not recorded (${RECORDED_CONFIGS.join(", ")})`);
  }
  for (const name of RECORDED_CONFIGS) {
    if (!(name in configs)) {
      problems.push(`${DESKTOP_FOLDER}/${name}: not found, so it was not checked`);
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(configs[name]);
    } catch {
      problems.push(`${DESKTOP_FOLDER}/${name}: not valid JSON, so it was not checked`);
      continue;
    }
    if (parsed !== null && typeof parsed === "object" && parsed.build !== null && typeof parsed.build === "object" && "features" in parsed.build) {
      problems.push(`${DESKTOP_FOLDER}/${name}: build.features is set; the installer would be built with features the guard did not check`);
    }
  }
  const lines = workflow.split(/\r?\n/);
  const builds = lines.filter((line) => /\bcargo tauri build\b/.test(line) && !/^\s*#/.test(line) && !/\bthrow\b/.test(line));
  if (builds.length !== 2) problems.push(`${INSTALLER_WORKFLOW}: expected 2 \`cargo tauri build\` lines (the tested installer and the candidates), found ${builds.length}`);
  for (const line of builds) {
    if (!/^\s*cargo tauri build /.test(line)) problems.push(`${INSTALLER_WORKFLOW}: \`cargo tauri build\` is not the start of its line: ${line.trim()}`);
    if (!/ -- --locked(?:\s|$)/.test(line)) problems.push(`${INSTALLER_WORKFLOW}: no \`-- --locked\` on: ${line.trim()}`);
    if (BUILD_CHANGING_FLAG.test(line)) problems.push(`${INSTALLER_WORKFLOW}: a feature or build-changing flag on: ${line.trim()}`);
    const configArgs = [...line.matchAll(/--config(?:\s+|=)(\S+)/g)].map((match) => match[1]);
    if (configArgs.length === 0) problems.push(`${INSTALLER_WORKFLOW}: no --config on: ${line.trim()}`);
    for (const arg of configArgs) {
      if (!RECORDED_CONFIG_ARGS.includes(arg)) problems.push(`${INSTALLER_WORKFLOW}: --config ${arg} is not a recorded configuration: ${line.trim()}`);
    }
  }
  const versionFiles = lines.filter((line) => line.includes("WriteAllText($config"));
  if (versionFiles.length === 0) problems.push(`${INSTALLER_WORKFLOW}: the candidate builds' version file is not written where it was recorded`);
  for (const line of versionFiles) {
    if (!VERSION_FILE_LINE.test(line)) problems.push(`${INSTALLER_WORKFLOW}: the version file holds more than the version: ${line.trim()}`);
  }
  return { ok: problems.length === 0, problems, buildLines: builds.length };
}

// ---- running them -------------------------------------------------------------------------------------------------------

/** Runs the four checks, says each one's result, and returns the exit code: 0 when all held, 1 when any did not. */
export function runGuard({ run = cargoRun, files = () => readRepoFiles(ROOT), installer = () => readInstallerInputs(ROOT), log = console.log } = {}) {
  let failed = 0;
  const report = (name, ok, problems, found) => {
    if (ok) log(`ok: ${name}${found ? ` (${found})` : ""}`);
    else {
      failed += 1;
      log(`FAILED: ${name}`);
      for (const problem of problems) log(`  ${problem}`);
    }
  };
  const scan = scanFloorCalls(files());
  report("every call site of the floor switch is test code", scan.ok, scan.problems, `${scan.calls.length} lines in test files`);
  const refusal = checkReleaseRefusal(run);
  report("a release build with test-internals is refused, and one without it builds", refusal.ok, refusal.problems);
  const shipped = checkShippedBuilds(run);
  report(`no shipped build holds test-internals (${SHIPPED_BUILDS.length} builds)`, shipped.ok, shipped.problems);
  const inputs = checkInstallerInputs(installer());
  report("the installer build takes no feature but the recorded one", inputs.ok, inputs.problems, `${inputs.buildLines} cargo tauri build lines`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = runGuard();
