// CI speed plan, Task A: the guard that keeps the floor cost of test vaults out of every shipped build
// (scripts/test-cost-guard.mjs) and the end-to-end smoke check's reader (e2e/lib/vaultheader.mjs).
//
// These tests run in the scan job, which has no Rust: they read files and use a fake `cargo`, and never start the real one.
// The live cargo commands run in the `rust` job and in `node scripts/check.mjs`. Every comparison counts what it found and
// fails on zero, and each is shown to fire on a wrong result (a planted call, a build that should have been refused).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checks as checkSteps } from "./check.mjs";
import {
  GUARD_MESSAGE,
  SHIPPED_BUILDS,
  TAURI_CLI_VERSION,
  cargoBuildLine,
  checkInstallerInputs,
  checkReleaseRefusal,
  checkShippedBuilds,
  coreFeaturesIn,
  gitRustFiles,
  readInstallerInputs,
  readRepoFiles,
  runGuard,
  scanFloorCalls,
  startsWithLiveAttribute,
  treeArgs,
} from "./test-cost-guard.mjs";
import { FLOOR, isAboveFloor, passwordSlotSettings, vaultHeaders } from "../e2e/lib/vaultheader.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

// ---- the call-site scan ---------------------------------------------------------------------------------------------

const SEAM = "crates/petalock-core/src/vault/mod.rs";
const CORE_LIB = "crates/petalock-core/src/lib.rs";
const CORE_TESTS = "crates/petalock-core/tests/common/mod.rs";
const DESKTOP_TESTING = "crates/petalock-desktop/src/testing.rs";
const DESKTOP_LIB = "crates/petalock-desktop/src/lib.rs";
const APP_CODE = "crates/petalock-desktop/src/commands/vaults.rs";

const CALL = "    petalock_core::internals::kdf_cost::use_floor_for_test_vaults();\r\n";
/** `testing.rs` as it is: comments, then the file-level attribute as the first live line, then the call. */
const TESTING_RS = `//! Tests only.\r\n\r\n// The file itself is test-only.\r\n#![cfg(test)]\r\n\r\n${CALL}`;

/** A made-up tree of the shapes the real one has today: the seam, its re-export, two test call sites, app code. */
const tree = (extra = []) => [
  { path: SEAM, text: "    /// Turned on by `use_floor_for_test_vaults()` in test code.\r\n    pub fn use_floor_for_test_vaults() {\r\n        FLOOR.store(true);\r\n    }\r\n" },
  { path: CORE_LIB, text: "    pub use crate::vault::kdf_cost::*;\r\n" },
  { path: CORE_TESTS, text: "pub fn create() {\r\n    petalock_core::internals::kdf_cost::use_floor_for_test_vaults();\r\n}\r\n" },
  { path: DESKTOP_TESTING, text: TESTING_RS },
  { path: DESKTOP_LIB, text: "pub mod session;\r\n#[cfg(test)]\r\nmod testing;\r\npub mod tray;\r\n" },
  { path: APP_CODE, text: "fn create_vault_confirm() {}\r\n" },
  ...extra,
];
/** The tree with one file's text replaced (the file must exist: a missing one would test nothing). */
const withText = (path, text) => {
  const files = tree();
  const at = files.findIndex((f) => f.path === path);
  assert.ok(at >= 0, `${path} is in the made-up tree`);
  files[at] = { path, text };
  return files;
};

