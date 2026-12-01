// The skip list stays true: no file a heavy job (Rust, end-to-end, installer) reads names a path on the CI plan's inert list.
//
// A pull request that changes only inert files skips the heavy jobs (scripts/ci-plan.mjs). That is safe only while no heavy job
// reads those files: a crate that embeds README.md, an installer that bundles a page from docs/, or an end-to-end script that
// opens site/ would let a change to that file merge without the job that reads it. The list was audited once by grep when it
// was written; this test repeats the audit on every run, in the scan job, which always runs.
//
// What counts as a heavy job's input: every text file Git tracks under crates/ and e2e/; the root build files (Cargo.toml,
// Cargo.lock, about.toml, rust-toolchain.toml); build-installer.yml; and every script the heavy jobs of ci.yml and
// build-installer.yml run, with the scripts those import, followed until none is left. In those files a quoted string, or for
// YAML and PowerShell any part of a line, that names an inert folder or file fails the test, outside comments and web links.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { INERT } from "./ci-plan.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HEAVY_JOBS = ["rust", "e2e", "installer"];
const ROOT_FILES = ["Cargo.toml", "Cargo.lock", "about.toml", "rust-toolchain.toml", ".github/workflows/build-installer.yml"];
const BINARY = /\.(bmp|ico|png|jpe?g|gif|webp|woff2?|ttf|otf|zip|exe|dll|pdb|bin)$/i;
const SKIPPED_FILES = new Set(["e2e/package-lock.json"]); // registry metadata only; nothing in it is read as a path
const LINE_LANGUAGES = /\.(ya?ml|ps1|nsi|nsh)$/i;
/**
 * Mentions that are words, not reads, each with why. Every entry must still be found, so a stale one fails too.
 */
export const NOT_READS = [
  { file: "scripts/licences.test.mjs", found: "README.md", why: "a made-up dependency's file name in a fixture, not the repository's README" },
  { file: "scripts/test-cost-guard.mjs", found: "release.yml", why: "a build's description; the guard reads build-installer.yml and the Tauri configs, never release.yml" },
];

