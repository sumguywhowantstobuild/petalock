// CI speed plan, Task 3: the CI plan (scripts/ci-plan.mjs), which decides whether a pull request to main needs the heavy jobs
// (the Rust job, the end-to-end job, the installer). It says "light" only when every changed file is on a short list of files no
// heavy job reads; anything it does not understand is heavy.
//
// The rule table runs on real git repositories: each case builds a temporary repository with a real merge commit (the shape of a
// pull request's checkout: HEAD is a merge of the base branch's tip and the pull request) and runs the real command in it, so
// the git commands it uses (`git rev-list --parents`, `git diff --no-renames -z`) are the ones the test exercises. The folder is
// removed afterwards, on success and on failure.
//
// Every comparison here counts what it found and fails on zero, and the table is shown to fire on a wrong answer and on no change
// at all (an empty file list), not only on the answers it expects.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { INERT, classify, decide, report } from "./ci-plan.mjs";

const SCRIPT = fileURLToPath(new URL("./ci-plan.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

// ---- the pure rule ----------------------------------------------------------------------------------------------------------

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const PR = { event: "pull_request", base: "main", parents: [SHA_A, SHA_B], paths: ["docs/GUIDE.md"], error: null };

test("the_inert_list_is_exact_names_and_three_folders", () => {
  assert.ok(INERT.files.length >= 10, `only ${INERT.files.length} exact names`);
  assert.deepEqual(INERT.prefixes, ["docs/", "site/", "site-deploy/"]);
  assert.equal(new Set(INERT.files).size, INERT.files.length, "a name is listed twice");
  for (const name of ["README.md", "SECURITY.md", "ARCHITECTURE.md", "CHANGELOG.md", "CONTRIBUTING.md", "RELEASING.md"]) assert.ok(INERT.files.includes(name), `${name} is inert`);
  for (const name of [".github/workflows/site.yml", ".github/workflows/release.yml"]) assert.ok(INERT.files.includes(name), `${name} is inert`);
  // the site's scripts, by exact name (plan review M5): no pattern such as scripts/site-*.mjs
  const siteScripts = INERT.files.filter((name) => name.startsWith("scripts/"));
  assert.deepEqual(siteScripts.sort(), ["scripts/site-browser.mjs", "scripts/site-build.mjs", "scripts/site-picture.mjs", "scripts/site-verify.mjs", "scripts/site.test.mjs"]);
  for (const name of INERT.files) {
    assert.ok(!/[*?[\]{}]/.test(name), `${name} is a pattern, not a name`);
    assert.ok(existsSync(join(ROOT, name)), `${name} is on the inert list but is not a file of the repository`);
  }
  for (const prefix of INERT.prefixes) assert.ok(/^[a-z-]+\/$/.test(prefix), `${prefix} is not a plain folder`);
});

test("the_rule_is_light_only_for_a_pull_request_to_main_with_every_path_inert", () => {
  assert.equal(decide(PR), "false");
  assert.equal(decide({ ...PR, paths: ["docs/GUIDE.md", "README.md", "site/index.html", ".github/workflows/site.yml"] }), "false");
  // one path that is not inert makes the whole change heavy, wherever it stands in the list
  for (const bad of ["crates/petalock-core/src/lib.rs", "THIRD-PARTY-NOTICES.md", ".github/workflows/ci.yml", "Cargo.lock"]) {
    for (const paths of [[bad, "docs/a.md"], ["docs/a.md", bad], ["docs/a.md", bad, "README.md"]]) assert.equal(decide({ ...PR, paths }), "true", paths.join(" "));
  }
});

test("a_push_or_dispatch_is_always_heavy", () => {
  assert.equal(decide(PR), "false", "the same input is light on a pull request");
  let tried = 0;
  for (const event of ["push", "workflow_dispatch", "schedule", "pull_request_target", "merge_group", "", undefined, null, "Pull_Request", "pull_request ", 7]) {
    assert.equal(decide({ ...PR, event }), "true", `${String(event)} was light`);
    tried += 1;
  }
  assert.equal(tried, 11);
});

test("another_base_is_always_heavy", () => {
  assert.equal(decide({ ...PR, base: "main" }), "false");
  let tried = 0;
  for (const base of ["release", "develop", "Main", "main ", " main", "refs/heads/main", "main/x", "", undefined, null, 7, ["main"]]) {
    assert.equal(decide({ ...PR, base }), "true", `${String(base)} was light`);
    tried += 1;
  }
  assert.equal(tried, 12);
});

test("anything_that_is_not_a_clean_two_parent_merge_and_a_clean_list_is_heavy", () => {
  assert.equal(decide({ ...PR, error: "git failed" }), "true");
  assert.equal(decide({ ...PR, error: new Error("x") }), "true");
  for (const parents of [[], [SHA_A], [SHA_A, SHA_B, SHA_A], undefined, null, "ab", [SHA_A, ""], [SHA_A, "not-a-sha"], [SHA_A, 7]]) {
    assert.equal(decide({ ...PR, parents }), "true", JSON.stringify(parents));
  }
  for (const paths of [[], undefined, null, "docs/a.md", [""], [null], [7], ["docs/a.md", ""], { 0: "docs/a.md", length: 1 }]) {
    assert.equal(decide({ ...PR, paths }), "true", JSON.stringify(paths));
  }
  assert.equal(decide({}), "true");
  assert.equal(decide(), "true");
});

test("only_the_shapes_legitimate_paths_have_are_inert", () => {
  // the names the plan allows, by shape
  const light = ["docs/GUIDE.md", "docs/design/2026-11-05-user-interface-design.md", "docs/images/backup.png", "site/index.html", "site/_headers", "site-deploy/package.json", "docs/ünï.md", "docs/a b.md", "README.md", "scripts/site-build.mjs", ".github/workflows/site.yml"];
  for (const path of light) assert.equal(decide({ ...PR, paths: [path] }), "false", path);
  // everything else is heavy: a look-alike, a way round the folder, an odd character, a case change, a never-inert file
  const heavy = [
    "docs", "docs/", "site", "site/", "site-deploy", "doc/a.md", "docs2/a.md", "docsx/a.md", "site-evil/a.md", "sites/a.md", "site-deploys/a",
    "docs/../crates/a.rs", "docs/..", "docs/./a.md", "docs//a.md", "./docs/a.md", "/docs/a.md", "docs\\a.md", "docs/a\\b.md", "docs/a/",
    "site/../ui/src/App.tsx", "Docs/a.md", "DOCS/a.md", "readme.md", "README.MD", "README.md ", " README.md", "README.md/", "README.md.exe",
    "docs/a\nb.md", "docs/a\0b.md", "docs/a\tb.md", "docs/\u0001.md", "docs/\u007f.md",
    "scripts/site-build.mjs.bak", "scripts/site-foo.mjs", "scripts/site-.mjs", "scripts/site.test.mjs.old", "scripts/check.mjs", "scripts/ci-plan.mjs", "scripts/ci-plan.test.mjs", "scripts/ci-gate.mjs", "scripts/licences.mjs", "scripts/installer-smoke.ps1",
    ".github/workflows/ci.yml", ".github/workflows/build-installer.yml", ".github/workflows/site.yml.bak", ".github/workflows/release.yml.bak", ".github/workflows/other.yml", ".github/dependabot.yml",
    "THIRD-PARTY-NOTICES.md", "LICENSE", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "about.toml", "osv-scanner.toml", "ui/package.json", "ui/src/App.tsx", "e2e/package.json", "crates/petalock-core/src/lib.rs", "package.json", ".gitignore",
  ];
  for (const path of heavy) assert.equal(decide({ ...PR, paths: [path] }), "true", JSON.stringify(path));
  assert.ok(light.length >= 10 && heavy.length >= 50);
});

test("classify_names_the_rule_each_path_matched", () => {
  assert.deepEqual(classify("docs/GUIDE.md"), { inert: true, rule: "docs/**" });
  assert.deepEqual(classify("site-deploy/package.json"), { inert: true, rule: "site-deploy/**" });
  assert.deepEqual(classify("README.md"), { inert: true, rule: "README.md" });
  assert.equal(classify("crates/a.rs").inert, false);
  assert.match(classify("crates/a.rs").rule, /not on the inert list/);
  assert.equal(classify("docs/../a").inert, false);
  assert.match(classify("docs/../a").rule, /odd path|not on the inert list/);
  assert.equal(classify(null).inert, false);
});

test("a_light_answer_only_ever_comes_from_the_allowed_shapes_on_many_generated_paths", () => {
  // A small seeded generator: paths made of inert prefixes, odd pieces and long runs. The rule is an allow-list of exact names and
  // plain folders, so no light answer may come from any other shape. (No wall-clock assertion: the rule has no pattern to hang on.)
  let seed = 20261201;
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pieces = ["docs", "site", "site-deploy", "..", ".", "", "a", "crates", "README.md", "\\", "x".repeat(2000), "é", "\n", "%2e%2e", "ui"];
  let lights = 0;
  const total = 5000;
  for (let i = 0; i < total; i += 1) {
    const count = 1 + Math.floor(next() * 6);
    const path = Array.from({ length: count }, () => pieces[Math.floor(next() * pieces.length)]).join(next() < 0.9 ? "/" : "");
    const verdict = decide({ ...PR, paths: [path] });
    if (verdict === "false") {
      lights += 1;
      // a light answer only ever for a path that has an allowed folder as its first segment, or is an exact name, and has no odd segment
      const segments = path.split("/");
      assert.ok(["docs", "site", "site-deploy"].includes(segments[0]) || INERT.files.includes(path), `light for ${JSON.stringify(path)}`);
      assert.ok(segments.every((s) => s !== "" && s !== "." && s !== ".." && !s.includes("\\") && !/[\u0000-\u001f\u007f]/.test(s)), `light for ${JSON.stringify(path)}`);
    }
  }
  assert.ok(lights > 20, `only ${lights} light answers of ${total}: the generator does not reach the allowed shapes`);
  // a very long path of plain pieces is answered, and is light only because every piece is plain
  const huge = `docs/${"a/".repeat(100000)}b.md`;
  assert.equal(decide({ ...PR, paths: [huge] }), "false");
  assert.equal(decide({ ...PR, paths: [`${huge}/../x`] }), "true");
});

// ---- real git repositories ---------------------------------------------------------------------------------------------------

/** A clean environment for git: no user or system config, no global ignore, a fixed author, whatever machine this runs on. */
function gitEnv(root, extra = {}) {
  const empty = join(root, "empty-config");
  if (!existsSync(empty)) writeFileSync(empty, "");
  return {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_GLOBAL: empty,
    GIT_CONFIG_SYSTEM: empty,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: dirname(root),
    GIT_AUTHOR_NAME: "MU-builder",
    GIT_AUTHOR_EMAIL: "builder@example.invalid",
    GIT_COMMITTER_NAME: "MU-builder",
    GIT_COMMITTER_EMAIL: "builder@example.invalid",
    GIT_AUTHOR_DATE: "2026-12-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-12-01T00:00:00Z",
    ...extra,
  };
}

/** A temporary repository: `ops` build its files; every file is force-added so no ignore rule can hide it. */
function makeSandbox() {
  const root = mkdtempSync(join(tmpdir(), "ci-plan-test-"));
  const dir = join(root, "repo");
  mkdirSync(dir);
  const env = gitEnv(root);
  const git = (...args) => {
    const done = spawnSync("git", args, { cwd: dir, env, encoding: "utf8", windowsHide: true });
    assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stdout}${done.stderr}`);
    return done.stdout.trim();
  };
  const ops = {
    write(path, text = `MU-${path}\n`) {
      const full = join(dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      git("add", "-f", "--", path);
    },
    remove(path) {
      git("rm", "-q", "-f", "--", path);
    },
    move(from, to) {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      git("mv", "--", from, to);
    },
    commit(message) {
      git("commit", "-q", "--allow-empty", "-m", message);
    },
  };
  git("init", "-q", "-b", "main");
  git("config", "core.excludesFile", join(root, "empty-ignore")); // an empty file: a machine's own ignores change nothing
  writeFileSync(join(root, "empty-ignore"), "");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  return { root, dir, env, git, ops };
}

const BASE_FILES = ["docs/GUIDE.md", "README.md", "crates/petalock-core/src/lib.rs", "Cargo.lock", "THIRD-PARTY-NOTICES.md", ".github/workflows/ci.yml", ".github/workflows/site.yml", "ui/package.json"];

/**
 * Builds the shape of a pull request's checkout: `main` has a base commit and one more commit of its own (that commit must never
 * show in the list), a pull-request branch makes `change`, and HEAD is their merge commit. `shape: "plain"` leaves HEAD an ordinary
 * commit with the change on it instead.
 */
function buildPullRequest(box, change, shape = "merge") {
  const { ops, git } = box;
  for (const file of BASE_FILES) ops.write(file);
  ops.commit("base");
  if (shape === "plain") {
    change(ops);
    ops.commit("change");
    return;
  }
  git("checkout", "-q", "-b", "pr");
  change(ops);
  ops.commit("the pull request");
  git("checkout", "-q", "main");
  ops.write("crates/other-crate/main-side.rs"); // a change that landed on main meanwhile: not part of the pull request
  ops.commit("main moves on");
  git("merge", "-q", "--no-ff", "-m", "merge of the pull request", "pr");
}

/** Runs the real command in the repository; returns what it printed, its status and the lines it wrote to GITHUB_OUTPUT. */
function runPlan(box, env = {}) {
  const output = join(box.root, "github-output");
  writeFileSync(output, "");
  const merged = { ...box.env, EVENT: "pull_request", BASE: "main", GITHUB_OUTPUT: output, ...env };
  if ("PATH" in env) for (const key of Object.keys(merged)) if (key !== "PATH" && key.toUpperCase() === "PATH") delete merged[key]; // Windows spells it Path
  const done = spawnSync(process.execPath, [SCRIPT], { cwd: box.dir, env: merged, encoding: "utf8", windowsHide: true });
  const lines = readFileSync(output, "utf8").split("\n").filter(Boolean);
  const heavy = lines.filter((line) => line.startsWith("heavy="));
  return { status: done.status, stdout: done.stdout, stderr: done.stderr, lines, heavy: heavy.length === 1 ? heavy[0].slice("heavy=".length) : `no single heavy line: ${JSON.stringify(lines)}` };
}

/** A repository for the duration of `fn`, removed after it, on success and on failure. */
async function withRepo(fn) {
  const box = makeSandbox();
  try {
    return await fn(box);
  } finally {
    rmSync(box.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.ok(!existsSync(box.root), `the temporary folder ${box.root} was not removed`);
  }
}

/** One row of the table: the change, the answer the plan must give, and (for a light one) the paths it must have listed. */
async function row(change, expected, { shape = "merge", env = {}, listed } = {}) {
  await withRepo((box) => {
    buildPullRequest(box, change, shape);
    const got = runPlan(box, env);
    assert.equal(got.status, 0, `${got.stdout}${got.stderr}`);
    assert.equal(got.heavy, expected, `${got.stdout}${got.stderr}`);
    assert.ok(got.lines.includes(`event=${env.EVENT ?? "pull_request"}`), `the event is echoed: ${JSON.stringify(got.lines)}`);
    if (listed) {
      for (const path of listed) assert.ok(got.stdout.includes(JSON.stringify(path)), `${path} is not in the log:\n${got.stdout}`);
      assert.ok(!got.stdout.includes("main-side.rs"), `main's own commit shows in the pull request's list:\n${got.stdout}`);
    }
  });
}

test("docs_only_is_light", async () => {
  await row((o) => o.write("docs/GUIDE.md", "changed\n"), "false", { listed: ["docs/GUIDE.md"] });
  // several inert files together, new ones included
  await row((o) => {
    o.write("docs/new/page.md");
    o.write("README.md", "changed\n");
    o.write("site/index.html");
  }, "false", { listed: ["docs/new/page.md", "README.md", "site/index.html"] });
});

test("docs_and_rust_is_heavy", async () => {
  await row((o) => {
    o.write("docs/GUIDE.md", "changed\n");
    o.write("crates/petalock-core/src/lib.rs", "changed\n");
  }, "true", { listed: ["docs/GUIDE.md", "crates/petalock-core/src/lib.rs"] });
});

test("cargo_lock_only_is_heavy", async () => {
  await row((o) => o.write("Cargo.lock", "changed\n"), "true", { listed: ["Cargo.lock"] });
});

test("a_rename_from_crates_to_docs_is_heavy", async () => {
  const change = (o) => o.move("crates/petalock-core/src/lib.rs", "docs/lib.md");
  await row(change, "true", { listed: ["crates/petalock-core/src/lib.rs", "docs/lib.md"] });
  // The proof that `--no-renames` is what makes it heavy: git's own default shows only the new name, which is inert.
  await withRepo((box) => {
    buildPullRequest(box, change);
    const withRenames = spawnSync("git", ["diff", "--name-only", "-z", "HEAD^1", "HEAD"], { cwd: box.dir, env: box.env, encoding: "utf8" });
    assert.equal(withRenames.status, 0);
    assert.deepEqual(withRenames.stdout.split("\0").filter(Boolean), ["docs/lib.md"], "git's default no longer folds the rename: this test proves nothing");
    assert.equal(decide({ ...PR, paths: ["docs/lib.md"] }), "false", "the new name alone is inert");
  });
});

test("third_party_notices_is_heavy", async () => {
  await row((o) => o.write("THIRD-PARTY-NOTICES.md", "changed\n"), "true", { listed: ["THIRD-PARTY-NOTICES.md"] });
});

test("ci_yml_only_is_heavy", async () => {
  await row((o) => o.write(".github/workflows/ci.yml", "changed\n"), "true", { listed: [".github/workflows/ci.yml"] });
});

test("site_yml_only_is_light", async () => {
  await row((o) => o.write(".github/workflows/site.yml", "changed\n"), "false", { listed: [".github/workflows/site.yml"] });
});

test("an_unknown_path_is_heavy", async () => {
  await row((o) => o.write("something/new.txt"), "true", { listed: ["something/new.txt"] });
  await row((o) => {
    o.write("docs/GUIDE.md", "changed\n");
    o.write("a-new-top-level-file.txt");
  }, "true");
  // a docs look-alike and a file named like an inert one in another folder
  await row((o) => o.write("docs-extra/a.md"), "true");
  await row((o) => o.write("crates/README.md"), "true");
});

test("an_empty_list_is_heavy", async () => {
  // a pull request whose merge changes nothing against the base (an empty commit): no paths is not "every path is inert"
  await row(() => {}, "true", { listed: [] });
  await withRepo((box) => {
    buildPullRequest(box, () => {});
    const none = spawnSync("git", ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"], { cwd: box.dir, env: box.env, encoding: "utf8" });
    assert.equal(none.stdout, "", "the fixture's diff is not empty-handed: the row above proves nothing");
  });
});

test("a_non_merge_head_is_heavy", async () => {
  // the change is docs only, which would be light as a merge; HEAD being an ordinary commit makes it heavy
  await row((o) => o.write("docs/GUIDE.md", "changed\n"), "true", { shape: "plain" });
  // a root commit: no parent at all
  await withRepo((box) => {
    box.ops.write("docs/GUIDE.md");
    box.ops.commit("root");
    const got = runPlan(box);
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.heavy, "true");
  });
});

test("a_git_error_is_heavy", async () => {
  // no repository where the command runs
  await withRepo((box) => {
    buildPullRequest(box, (o) => o.write("docs/GUIDE.md", "changed\n"));
    const lone = join(box.root, "not-a-repository");
    mkdirSync(lone);
    const got = runPlan({ ...box, dir: lone });
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.heavy, "true", got.stdout);
    assert.match(got.stdout + got.stderr, /git/i);
  });
  // a repository git cannot open
  await withRepo((box) => {
    buildPullRequest(box, (o) => o.write("docs/GUIDE.md", "changed\n"));
    const got = runPlan(box, { GIT_DIR: join(box.root, "does-not-exist") });
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.heavy, "true", got.stdout);
  });
  // git cannot be started at all
  await withRepo((box) => {
    buildPullRequest(box, (o) => o.write("docs/GUIDE.md", "changed\n"));
    const got = runPlan(box, { PATH: join(box.root, "no-such-folder") });
    assert.equal(got.status, 0, got.stderr);
    assert.equal(got.heavy, "true", got.stdout);
  });
  // and the control: the same repository, unbroken, is light
  await row((o) => o.write("docs/GUIDE.md", "changed\n"), "false");
});

test("a_push_or_dispatch_is_always_heavy_in_a_real_repository", async () => {
  // docs only, as a real merge: light on a pull request to main, heavy for everything else the command could be told
  const change = (o) => o.write("docs/GUIDE.md", "changed\n");
  await row(change, "false");
  for (const event of ["push", "workflow_dispatch", "schedule", "pull_request_target", ""]) await row(change, "true", { env: { EVENT: event } });
  await withRepo((box) => {
    buildPullRequest(box, change);
    const missing = runPlan(box, { EVENT: undefined });
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(missing.heavy, "true", "no event at all");
  });
});

test("another_base_is_always_heavy_in_a_real_repository", async () => {
  const change = (o) => o.write("docs/GUIDE.md", "changed\n");
  for (const base of ["release", "Main", "main2", "", "refs/heads/main"]) await row(change, "true", { env: { BASE: base } });
  await withRepo((box) => {
    buildPullRequest(box, change);
    const missing = runPlan(box, { BASE: undefined });
    assert.equal(missing.heavy, "true", "no base at all");
  });
});

test("the_log_shows_every_path_and_the_rule_it_matched", async () => {
  await withRepo((box) => {
    buildPullRequest(box, (o) => {
      o.write("docs/GUIDE.md", "changed\n");
      o.write("crates/petalock-core/src/lib.rs", "changed\n");
      o.write("README.md", "changed\n");
    });
    const got = runPlan(box);
    assert.equal(got.heavy, "true");
    const line = (path) => got.stdout.split("\n").find((l) => l.includes(JSON.stringify(path))) ?? "";
    assert.match(line("docs/GUIDE.md"), /inert/);
    assert.match(line("docs/GUIDE.md"), /docs\/\*\*/);
    assert.match(line("README.md"), /inert/);
    assert.match(line("crates/petalock-core/src/lib.rs"), /not inert|heavy/i);
    assert.match(line("crates/petalock-core/src/lib.rs"), /not on the inert list/);
    assert.match(got.stdout, /heavy=true/);
    assert.match(got.stdout, /3 changed paths/);
    assert.deepEqual(got.lines.sort(), ["event=pull_request", "heavy=true"]);
  });
});

test("a_path_cannot_forge_a_log_command_in_the_report", () => {
  // Pure, no file system: it runs on the Windows runner, where a file name with a line break cannot be created. A path that
  // holds a line break and a workflow command is printed escaped, on one line, never at the start of a line of its own.
  const name = "docs/a\n::warning::forged\nheavy=false.md";
  for (const heavy of ["true", "false"]) {
    const text = report({ event: "pull_request", base: "main", parents: [SHA_A, SHA_B], paths: [name, "::notice::as-first-piece", "docs/ok.md"], error: null }, heavy);
    const lines = text.split("\n");
    assert.ok(lines.length >= 4, `the report has ${lines.length} lines`);
    assert.ok(!lines.some((l) => l.startsWith("::")), `a line of the report starts a workflow command:\n${text}`);
    assert.ok(!lines.some((l) => l.startsWith("heavy=")), `a line of the report looks like an output line:\n${text}`);
    assert.ok(text.includes(JSON.stringify(name)), "the path is printed escaped");
    assert.ok(text.includes(JSON.stringify("::notice::as-first-piece")), "a path that starts with :: is printed quoted");
    assert.ok(!text.includes("\n::warning::"), "the raw line break reached the report");
    assert.equal(lines.filter((l) => l.includes("forged")).length, 1, "the odd name is on one line");
  }
  // the odd name is not inert, so it is heavy
  assert.equal(decide({ ...PR, paths: [name] }), "true");
});

test("a_path_cannot_forge_a_log_command_or_an_output_line", async () => {
  await withRepo((box) => {
    // a file name holding a line break and a workflow command, in a folder that is inert
    const name = "docs/a\n::warning::forged\nheavy=false.md";
    buildPullRequest(box, (o) => {
      try {
        o.write(name);
      } catch {
        o.write("docs/a-plain.md"); // a file system that cannot hold such a name
      }
    });
    const got = runPlan(box);
    assert.equal(got.status, 0, got.stderr);
    assert.ok(!got.stdout.split("\n").some((l) => l.startsWith("::")), `a line of the log starts a workflow command:\n${got.stdout}`);
    assert.deepEqual(got.lines.filter((l) => l.startsWith("heavy=")).length, 1);
    if (got.stdout.includes("forged")) assert.equal(got.heavy, "true", "an odd name is heavy");
  });
});

test("a_failed_write_of_the_answer_fails_the_job", async () => {
  await withRepo((box) => {
    buildPullRequest(box, (o) => o.write("docs/GUIDE.md", "changed\n"));
    const done = spawnSync(process.execPath, [SCRIPT], { cwd: box.dir, env: { ...box.env, EVENT: "pull_request", BASE: "main", GITHUB_OUTPUT: box.root }, encoding: "utf8" });
    assert.notEqual(done.status, 0, "the answer could not be written, and the job still passed");
  });
});

test("the_table_fires_on_a_wrong_answer_and_on_no_change_at_all", async () => {
  // the same rows, asked for the opposite answer, must fail: a table that passed these would compare nothing
  await assert.rejects(row((o) => o.write("docs/GUIDE.md", "changed\n"), "true"), { name: "AssertionError" });
  await assert.rejects(row((o) => o.write("crates/petalock-core/src/lib.rs", "changed\n"), "false"), { name: "AssertionError" });
  // and a row that lists a path the log does not hold fails
  await assert.rejects(row((o) => o.write("docs/GUIDE.md", "changed\n"), "false", { listed: ["docs/not-there.md"] }), { name: "AssertionError" });
  // the temporary folder is removed even when a row fails
  let kept = null;
  await assert.rejects(
    withRepo((box) => {
      kept = box.root;
      assert.ok(existsSync(kept));
      throw new assert.AssertionError({ message: "a row failed" });
    }),
    { name: "AssertionError" },
  );
  assert.ok(kept && !existsSync(kept), "a failed row left its folder behind");
});

test("the_real_repository_has_files_on_both_sides_of_the_rule", () => {
  // Every tracked file under the folders the heavy jobs build from is heavy, every file under docs/, site/ and site-deploy/ is
  // light, and neither group is empty: a rule that found nothing to be heavy or light would be checking nothing.
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(listed.status, 0, listed.stderr);
  const files = listed.stdout.split("\0").filter(Boolean);
  assert.ok(files.length > 100, `only ${files.length} tracked files`);
  const under = (folder) => files.filter((f) => f.startsWith(folder));
  for (const folder of ["crates/", "ui/", "e2e/"]) {
    const some = under(folder);
    assert.ok(some.length >= 5, `${folder}: ${some.length} files`);
    for (const file of some) assert.equal(classify(file).inert, false, `${file} is inert`);
  }
  for (const folder of ["docs/", "site/", "site-deploy/"]) {
    const some = under(folder);
    assert.ok(some.length >= 2, `${folder}: ${some.length} files`);
    for (const file of some) assert.equal(classify(file).inert, true, `${file} is not inert`);
  }
  for (const never of ["THIRD-PARTY-NOTICES.md", "LICENSE", ".github/workflows/ci.yml", ".github/workflows/build-installer.yml", "scripts/ci-plan.mjs", "scripts/ci-plan.test.mjs", "scripts/ci-gate.mjs", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "about.toml"]) {
    assert.ok(files.includes(never), `${never} is not a tracked file`);
    assert.equal(classify(never).inert, false, `${never} is inert`);
  }
});