test("the_floor_is_only_switched_on_by_test_code", () => {
  const files = readRepoFiles(ROOT);
  assert.ok(files.length >= 50, `the scan read only ${files.length} Rust files`);
  const found = scanFloorCalls(files);
  assert.deepEqual(found.problems, []);
  assert.equal(found.ok, true);
  // Two real call sites exist today: the desktop's test lock and the core's integration-test helper. Zero would mean
  // the scan looked at nothing.
  assert.ok(found.calls.length >= 2, `found ${found.calls.length} calls`);
  assert.ok(found.calls.some((c) => c.path === DESKTOP_TESTING), "the desktop's test lock calls the switch");
  assert.ok(found.calls.some((c) => /^crates\/[^/]+\/tests\//.test(c.path)), "an integration-test helper calls the switch");
  assert.equal(found.definitions.length, 1, "the seam defines the switch once");
  assert.equal(found.definitions[0].path, SEAM);
});

test("the made-up tree passes, so each failure below is the planted change and nothing else", () => {
  const found = scanFloorCalls(tree());
  assert.deepEqual(found.problems, []);
  assert.equal(found.calls.length, 2);
  assert.equal(found.definitions.length, 1);
});

test("a call planted in app code fails the scan, naming the file and line", () => {
  const planted = tree([{ path: "crates/petalock-desktop/src/commands/extra.rs", text: "fn a() {}\r\nfn b() {\r\n    petalock_core::internals::kdf_cost::use_floor_for_test_vaults();\r\n}\r\n" }]);
  const found = scanFloorCalls(planted);
  assert.equal(found.ok, false);
  assert.equal(found.problems.length, 1);
  assert.match(found.problems[0], /crates\/petalock-desktop\/src\/commands\/extra\.rs:3/);
  for (const [path, text] of [
    [APP_CODE, "fn f() { use_floor_for_test_vaults(); }\r\n"],
    // inside the seam's own file but not as its definition
    [SEAM, "    pub fn use_floor_for_test_vaults() {\r\n    }\r\n    fn new_slot_params() { use_floor_for_test_vaults(); }\r\n"],
    // an alias, a string and a re-export by name hide a call from a search for `name(`
    [APP_CODE, "use petalock_core::internals::kdf_cost::use_floor_for_test_vaults as quick;\r\n"],
    [APP_CODE, 'const NAME: &str = "use_floor_for_test_vaults";\r\n'],
    [CORE_LIB, "pub use crate::vault::kdf_cost::{use_floor_for_test_vaults};\r\n"],
    // after a block comment opened and closed on the same line
    [APP_CODE, "/* done */ use_floor_for_test_vaults();\r\n"],
  ]) {
    const result = scanFloorCalls(withText(path, text));
    assert.equal(result.ok, false, `${path}: ${text}`);
    assert.ok(result.problems.length >= 1, text);
  }
});

test("a call in a folder called tests inside src is not a test file", () => {
  const files = tree([{ path: "crates/petalock-core/src/tests/x.rs", text: "use_floor_for_test_vaults();\r\n" }]);
  assert.equal(scanFloorCalls(files).ok, false);
});

test("the desktop's test lock counts only while the file itself is test-only, by a live attribute", () => {
  // no attribute at all
  const bare = scanFloorCalls(withText(DESKTOP_TESTING, `//! Tests only.\r\n\r\n${CALL}`));
  assert.equal(bare.ok, false);
  assert.match(bare.problems.join("\n"), /#!\[cfg\(test\)\]/);
  // the attribute only in a comment (line, doc and block), with the file unguarded and a live declaration in lib.rs, which is
  // what the old check read: `mod testing;` right under a commented-out guard
  for (const text of [
    `// #![cfg(test)]\r\n${CALL}`,
    `//! #![cfg(test)]\r\n${CALL}`,
    `/* #![cfg(test)] */\r\n${CALL}`,
    `/* outer /* nested */ #![cfg(test)] */\r\n${CALL}`,
    `/*\r\n#![cfg(test)]\r\n*/\r\n${CALL}`,
    // an unterminated block comment hides everything after it: not live
    `/* #![cfg(test)]\r\n${CALL}`,
  ]) {
    const files = withText(DESKTOP_TESTING, text);
    assert.equal(files.find((f) => f.path === DESKTOP_LIB).text.includes("#[cfg(test)]"), true, "lib.rs still declares it under #[cfg(test)]");
    assert.equal(scanFloorCalls(files).ok, false, text);
  }
  // a commented guarded declaration in lib.rs and a live unguarded one, with testing.rs unguarded: the old regex's blind spot
  const sneaky = withText(DESKTOP_TESTING, `//! Tests only.\r\n${CALL}`);
  sneaky.find((f) => f.path === DESKTOP_LIB).text = "/*\r\n#[cfg(test)]\r\nmod testing;\r\n*/\r\nmod testing;\r\n";
  assert.equal(scanFloorCalls(sneaky).ok, false);
  // the attribute not first (code before it), or not exactly that attribute
  assert.equal(scanFloorCalls(withText(DESKTOP_TESTING, `use std::fs;\r\n#![cfg(test)]\r\n${CALL}`)).ok, false);
  assert.equal(scanFloorCalls(withText(DESKTOP_TESTING, `#![cfg(not(test))]\r\n${CALL}`)).ok, false);
  assert.equal(scanFloorCalls(withText(DESKTOP_TESTING, `#[cfg(test)]\r\n${CALL}`)).ok, false);
  // the live one, after comments of every kind, passes (and a file with no text at all is not a pass: it holds no call)
  assert.equal(scanFloorCalls(withText(DESKTOP_TESTING, `/* a /* b */ c */\r\n// d\r\n//! e\r\n#![cfg(test)]\r\n${CALL}`)).ok, true);
  assert.equal(scanFloorCalls(withText(DESKTOP_TESTING, "")).ok, false);
  // the file that is not there is no proof either
  assert.equal(scanFloorCalls(tree().filter((f) => f.path !== DESKTOP_TESTING)).ok, false);
});

test("a live attribute is told from one in a comment", () => {
  assert.equal(startsWithLiveAttribute("#![cfg(test)]\nfn a() {}", "#![cfg(test)]"), true);
  assert.equal(startsWithLiveAttribute("\n\n  // x\n/* y */\n#![cfg(test)]", "#![cfg(test)]"), true);
  assert.equal(startsWithLiveAttribute("// #![cfg(test)]\nfn a() {}", "#![cfg(test)]"), false);
  assert.equal(startsWithLiveAttribute("// only a comment", "#![cfg(test)]"), false);
  assert.equal(startsWithLiveAttribute("", "#![cfg(test)]"), false);
});

test("comment lines may mention the switch, and nothing else outside the allowed shapes may", () => {
  const files = withText(APP_CODE, "/// Tests call `use_floor_for_test_vaults()` for the floor.\r\n// use_floor_for_test_vaults();\r\nfn f() {}\r\n");
  assert.equal(scanFloorCalls(files).ok, true);
});

test("a scan that finds no call, no definition or no file fails instead of passing on nothing", () => {
  const noCallSites = tree().filter((f) => f.path !== CORE_TESTS && f.path !== DESKTOP_TESTING);
  const none = scanFloorCalls(noCallSites);
  assert.equal(none.ok, false);
  assert.match(none.problems.join("\n"), /no call|found 0/);
  // one kind of call site only is not enough either
  const onlyDesktop = tree().filter((f) => f.path !== CORE_TESTS);
  assert.equal(scanFloorCalls(onlyDesktop).ok, false);
  const onlyCore = tree().filter((f) => f.path !== DESKTOP_TESTING);
  assert.equal(scanFloorCalls(onlyCore).ok, false);
  const noDefinition = withText(SEAM, "fn nothing() {}\r\n");
  assert.equal(scanFloorCalls(noDefinition).ok, false);
  const twoDefinitions = withText(SEAM, "pub fn use_floor_for_test_vaults() {\r\n}\r\npub fn use_floor_for_test_vaults() {\r\n}\r\n");
  assert.equal(scanFloorCalls(twoDefinitions).ok, false);
  const empty = scanFloorCalls([]);
  assert.equal(empty.ok, false);
  assert.ok(empty.problems.length >= 1);
});

// ---- the release refusal and the shipped builds' feature sets (fake cargo) ------------------------------------------------

/** A fake `run` that answers each cargo command by its words, and keeps what it was asked. */
const fake = (answer) => {
  const asked = [];
  const run = (args) => {
    asked.push(args.join(" "));
    return answer(args);
  };
  run.asked = asked;
  return run;
};
const refusal = { status: 101, stdout: "", stderr: `error: ${GUARD_MESSAGE}\n` };
const fine = { status: 0, stdout: "", stderr: "" };

test("test_internals_cannot_build_in_release", () => {
  // The right answers: the feature in release is refused with the guard's message, the same build without it passes.
  const right = fake((args) => (args.includes("--features") ? refusal : fine));
  const verdict = checkReleaseRefusal(right);
  assert.deepEqual(verdict.problems, []);
  assert.equal(verdict.ok, true);
  assert.deepEqual(right.asked, [
    "check -p petalock-core --release --locked --features test-internals",
    "check -p petalock-core --release --locked",
  ]);

  // Wrong results, each one must fire: the feature builds in release (the guard is gone) ...
  const gone = checkReleaseRefusal(fake(() => fine));
  assert.equal(gone.ok, false);
  assert.match(gone.problems.join("\n"), /built in release|was not refused/);
  // ... it fails for another reason, which proves nothing about the guard ...
  const other = checkReleaseRefusal(fake((args) => (args.includes("--features") ? { status: 101, stdout: "", stderr: "error: something else\n" } : fine)));
  assert.equal(other.ok, false);
  assert.match(other.problems.join("\n"), /guard's message/);
  // ... the build without the feature is refused too (the guard hits every release build) ...
  const everything = checkReleaseRefusal(fake((args) => (args.includes("--features") ? refusal : { status: 101, stdout: "", stderr: `error: ${GUARD_MESSAGE}` })));
  assert.equal(everything.ok, false);
  // ... or cargo did not run at all (no output, no status), which must not read as "refused".
  const missing = checkReleaseRefusal(fake(() => ({ status: null, stdout: "", stderr: "" })));
  assert.equal(missing.ok, false);
});

test("the guard's message is the one the engine's compile_error says", () => {
  const lib = read("crates/petalock-core/src/lib.rs");
  assert.ok(lib.includes(GUARD_MESSAGE), "crates/petalock-core/src/lib.rs does not carry the guard's message");
  assert.match(lib, /#\[cfg\(all\(feature = "test-internals", not\(debug_assertions\)\)\)\]\s*compile_error!\(/);
});

/** What `cargo tree -f "{lib}|{f}" --prefix none` printed for a build, as cargo prints it (a repeat ends in `(*)`). */
const treeText = (coreLine) => `petalock_desktop|custom-protocol\ntauri|common-controls-v6,compression,custom-protocol,dynamic-acl,wry\n${coreLine}\nzeroize|alloc,default,derive,serde,std\nzeroize|alloc,default,derive,serde,std (*)\n`;

test("shipped_builds_have_no_test_internals", () => {
  assert.ok(SHIPPED_BUILDS.length >= 2, "at least CI's build and the installer's");
  const right = fake(() => ({ status: 0, stdout: treeText("petalock_core|"), stderr: "" }));
  const verdict = checkShippedBuilds(right);
  assert.deepEqual(verdict.problems, []);
  assert.equal(verdict.ok, true);
  assert.equal(right.asked.length, SHIPPED_BUILDS.length);
  for (const build of SHIPPED_BUILDS) assert.ok(right.asked.includes(treeArgs(build).join(" ")), build.name);

  // The wrong result: a shipped build's tree lists test-internals on the engine (alone, or among other features, on a
  // repeat line, with another feature before it).
  for (const line of ["petalock_core|test-internals", "petalock_core|test-internals (*)", "petalock_core|other,test-internals"]) {
    const bad = checkShippedBuilds(fake(() => ({ status: 0, stdout: treeText(line), stderr: "" })));
    assert.equal(bad.ok, false, line);
    assert.match(bad.problems.join("\n"), /test-internals/);
  }
  // Only one of the builds lists it: still a failure, naming that build.
  const second = checkShippedBuilds(fake((args) => ({ status: 0, stdout: treeText(args.includes("tauri/custom-protocol") ? "petalock_core|test-internals" : "petalock_core|"), stderr: "" })));
  assert.equal(second.ok, false);
  assert.match(second.problems.join("\n"), /installer/);
  // No change at all in what is counted: a tree with no engine line (an empty answer, or a changed output format) passes
  // nothing, and a cargo that failed does not either.
  assert.equal(checkShippedBuilds(fake(() => ({ status: 0, stdout: "", stderr: "" }))).ok, false);
  assert.equal(checkShippedBuilds(fake(() => ({ status: 0, stdout: treeText("petalock_core_other|"), stderr: "" }))).ok, false);
  assert.equal(checkShippedBuilds(fake(() => ({ status: 101, stdout: treeText("petalock_core|"), stderr: "error" }))).ok, false);
  assert.equal(checkShippedBuilds(fake(() => ({ status: null, stdout: "", stderr: "" }))).ok, false);
});

test("the engine's features are read from every line of a tree, and counted", () => {
  const found = coreFeaturesIn(treeText("petalock_core|a,b") + "petalock_core|b,c (*)\n");
  assert.equal(found.lines, 2);
  assert.deepEqual([...found.features].sort(), ["a", "b", "c"]);
  assert.equal(coreFeaturesIn("").lines, 0);
  assert.equal(coreFeaturesIn("petalock_core|\n").lines, 1);
  assert.equal(coreFeaturesIn("petalock_core|\r\n").lines, 1);
});

test("the tree is asked for the shipped target, what a build compiles and nothing from the dev-dependencies", () => {
  for (const build of SHIPPED_BUILDS) {
    const args = treeArgs(build);
    assert.equal(args[0], "tree", build.name);
    assert.ok(args.includes("--locked") && args.includes("-p") && args.includes(build.package), build.name);
    assert.equal(args[args.indexOf("-e") + 1], "normal,build", `${build.name}: dev-dependencies are not compiled into a build`);
    assert.equal(args[args.indexOf("--target") + 1], "x86_64-pc-windows-msvc", build.name);
    assert.ok(build.features.length >= 1, build.name);
    assert.equal(args[args.indexOf("--features") + 1], build.features.join(","), build.name);
  }
});

test("the shipped build commands the guard checks are the ones the workflows run", () => {
  const ci = read(".github/workflows/ci.yml");
  const tauriBuild = ci.match(/- name: Tauri build\n(?:[ \t]+(?!- |run: ).*\n)*?[ \t]+run: (.+)/);
  assert.ok(tauriBuild, "ci.yml has no 'Tauri build' step with a run line");
  const [byCargo, byTauri] = SHIPPED_BUILDS;
  assert.equal(cargoBuildLine(byCargo), tauriBuild[1].trim());
  // scripts/check.mjs builds the same one (`release-build`)
  const release = checkSteps({ scan: false, areas: null }).flat(2).find((step) => step.name === "release-build");
  assert.ok(release, "scripts/check.mjs has no release-build step");
  assert.equal(["cargo", ...release.args].join(" "), cargoBuildLine(byCargo));

  // The installer's build is `cargo tauri build ... -- --locked` in the app's folder, with no feature flag of its own: the
  // features it compiles with are the ones tauri-cli adds (`--bins` and `tauri/custom-protocol`, tauri-cli 2.12.5's
  // build_options), so the guard is tied to that version, and to the line having no `--features`.
  const installer = read(".github/workflows/build-installer.yml");
  // the installer's command lines and every Tauri configuration they read, against what was recorded (the fixtures below
  // show each way an input can depart from it)
  const inputs = checkInstallerInputs(readInstallerInputs(ROOT));
  assert.deepEqual(inputs.problems, []);
  assert.equal(inputs.buildLines, 2, "two installer builds: the tested one and the candidates");
  assert.ok(installer.includes(`cargo install tauri-cli --locked --version ${TAURI_CLI_VERSION}`), `build-installer.yml installs a tauri-cli other than ${TAURI_CLI_VERSION}: re-read its build_options and update the guard`);
  assert.deepEqual(byTauri.features, ["tauri/custom-protocol"]);
  assert.equal(byTauri.package, "petalock-desktop");
  // release.yml builds through the same reusable workflow, not by a command of its own
  const releaseWorkflow = read(".github/workflows/release.yml");
  assert.ok(!/\bcargo (tauri )?build\b/.test(releaseWorkflow), "release.yml builds by a command of its own: add it to SHIPPED_BUILDS");
  assert.ok(releaseWorkflow.includes("./.github/workflows/build-installer.yml"));
});

test("the rust job runs the guard, and the local check runs it too", () => {
  const ci = read(".github/workflows/ci.yml");
  const step = ci.match(/- name: Test builds cannot reach release\n((?:[ \t]+.*\n)+?)(?=\s*(?:#.*\n\s*)*- name:|\s*\n\s*\w+:)/);
  assert.ok(step, "ci.yml has no 'Test builds cannot reach release' step");
  assert.match(step[1], /run: node scripts\/test-cost-guard\.mjs\s*$/m);
  assert.ok(!/\bif:/.test(step[1]), "the step has a condition: it must run on both legs");
  assert.ok(ci.indexOf("- name: Test builds cannot reach release") > ci.indexOf("\n  rust:") && ci.indexOf("- name: Test builds cannot reach release") < ci.indexOf("\n  ui:"), "the step is in the rust job");
  const local = checkSteps({ scan: false, areas: null }).flat(2).find((s) => s.name === "test-cost-guard");
  assert.ok(local, "scripts/check.mjs has no test-cost-guard step");
  assert.deepEqual(local.args, ["scripts/test-cost-guard.mjs"]);
});

test("running the guard reports each check, and fails when any of them failed", () => {
  const out = [];
  const log = (line) => out.push(line);
  const files = () => tree();
  const installer = () => installerInputs();
  const good = fake((args) => (args[0] === "tree" ? { status: 0, stdout: treeText("petalock_core|"), stderr: "" } : args.includes("--features") ? refusal : fine));
  assert.equal(runGuard({ run: good, files, installer, log }), 0);
  assert.ok(out.some((l) => /^ok: .*call site/.test(l)) && out.some((l) => /^ok: .*release/.test(l)) && out.some((l) => /^ok: .*shipped/.test(l)) && out.some((l) => /^ok: .*installer/.test(l)), out.join("\n"));
  assert.equal(out.length, 4, out.join("\n"));
  out.length = 0;
  const broken = fake((args) => (args[0] === "tree" ? { status: 0, stdout: treeText("petalock_core|test-internals"), stderr: "" } : args.includes("--features") ? refusal : fine));
  assert.equal(runGuard({ run: broken, files, installer, log }), 1);
  assert.ok(out.some((l) => /FAILED/.test(l)));
  out.length = 0;
  assert.equal(runGuard({ run: good, files: () => [], installer, log }), 1, "a scan of no files");
  out.length = 0;
  const odd = () => installerInputs({ workflow: (text) => text.replace("--ci", "--ci -f test-internals") });
  assert.equal(runGuard({ run: good, files, installer: odd, log }), 1, "an installer feature flag");
  assert.ok(out.some((l) => /^FAILED: .*installer/.test(l)), out.join("\n"));
});

// ---- the installer's inputs (fixtures) --------------------------------------------------------------------------------

const WORKFLOW = [
  "      - name: Build the installer",
  "        run: |",
  "          cargo tauri build --config tauri.notices.conf.json --ci --bundles nsis -- --locked *> $log",
  "          if ($code -ne 0) { throw \"cargo tauri build failed with exit code $code\" }",
  "      # a comment that says cargo tauri build -f nothing",
  "          [System.IO.File]::WriteAllText($config, '{\"version\":\"' + $version + '\"}')",
  "            cargo tauri build --config tauri.notices.conf.json --config $config --ci --bundles nsis -- --locked *> $log",
].join("\r\n");

/** A made-up installer workflow and the two recorded configurations; `change` may replace the workflow's text or a config's. */
function installerInputs({ workflow = (text) => text, configs = {} } = {}) {
  const base = {
    "tauri.conf.json": JSON.stringify({ productName: "MU-app", build: { frontendDist: "../../ui/dist" } }),
    "tauri.notices.conf.json": JSON.stringify({ bundle: { resources: {} } }),
  };
  const merged = { ...base, ...configs };
  for (const [name, text] of Object.entries(merged)) if (text === null) delete merged[name];
  return { workflow: workflow(WORKFLOW), configs: merged };
}

test("the installer's inputs: the made-up recorded build passes, so each failure below is the one change", () => {
  const found = checkInstallerInputs(installerInputs());
  assert.deepEqual(found.problems, []);
  assert.equal(found.buildLines, 2);
});

test("a feature given to the installer build by its configuration fails, in any config it reads", () => {
  for (const [name, config] of [
    ["tauri.conf.json", { build: { features: ["test-internals"] } }],
    ["tauri.notices.conf.json", { build: { features: [] } }],
    // a config that is not one of the recorded two, in the app's folder: Tauri merges platform ones by itself
    ["tauri.windows.conf.json", { build: { features: ["x"] } }],
    ["tauri.windows.conf.json", {}],
    ["Tauri.toml", {}],
    ["tauri.conf.json5", {}],
  ]) {
    const found = checkInstallerInputs(installerInputs({ configs: { [name]: JSON.stringify(config) } }));
    assert.equal(found.ok, false, `${name} ${JSON.stringify(config)}`);
    assert.match(found.problems.join("\n"), /build\.features|not recorded/, name);
  }
  // not JSON, or a recorded config that is missing, is not "no features"
  assert.equal(checkInstallerInputs(installerInputs({ configs: { "tauri.conf.json": "{ not json" } })).ok, false);
  assert.equal(checkInstallerInputs(installerInputs({ configs: { "tauri.notices.conf.json": null } })).ok, false);
  assert.equal(checkInstallerInputs(installerInputs({ configs: { "tauri.conf.json": null } })).ok, false);
});

test("a feature or build flag on the installer's command line fails, long or short, spaced or joined", () => {
  for (const flag of ["-f test-internals", "-F test-internals", "--features test-internals", "--features=test-internals", "--no-default-features", "--profile dev", "--target x86_64-pc-windows-msvc", "--release", "--bins"]) {
    const found = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace("--ci --bundles nsis -- --locked *> $log\r\n          if", `--ci --bundles nsis ${flag} -- --locked *> $log\r\n          if`) }));
    assert.equal(found.ok, false, flag);
    assert.match(found.problems.join("\n"), /build-changing flag/, flag);
  }
  // on the second build line only
  const second = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace(/\$config --ci/, "$config --ci -f test-internals") }));
  assert.equal(second.ok, false);
});

test("an unrecorded --config, or a version file that holds more than the version, fails", () => {
  const other = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace("--config tauri.notices.conf.json --ci", "--config extra.conf.json --ci") }));
  assert.equal(other.ok, false);
  assert.match(other.problems.join("\n"), /extra\.conf\.json/);
  const none = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace("--config tauri.notices.conf.json --ci", "--ci") }));
  assert.equal(none.ok, false);
  const features = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace(`'{"version":"' + $version + '"}'`, `'{"version":"' + $version + '","build":{"features":["x"]}}'`) }));
  assert.equal(features.ok, false);
  assert.match(features.problems.join("\n"), /more than the version/);
  const unwritten = checkInstallerInputs(installerInputs({ workflow: (text) => text.replace("WriteAllText($config", "WriteAllText($other") }));
  assert.equal(unwritten.ok, false);
});