/** The comment markers of a file's language, by its extension. */
function commentPattern(path) {
  if (/\.(ya?ml|ps1|toml|sh)$/i.test(path)) return /^\s*#/;
  if (/\.(nsi|nsh)$/i.test(path)) return /^\s*(;|#)/;
  if (/\.(md|html?)$/i.test(path)) return /^\s*<!--/;
  return /^\s*(\/\/|\/\*|\*)/;
}

/** The words that name an inert path: its folders (as `docs/`) and its files (by base name, as `README.md`). */
export function inertMarkers(inert = INERT) {
  return [...inert.prefixes, ...new Set(inert.files.map((file) => posix.basename(file)))];
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where `text` (one file) names an inert path: `[{ line, found }]`. Comments and web links are left out; backslashes count as
 * slashes (`..\docs\x`), and a quoted string that is exactly an inert folder's name (`"site"`, as in `join(root, "site")`)
 * counts too.
 */
export function inertMentions(path, text, markers = inertMarkers(), inert = INERT) {
  const word = new RegExp(`(^|[^A-Za-z0-9_.-])(${markers.map(escape).join("|")})`);
  const folders = new Set(inert.prefixes.map((prefix) => prefix.replace(/\/$/, "")));
  const quoted = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  const found = [];
  const comment = commentPattern(path);
  // The file's lines with comments emptied (kept as lines, so line numbers stay right), web links removed and backslashes
  // made slashes.
  const lines = text.split(/\r?\n/).map((raw) => (comment.test(raw) ? "" : raw.replace(/https?:\/\/\S+/g, "").replace(/\\\\?/g, "/")));
  lines.forEach((line, index) => {
    const strings = line.match(quoted) ?? [];
    const pieces = LINE_LANGUAGES.test(path) ? [line] : strings;
    for (const piece of pieces) {
      const hit = word.exec(piece);
      if (hit) found.push({ line: index + 1, found: hit[2] });
    }
  });
  // A bare folder name only as a direct argument of a path call: `join(root, "site")`, `.join("docs")`, `Path::new("docs")`,
  // also when the call is split over several lines. As an ordinary string (a search word, a vault name, a piece of a made-up
  // password) it names nothing on disk.
  const code = lines.join("\n");
  for (const call of code.matchAll(/\b(?:join|resolve|Path::new|PathBuf::from)\(([^()]*)\)/g)) {
    const line = code.slice(0, call.index).split("\n").length;
    for (const argument of call[1].split(",")) {
      const inner = argument.trim().replace(/^["'`]|["'`]$/g, "");
      if (/^["'`]/.test(argument.trim()) && folders.has(inner)) found.push({ line, found: `${inner}/` });
    }
  }
  return found;
}

/** Where a job starts in a workflow (0-based line) and its text; `{ start: -1, text: "" }` when there is none. */
function jobRange(workflow, id) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^  ${escape(id)}:\\s*(#.*)?$`).test(line));
  if (start === -1) return { start: -1, text: "" };
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^  \S/.test(line));
  return { start, text: [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n") };
}

/** The scripts `scripts/*.mjs|ps1` a workflow's text names, as repository paths. */
export function scriptsNamedIn(text) {
  return [...new Set(text.match(/scripts\/[A-Za-z0-9._-]+\.(?:mjs|ps1)/g) ?? [])];
}

/** The text of one job of a workflow, by its id at two spaces' indent; "" when there is none. */
export function jobText(workflow, id) {
  return jobRange(workflow, id).text;
}

/** `scripts`, with every `./x.mjs` each imports (statically or dynamically), followed until none is new. */
export function withImports(scripts, read) {
  const seen = new Set();
  const queue = [...scripts];
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    if (!path.endsWith(".mjs")) continue;
    for (const match of read(path).matchAll(/(?:from|import\(|import)\s*["'](\.\/[A-Za-z0-9._-]+\.mjs)["']/g)) {
      queue.push(posix.join(posix.dirname(path), match[1]));
    }
  }
  return [...seen];
}

/** The repository files a heavy job reads, given the tracked file list and a reader. */
export function heavyInputs(tracked, read) {
  const ci = read(".github/workflows/ci.yml");
  const missing = HEAVY_JOBS.filter((id) => jobText(ci, id) === "");
  if (missing.length > 0) throw new Error(`ci.yml has no job ${missing.join(", ")}: the heavy jobs this audit follows were renamed`);
  const named = [
    ...HEAVY_JOBS.flatMap((id) => scriptsNamedIn(jobText(ci, id))),
    ...scriptsNamedIn(read(".github/workflows/build-installer.yml")),
  ];
  const scripts = withImports(named, read);
  const inFolders = tracked.filter((path) => /^(crates|e2e)\//.test(path));
  return [...new Set([...inFolders, ...ROOT_FILES, ...scripts])]
    .filter((path) => !BINARY.test(path) && !SKIPPED_FILES.has(path))
    .sort();
}

/**
 * Every inert mention in the heavy inputs that is not a listed non-read (`mentions`), and every listed non-read that was not
 * found (`stale`).
 */
export function auditHeavyInputs(tracked, read, notReads = NOT_READS) {
  const files = heavyInputs(tracked, read);
  if (!files.some((file) => file.startsWith("crates/"))) throw new Error("no heavy-job inputs found: the audit would pass on nothing");
  const all = files.flatMap((file) => inertMentions(file, read(file)).map((m) => ({ file, ...m })));
  // The heavy jobs' own steps too (an inline `run:` that copies a page), not only the scripts they name. ci.yml as a whole
  // is not a heavy input: the always-on jobs (site, scan) read skip-listed files on purpose.
  const ci = read(".github/workflows/ci.yml");
  for (const id of HEAVY_JOBS) {
    const { start, text } = jobRange(ci, id);
    for (const m of inertMentions(".github/workflows/ci.yml", text)) {
      all.push({ file: `.github/workflows/ci.yml (job ${id})`, line: start + m.line, found: m.found });
    }
  }
  const listed = (m) => notReads.some((n) => n.file === m.file && n.found === m.found);
  const stale = notReads.filter((n) => !all.some((m) => m.file === n.file && m.found === n.found));
  return { files, mentions: all.filter((m) => !listed(m)), stale };
}

function gitTracked(root) {
  // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- every argument is a fixed string in this file
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr ?? ""}`);
  return result.stdout.split("\0").filter((path) => path !== "");
}

const readRepo = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : "");

test("no_heavy_job_reads_an_inert_file", () => {
  const { files, mentions, stale } = auditHeavyInputs(gitTracked(ROOT), readRepo);
  assert.ok(files.some((f) => f.startsWith("crates/")), "the crates are among the heavy inputs");
  assert.ok(files.includes("scripts/e2e.mjs") && files.includes("scripts/installer-smoke.ps1"), "the heavy jobs' scripts are found");
  assert.deepEqual(mentions, [], "a heavy job's input names a path on the inert list: drop that path from INERT in scripts/ci-plan.mjs (or, if it is only words, list it in NOT_READS with why)");
  assert.deepEqual(stale, [], "a NOT_READS entry is no longer found: remove it");
});

// ---- the audit can fail ------------------------------------------------------------------------------------------------

const CI = [
  "jobs:",
  "  plan:",
  "    steps:",
  "      - run: node scripts/ci-plan.mjs",
  "  rust:",
  "    steps:",
  "      - run: node scripts/test-cost-guard.mjs",
  "  site:",
  "    steps:",
  "      - run: node --test scripts/site.test.mjs",
  "  e2e:",
  "    steps:",
  "      - run: node scripts/e2e.mjs",
  "  installer:",
  "    uses: ./.github/workflows/build-installer.yml",
].join("\n");
const fakeRepo = (files) => (path) => files[path] ?? "";
const base = {
  ".github/workflows/ci.yml": CI,
  ".github/workflows/build-installer.yml": "steps:\n  - run: ./scripts/installer-smoke.ps1\n",
  "scripts/e2e.mjs": 'import { x } from "./helper.mjs";\n',
  "scripts/helper.mjs": "export const x = 1;\n",
  "scripts/test-cost-guard.mjs": "",
  "scripts/installer-smoke.ps1": "",
  "crates/petalock-core/src/lib.rs": "pub fn f() {}\n",
};
const tracked = Object.keys(base);

test("the audit finds the heavy jobs' scripts and what they import, and not the always-on jobs' scripts", () => {
  const files = heavyInputs(tracked, fakeRepo(base));
  for (const want of ["scripts/e2e.mjs", "scripts/helper.mjs", "scripts/test-cost-guard.mjs", "scripts/installer-smoke.ps1", "crates/petalock-core/src/lib.rs"]) {
    assert.ok(files.includes(want), `${want} is a heavy input`);
  }
  assert.ok(!files.includes("scripts/ci-plan.mjs"), "the plan job's script is not a heavy input");
  assert.ok(!files.includes("scripts/site.test.mjs"), "the site job's test is not a heavy input");
  assert.deepEqual(auditHeavyInputs(tracked, fakeRepo(base)).mentions, []);
});

test("an embedded README, a bundled docs page, a site path in a script or a workflow line fails the audit", () => {
  const planted = [
    ["crates/petalock-core/src/lib.rs", '#![doc = include_str!("../../../README.md")]\n', "README.md"],
    ["crates/petalock-desktop/tauri.conf.json", '{ "resources": ["../../docs/GUIDE.md"] }\n', "docs/"],
    ["scripts/helper.mjs", 'const page = join(root, "site", "index.html");\n', "site/"],
    ["crates/petalock-desktop/src/guide.rs", 'let p = Path::new("..").join("docs");\n', "docs/"],
    ["crates/petalock-desktop/windows/hooks.nsh", "  File ..\\..\\docs\\GUIDE.md\n", "docs/"],
    ["crates/petalock-desktop/windows/installer.nsi", '  File "..\\..\\README.md"\n', "README.md"],
    ["scripts/e2e.mjs", 'import "./helper.mjs"; const s = "site-deploy/x";\n', "site-deploy/"],
    [".github/workflows/build-installer.yml", "steps:\n  - run: cp RELEASING.md out/\n", "RELEASING.md"],
    ["scripts/installer-smoke.ps1", "Copy-Item SECURITY.md $out\n", "SECURITY.md"],
    ["e2e/specs/thin-path.e2e.mjs", "const notes = 'CHANGELOG.md';\n", "CHANGELOG.md"],
  ];
  for (const [file, text, found] of planted) {
    const files = { ...base, [file]: text };
    const { mentions } = auditHeavyInputs([...new Set([...tracked, file])], fakeRepo(files));
    assert.ok(mentions.some((m) => m.file === file && m.found === found), `${file}: ${found} is caught`);
  }
});

test("comments and web links are not reads", () => {
  const text = [
    "// see README.md for how to build",
    "# the release (release.yml) uses this workflow",
    '; installer note: docs/design/x.md',
    'const url = "https://example.com/docs/README.md";',
  ].join("\n");
  assert.deepEqual(inertMentions("crates/x/src/a.rs", text), []);
  assert.deepEqual(inertMentions(".github/workflows/build-installer.yml", "# docs/ only\n  url: https://x.test/site/a\n"), []);
});

test("a word that only contains an inert name is not a mention", () => {
  assert.deepEqual(inertMentions("crates/x/src/a.rs", 'let a = "mydocs/x"; let b = "prerelease.yml";\n'), []);
  // A folder's bare name outside a path call is a word: a search term, a vault name, a piece of a made-up password.
  assert.deepEqual(inertMentions("e2e/specs/a.e2e.mjs", 'const pw = ["MU", "e2e", "site", stamp].join("-"); find(items, "site");\n'), []);
  assert.deepEqual(inertMentions("crates/x/src/a.rs", 'raw.make(&parent.join("Documents"), "docs");\n'), []);
});

test("an audit with no inputs fails instead of passing on nothing", () => {
  assert.throws(() => auditHeavyInputs([], fakeRepo(base)), /no heavy-job inputs found/);
});

test("a renamed heavy job stops the audit instead of dropping its scripts", () => {
  const renamed = { ...base, ".github/workflows/ci.yml": CI.replace("  rust:", "  rust-tests:") };
  assert.throws(() => auditHeavyInputs(tracked, fakeRepo(renamed)), /no job rust/);
});

test("a heavy job's own step that reads a skip-listed file fails the audit; an always-on job's does not", () => {
  const inline = { ...base, ".github/workflows/ci.yml": CI.replace("      - run: node scripts/e2e.mjs", "      - run: node scripts/e2e.mjs\n      - run: cp docs/GUIDE.md target/") };
  const { mentions } = auditHeavyInputs(tracked, fakeRepo(inline));
  assert.ok(mentions.some((m) => m.file === ".github/workflows/ci.yml (job e2e)" && m.found === "docs/" && m.line === 14), JSON.stringify(mentions));
  const siteOnly = { ...base, ".github/workflows/ci.yml": CI.replace("node --test scripts/site.test.mjs", "node --test scripts/site.test.mjs docs/x") };
  assert.deepEqual(auditHeavyInputs(tracked, fakeRepo(siteOnly)).mentions, [], "the site job is not a heavy job");
});

test("a path call split over several lines is caught, at the line where it starts", () => {
  const text = ["const a = 1;", "const page = join(", "  root,", '  "site",', '  "index.html",', ");"].join("\n");
  assert.deepEqual(inertMentions("scripts/x.mjs", text), [{ line: 2, found: "site/" }]);
  const commented = ["// join(", '//   "site",', "// );"].join("\n");
  assert.deepEqual(inertMentions("scripts/x.mjs", commented), [], "a commented-out call is not a read");
});

test("a bare import is followed", () => {
  const files = { ...base, "scripts/e2e.mjs": 'import "./helper.mjs";\n' };
  assert.ok(heavyInputs(tracked, fakeRepo(files)).includes("scripts/helper.mjs"));
});

test("a listed non-read is excused only where it is listed, and a stale entry is reported", () => {
  const files = { ...base, "scripts/helper.mjs": 'const n = "README.md";\n' };
  const notReads = [{ file: "scripts/helper.mjs", found: "README.md", why: "fixture" }];
  assert.deepEqual(auditHeavyInputs(tracked, fakeRepo(files), notReads).mentions, []);
  const elsewhere = { ...files, "scripts/e2e.mjs": 'import { x } from "./helper.mjs"; const r = "README.md";\n' };
  assert.equal(auditHeavyInputs(tracked, fakeRepo(elsewhere), notReads).mentions.length, 1, "the same word in another file still fails");
  assert.deepEqual(auditHeavyInputs(tracked, fakeRepo(base), notReads).stale, notReads, "an entry no longer found is stale");
});
