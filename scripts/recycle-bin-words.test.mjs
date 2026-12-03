// Plan 5, Task 13k: "empty the Recycle Bin" wipes everything in the bin, not just the file Petalock warned about, so the
// advice names only that file, as the guide's uninstall section already does. This test pins the new document lines and
// reads the app's source, the guide, SECURITY.md, the README and the site's templates for the old advice. The dated design
// notes keep it (history). The built site is checked in site.test.mjs, in both of its states.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The new lines, word for word (line breaks in the Markdown don't count). */
const GUIDE_EXPORT = "When you are done with the file, delete it, then select it in the Recycle Bin and delete it permanently.";
const SECURITY_SAVE_ALL =
  "The summary says in so many words that the copies aren't encrypted, to delete them when you are done, then delete them from the Recycle Bin too, and it offers Show in Explorer";

/** Whitespace collapsed, so a phrase that wraps across lines is still one phrase. */
const collapse = (text) => text.replace(/\s+/g, " ");

/** The places in `text` that tell someone to empty the whole Recycle Bin, ignoring case and line breaks. */
function emptyBinAdvice(text) {
  return [...collapse(text).matchAll(/empty(?:ing)? the recycle bin/gi)].map((m) => m[0]);
}

/** Every file under `dir` (relative to the repo), skipping folders the build makes. */
function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === "node_modules" || name === "dist") continue;
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

const read = (path) => readFileSync(join(ROOT, path), "utf8");

test("the_scan_catches_the_old_advice", () => {
  // planted: across a line break, in capitals, and as "emptying"; and nothing in the new words
  assert.deepEqual(emptyBinAdvice("delete it, then empty the\nRecycle Bin."), ["empty the Recycle Bin"]);
  assert.deepEqual(emptyBinAdvice("EMPTY THE RECYCLE BIN"), ["EMPTY THE RECYCLE BIN"]);
  assert.deepEqual(emptyBinAdvice("before emptying the Recycle Bin"), ["emptying the Recycle Bin"]);
  assert.deepEqual(emptyBinAdvice(`${GUIDE_EXPORT} ${SECURITY_SAVE_ALL}`), []);
});

test("no_document_or_screen_says_to_empty_the_recycle_bin", () => {
  const files = [
    ...filesUnder("ui/src").filter((f) => /\.(?:ts|tsx|css|html)$/.test(f)),
    ...filesUnder("site").filter((f) => f.endsWith(".html")),
    "docs/GUIDE.md",
    "SECURITY.md",
    "README.md",
  ];
  // the scan read the app's source and every page template, not an empty list
  assert.ok(files.filter((f) => f.startsWith("ui/src/")).length >= 50, "the app's source was found");
  // (four page templates since the start page was removed, Plan 5 Task 13y)
  assert.ok(files.filter((f) => f.startsWith("site/")).length >= 4, "the site's page templates were found");
  const found = files.flatMap((f) => emptyBinAdvice(read(f)).map((hit) => `${f}: ${hit}`));
  assert.deepEqual(found, []);
});

test("the_guide_and_security_notes_name_only_that_file", () => {
  assert.ok(collapse(read("docs/GUIDE.md")).includes(GUIDE_EXPORT), "the guide's export section");
  assert.ok(collapse(read("SECURITY.md")).includes(SECURITY_SAVE_ALL), "SECURITY.md's line on saving a folder's files");
  // the site's guide template says what the guide says
  assert.ok(collapse(read("site/guide/index.html")).includes(GUIDE_EXPORT), "the site's guide");
});