test("an installer workflow with no build line, or a changed number of them, fails instead of passing on nothing", () => {
  assert.equal(checkInstallerInputs(installerInputs({ workflow: () => "" })).ok, false);
  assert.equal(checkInstallerInputs(installerInputs({ workflow: (text) => text.split("\r\n").slice(0, 3).join("\r\n") })).ok, false);
  assert.equal(checkInstallerInputs(installerInputs({ workflow: (text) => `${text}\r\n          cargo tauri build --config tauri.notices.conf.json --ci -- --locked` })).ok, false);
  assert.equal(checkInstallerInputs(installerInputs({ workflow: (text) => text.replace("-- --locked *> $log\r\n          if", "*> $log\r\n          if") })).ok, false);
});

// ---- which files the scan reads -----------------------------------------------------------------------------------------

test("the scan reads the files Git lists, whatever their folder is called, and not what Git ignores", () => {
  const dir = mkdtempSync(join(tmpdir(), "cost-guard-git-"));
  try {
    const git = (...args) => {
      const run = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
    };
    git("init", "-q");
    for (const [path, text] of [
      ["crates/a/dist/tracked.rs", "// tracked, in a folder called dist\n"],
      ["crates/a/target/also.rs", "// tracked, in a folder called target\n"],
      ["crates/a/untracked.rs", "// not added yet, not ignored\n"],
      ["crates/a/ignored.rs", "// ignored\n"],
      ["crates/a/notes.txt", "not rust\n"],
      [".gitignore", "ignored.rs\n"],
    ]) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git("add", "crates/a/dist/tracked.rs", "crates/a/target/also.rs", ".gitignore");
    // a file Git still lists but that is gone from the disk is left out, not an error
    writeFileSync(join(dir, "crates/a/gone.rs"), "// gone\n");
    git("add", "crates/a/gone.rs");
    rmSync(join(dir, "crates/a/gone.rs"));
    const listed = gitRustFiles(dir).sort();
    assert.deepEqual(listed, ["crates/a/dist/tracked.rs", "crates/a/gone.rs", "crates/a/target/also.rs", "crates/a/untracked.rs"]);
    const read = readRepoFiles(dir).map((f) => f.path).sort();
    assert.deepEqual(read, ["crates/a/dist/tracked.rs", "crates/a/target/also.rs", "crates/a/untracked.rs"]);
    assert.match(readRepoFiles(dir).find((f) => f.path === "crates/a/untracked.rs").text, /not added yet/);
    // a folder that is not a repository is an error, never an empty list
    const notRepo = mkdtempSync(join(tmpdir(), "cost-guard-nogit-"));
    try {
      assert.throws(() => gitRustFiles(notRepo), /git ls-files failed/);
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the scan can be handed a file list, so it needs no Git where it does not read the repository", () => {
  const files = readRepoFiles("NOT-A-FOLDER", { list: () => [] });
  assert.deepEqual(files, []);
  assert.equal(scanFloorCalls(files).ok, false, "an empty list is a failure, not a pass");
});

test("the guard's own text names no personal tool folder, and skips no folder by name", () => {
  const script = read("scripts/test-cost-guard.mjs");
  // The folder's name is built from parts, so this public file never holds it whole (and the check below is shown to see it).
  const toolFolder = [".cl", "aude"].join("");
  const names = (source) => source.includes(toolFolder);
  assert.ok(names(`path/${toolFolder}/worktrees`), "the check sees a planted folder name");
  assert.ok(!names(script), "scripts/test-cost-guard.mjs names a tool's folder");
  assert.ok(!/SKIPPED|node_modules|"dist"/.test(script), "scripts/test-cost-guard.mjs skips folders by name");
});

// ---- the end-to-end smoke check's reader ------------------------------------------------------------------------------

/** A made-up vault.json holding a password slot with `kdf`, and a recovery slot without one. */
const header = (kdf) => JSON.stringify({
  container_version: 1,
  name: "MU-vault",
  slots: [
    { type: "password", slot_version: 1, salt: "MU-salt", ...(kdf ? { kdf } : {}), nonce: "MU-nonce", ciphertext: "MU-cipher" },
    { type: "recovery", slot_version: 1, salt: "MU-salt", nonce: "MU-nonce", ciphertext: "MU-cipher" },
  ],
});

test("the_release_app_calibrates_new_vaults reads the settings and tells the floor from above it", () => {
  assert.deepEqual(FLOOR, { memory_kib: 65_536, iterations: 3, parallelism: 4 });
  const settings = passwordSlotSettings(header({ memory_kib: 131_072, iterations: 3, parallelism: 4 }));
  assert.deepEqual(settings, { memory_kib: 131_072, iterations: 3, parallelism: 4 });
  // above the floor by memory, or by passes: either is calibration having grown
  assert.equal(isAboveFloor(settings), true);
  assert.equal(isAboveFloor({ memory_kib: 65_536, iterations: 4, parallelism: 4 }), true);
  // the floor itself, and anything under it, is not
  assert.equal(isAboveFloor({ ...FLOOR }), false);
  assert.equal(isAboveFloor({ memory_kib: 65_536, iterations: 3, parallelism: 5 }), false);
  assert.equal(isAboveFloor(passwordSlotSettings(header(FLOOR))), false);
  // a header that does not hold what is looked for is an error, never "not above the floor" read as a pass
  for (const bad of ["", "not json", "{}", JSON.stringify({ slots: [] }), header(undefined), JSON.stringify({ slots: [{ type: "recovery" }] })]) {
    assert.throws(() => passwordSlotSettings(bad), /password slot|vault\.json/, bad);
  }
  const two = JSON.parse(header(FLOOR));
  two.slots.push(two.slots[0]);
  assert.throws(() => passwordSlotSettings(JSON.stringify(two)), /password slot/);
  assert.throws(() => isAboveFloor({ memory_kib: "131072", iterations: 3, parallelism: 4 }), /settings/);
});

test("the smoke check finds the one vault in the run's folder and refuses none or two", () => {
  const dirs = (names) => names.map((name) => ({ name, isDirectory: () => true }));
  const present = (...have) => (path) => have.some((h) => path.includes(h)) && path.endsWith("vault.json");
  const folder = "RUN";
  assert.deepEqual(vaultHeaders(folder, { readdir: () => dirs(["MU-e2e-1"]), exists: present("MU-e2e-1") }), [join("RUN", "MU-e2e-1", "vault.json")]);
  // a folder with no vault.json inside is passed over, and the one that has it is found
  assert.deepEqual(vaultHeaders(folder, { readdir: () => dirs(["a", "b"]), exists: present("b") }), [join("RUN", "b", "vault.json")]);
  assert.throws(() => vaultHeaders(folder, { readdir: () => [], exists: () => true }), /no vault\.json/);
  assert.throws(() => vaultHeaders(folder, { readdir: () => dirs(["a", "b"]), exists: () => false }), /no vault\.json/);
  assert.throws(() => vaultHeaders(folder, { readdir: () => dirs(["a", "b"]), exists: () => true }), /more than one|2 vault/);
});

test("the thin path spec makes the smoke check, saying it is one", () => {
  const spec = read("e2e/specs/thin-path.e2e.mjs");
  assert.match(spec, /the_release_app_calibrates_new_vaults/);
  assert.match(spec, /vaultheader\.mjs/);
  assert.match(spec, /smoke check/i);
  assert.match(spec, /isAboveFloor/);
});
