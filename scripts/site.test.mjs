// Plan 5, Task 6: the download page, the guide and the not-found page (site/), and the build that fills them from the one
// published release site/release.json names (scripts/site-build.mjs). Every test sits beside the line of the approved design
// (docs/design/2026-11-26-download-page-design.md) or the plan it pins. GitHub is a fake `fetch` that answers with the field
// names the live API sent for a real public release (url, id, name, state, size, digest, browser_download_url; draft,
// prerelease, published_at; a 302 to https storage for an asset), and every value in it is made up (MU-).
//
// The browser tests load the built pages in headless Edge through Edge WebDriver (scripts/site-browser.mjs) and run axe-core
// from the UI's dev dependency. They run when the driver is given (PETALOCK_EDGEDRIVER, or EDGEWEBDRIVER on GitHub Actions)
// and are skipped, said so in the output, when it is not; PETALOCK_SITE_BROWSER=1 turns a missing driver or a missing
// axe-core into a failure instead, as CI sets it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, win32 } from "node:path";
import { after, before, describe, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { findAxe, findEdgeDriver, openBrowser, parseHeaders, pressAndWatch, runAxe, serve } from "./site-browser.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const BUILD = join(ROOT, "scripts", "site-build.mjs");
const REPO = "sumguywhowantstobuild/petalock";
const GITHUB = `https://github.com/${REPO}`;
/** The one signer the guide pins for GitHub's build record: the release workflow, on main (certificate identity). */
const IDENTITY = `${GITHUB}/.github/workflows/release.yml@refs/heads/main`;
const TAG = "v0.1.0";
const VERSION = "0.1.0";
const INSTALLER = `Petalock_${VERSION}_x64-setup.exe`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const lib = () => import("./site-build.mjs");
const picture = () => import("./site-picture.mjs");

// Temporary folders are removed when the test that made them ends (each site copy carries the 9 MB video, and there are well over a
// hundred of them: kept to the end of the run they would hold gigabytes). Only what a later test uses again is kept until the run
// ends: the two shared builds and the served pages, marked with `keepTemp`; the rest go with their test, and anything still left goes at exit.
const cleanups = [];
const madeByTheTest = [];
const kept = new Set();
let inATest = false;
const tempDir = (prefix = "site-test-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(dir);
  if (inATest) madeByTheTest.push(dir);
  return dir;
};
/** Marks a folder a later test will use again: it stays until the run ends. */
const keepTemp = (dir) => {
  kept.add(dir);
  return dir;
};
const test = (name, ...rest) => {
  const body = rest.pop();
  return nodeTest(name, ...rest, async (t) => {
    inATest = true;
    try {
      return await body(t);
    } finally {
      inATest = false;
      for (const dir of madeByTheTest.splice(0)) if (!kept.has(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });
};
process.on("exit", () => cleanups.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// ---------------------------------------------------------------------------------------------------------------------
// A fake GitHub for one release

const INSTALLER_BYTES = Buffer.concat([Buffer.from("MZ MU-made-up installer bytes "), randomBytes(1_234_567)]);
// A second made-up release, of another version, size and bytes: nothing of the first may leak into its page.
const TAG2 = "v1.4.2";
const VERSION2 = "1.4.2";
const INSTALLER2 = `Petalock_${VERSION2}_x64-setup.exe`;
const INSTALLER2_BYTES = Buffer.concat([Buffer.from("MZ MU-second made-up installer "), randomBytes(2_345_678)]);
const sidecarFor = (bytes, name = INSTALLER) => `${sha256(bytes)}  ${name}\n`;

const asset = (id, name, size, extra = {}, tag = TAG) => ({
  url: `https://api.github.com/repos/${REPO}/releases/assets/${String(id)}`,
  id,
  node_id: `MU_RA_${String(id)}`,
  name,
  label: "",
  content_type: "application/octet-stream",
  state: "uploaded",
  size,
  digest: null,
  download_count: 0,
  created_at: "2026-12-08T09:20:00Z",
  updated_at: "2026-12-08T09:20:00Z",
  browser_download_url: `${GITHUB}/releases/download/${tag}/${name}`,
  ...extra,
});

/**
 * A `fetch` that answers the calls the build makes: the release's metadata at the API, and the two files at the PUBLIC
 * tag-and-filename address (a 302 to https storage, as GitHub answers). `change` edits the scenario before it is served:
 * `release` (the release object), `installer` and `sidecar` (what the public address serves), `apiInstaller` and `apiSidecar`
 * (what the API's asset-by-id address would serve: never asked for by the build, and different bytes unless a test says
 * otherwise), `apiStatus`, `storage` (the redirect's base address), `storageStatus`. `calls` lists every address asked for and
 * `seen` each one with the headers sent.
 */
function fakeGithub(change = () => {}, { tag = TAG, bytes = INSTALLER_BYTES, published = "2026-12-08T09:30:00Z" } = {}) {
  const file = `Petalock_${tag.slice(1)}_x64-setup.exe`;
  const scenario = {
    release: {
      url: `https://api.github.com/repos/${REPO}/releases/1`,
      html_url: `${GITHUB}/releases/tag/${tag}`,
      id: 1,
      tag_name: tag,
      name: "MU-release",
      draft: false,
      immutable: false,
      prerelease: true,
      created_at: "2026-12-08T09:00:00Z",
      published_at: published,
      // a size of 0 means "the real size of what is served", filled in after the scenario has changed what is served
      assets: [asset(1001, file, 0, {}, tag), asset(1002, `${file}.sha256`, 0, {}, tag)],
    },
    installer: bytes,
    sidecar: sidecarFor(bytes, file),
    apiInstaller: Buffer.from("MU decoy: the API's asset address serves other bytes than the public one"),
    apiSidecar: "MU decoy sidecar\n",
    apiStatus: 200,
    storage: "https://release-assets.githubusercontent.com/MU",
    storageStatus: 200,
  };
  change(scenario);
  if (scenario.release.assets[0]?.size === 0) scenario.release.assets[0].size = scenario.installer.length;
  if (scenario.release.assets[1]?.size === 0) scenario.release.assets[1].size = Buffer.byteLength(scenario.sidecar);
  const calls = [];
  const seen = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    seen.push({ url, headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) });
    if (url === `https://api.github.com/repos/${REPO}/releases/tags/${tag}`) {
      return scenario.apiStatus === 200 ? json(200, scenario.release) : json(scenario.apiStatus, { message: "Not Found" });
    }
    const publicCall = new RegExp(`^${GITHUB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/releases/download/${tag.replace(/\./g, "\\.")}/([A-Za-z0-9_.-]+)$`).exec(url);
    if (publicCall) {
      assert.equal(init.redirect, "manual", "a download must not follow a redirect by itself");
      return new Response(null, { status: 302, headers: { location: `${scenario.storage}/public/${publicCall[1]}` } });
    }
    if (/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\/assets\/\d+$/.test(url)) {
      return new Response(null, { status: 302, headers: { location: `${scenario.storage}/api/${url.split("/").pop()}` } });
    }
    if (url.startsWith(`${scenario.storage}/`)) {
      if (scenario.storageStatus !== 200) return new Response("no", { status: scenario.storageStatus });
      const [, kind, leaf] = /^\/(?:[^/]+)\/(public|api)\/([^/]+)$/.exec(new URL(url).pathname) ?? [];
      if (kind === "public") return new Response(leaf.endsWith(".sha256") ? scenario.sidecar : scenario.installer, { status: 200 });
      if (kind === "api") return new Response(leaf === "1002" ? scenario.apiSidecar : scenario.apiInstaller, { status: 200 });
    }
    return new Response("unexpected", { status: 599 });
  };
  return { fetch, calls, seen, scenario };
}

/**
 * A copy of site/ with the given release.json text (or none when `null`), the screenshots in `docs/images/` beside it (the
 * build reads them from `<site>/../docs/images`), and a build into a folder that does not exist yet.
 */
function siteWith(releaseText) {
  const root = tempDir();
  const siteDir = join(root, "site");
  cpSync(SITE, siteDir, { recursive: true });
  cpSync(IMAGES_DIR, join(root, "docs", "images"), { recursive: true });
  rmSync(join(siteDir, "release.json"), { force: true });
  if (releaseText !== null) writeFileSync(join(siteDir, "release.json"), releaseText);
  return { root, siteDir, outDir: join(root, "out") };
}

const choose = (tag) => `{"tag": ${JSON.stringify(tag)}}\n`;

async function build(releaseText, github = fakeGithub(), token) {
  const { buildSite } = await lib();
  const where = siteWith(releaseText);
  const result = await buildSite({ siteDir: where.siteDir, outDir: where.outDir, fetch: github.fetch, token });
  return { ...where, result, github };
}

/** The build must refuse with a SiteBuildRefused (its message matching `message`) and leave nothing; `edit(siteDir)` changes the site copy first. */
async function refused(releaseText, github, message, edit = () => {}) {
  const { buildSite, SiteBuildRefused } = await lib();
  const where = siteWith(releaseText);
  edit(where.siteDir);
  const listed = readdirSync(where.root).sort();
  await assert.rejects(
    () => buildSite({ siteDir: where.siteDir, outDir: where.outDir, fetch: github.fetch }),
    (error) => {
      assert.ok(error instanceof SiteBuildRefused, `expected a SiteBuildRefused, got ${String(error?.stack ?? error)}`);
      if (message) assert.match(error.message, message);
      return true;
    },
  );
  assert.equal(existsSync(where.outDir), false, "a refused build leaves no output");
  assert.deepEqual(readdirSync(where.root).sort(), listed, "a refused build leaves nothing beside the site and its screenshots either");
  assert.ok(listed.includes("site"));
}

// The two built states, made once.
let builtPromise;
const built = () =>
  (builtPromise ??= (async () => {
    const both = { release: await build(choose(TAG)), soon: await build('{"tag": null}\n') };
    keepTemp(both.release.root);
    keepTemp(both.soon.root);
    return both;
  })());
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
/** The five pages (Task 13j): the landing page at `/`, the download page at `/download/`, the start page, the guide, the not-found page. */
const LANDING = "index.html";
const DOWNLOAD = "download/index.html";
const START = "download/start/index.html";
const PAGES = [LANDING, DOWNLOAD, START, "guide/index.html", "404.html"];
/** The screenshots the landing page shows, read from `docs/images/` and published under `img/` (Task 13x: `vault.png` is the README's alone now). */
const IMAGE_FILES = ["item.png", "files.png", "backup.png"];
const IMAGES_DIR = join(ROOT, "docs", "images");
/**
 * The video and its cover (Task 13x), read from `site/media/` and published under `media/`. The video is pinned: the file the
 * session checked, the one the README's upload is of, and the one the notice describes. Each address the pages use carries the
 * first 12 hex digits of its file's SHA-256, worked out here from the source bytes and never taken from the build.
 */
const MEDIA_DIR = join(SITE, "media");
const FILM_NAME = "a-day-of-client-work.mp4";
const COVER_NAME = "a-day-of-client-work.jpg";
const FILM_FILE = join(MEDIA_DIR, FILM_NAME);
const COVER_FILE = join(MEDIA_DIR, COVER_NAME);
const FILM_SHA = "56f8a1287985f12c2cb9c055561ea93f4cef2085e5c474213f9f09b511ecbecb";
const FILM_SIZE = 9_245_777;
const versionOf = (bytes) => sha256(bytes).slice(0, 12);
/** The two 12-hex versions of the real source files (read once). */
let mediaVersionsOnce;
const mediaVersions = () => (mediaVersionsOnce ??= { film: versionOf(readFileSync(FILM_FILE)), cover: versionOf(readFileSync(COVER_FILE)) });
const filmAddress = (version = mediaVersions().film) => `/media/${FILM_NAME}?v=${version}`;
const coverAddress = (version = mediaVersions().cover) => `/media/${COVER_NAME}?v=${version}`;
/** What the landing page says about the video (Task 13x, "The words"), word for word; the README carries the same. */
const FILM_CAPTION = "A day of client work: a 45-second video, music and no voice. The client names, client addresses and demo keys in the video and these pictures are made up.";
const FILM_PLAYER_NAME = "Video: A day of client work";
const FILM_SUMMARY = "What happens in the video";
const FILM_LIST = [
  `9:00, sign in to the Acme portal. Quick search finds the Acme client portal login and its password is copied; Petalock shows it clears from the clipboard in 30 seconds. The portal says "Signed in."`,
  `11:30, a new API key for Acme. A dashboard shows the key once and it is copied. Ctrl+Shift+L opens Petalock's "Save what you copied" box, with the folder Acme Co picked, and Petalock says "ACME_LIVE_API_KEY saved in Acme Co. Clipboard cleared."`,
  "15:00, Acme's brand files. Globex and Initech are each one click away, and the Acme Co folder keeps its files next to its logins.",
  `18:00, done for the day. Petalock switches to its dark look, then the vault is locked: "Locked. Kept on your PC."`,
  "The end: Petalock. Every client. Every key. One place. petalock.arielmaningas.com",
];
/** The maker's GitHub profile, and the five SECURITY.md sections "How it's built" and the fine print link to (exact addresses, never a prefix). */
const PROFILE = "https://github.com/sumguywhowantstobuild";
const SECURITY_ANCHORS = ["how-petalock-encrypts", "how-the-app-is-locked-down", "how-this-is-checked", "honest-limits", "what-petalock-does-not-protect-against"];
const securityLink = (anchor) => `${GITHUB}/blob/main/SECURITY.md#${anchor}`;
/** The address a page is served at, from its file. */
const pathOf = (file) => `/${file.replace(/index\.html$/, "")}`;
const appendCss = (dir, css) => writeFileSync(join(dir, "styles.css"), `${read(dir, "styles.css")}\n${css}\n`);
/** A copy of a built folder for a planted fault that reads only the pages and the style sheet: without the 9 MB video (the 5 pages and the sheet are all a fault test edits). */
const copyBuilt = (from, to) => cpSync(from, to, { recursive: true, filter: (source) => !source.endsWith(".mp4") });

// ---------------------------------------------------------------------------------------------------------------------
// A small reader of the built pages: tags, attributes and the visible words

/** HTML's own white space: the only characters that separate a tag's parts (not JavaScript's `\s`, which also takes U+00A0, U+2028 and more). */
const isAsciiSpace = (c) => c === " " || c === "\t" || c === "\n" || c === "\f" || c === "\r";
const codePointLabel = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
/** The elements whose content a browser reads as text, never as tags (so a tag-like text inside one is no tag). */
const TEXT_ELEMENTS = ["title", "textarea", "style", "script", "xmp", "iframe", "noembed", "noframes"];
/** Elements whose content depends on a setting of the browser (scripting) or has no end: this reader does not guess. */
const UNREADABLE_ELEMENTS = ["noscript", "plaintext", "template"];

/**
 * Where the comment that starts at `at` (`<!--`) ends, as a browser ends it: at `-->` or `--!>`, or at once when `<!--` is
 * followed by `>` or by `->`. A comment that never ends is refused. (A reader that knew only `-->` took the markup after a
 * `--!>` for part of the comment, where a browser reads it.)
 */
function commentEnd(html, at) {
  const start = at + 4;
  if (html[start] === ">") return start + 1;
  if (html.startsWith("->", start)) return start + 2;
  const ends = [html.indexOf("-->", start), html.indexOf("--!>", start)].filter((i) => i !== -1);
  assert.notEqual(ends.length, 0, `a comment that never ends: ${html.slice(at, at + 40)}`);
  const first = Math.min(...ends);
  return first + (html.startsWith("-->", first) ? 3 : 4);
}
/**
 * `html` without its comments: only those a browser reads as comments in the data state, so a `<!--` inside a quoted attribute
 * value (which is part of the tag) starts nothing, and each comment ends as a browser ends it.
 */
function stripComments(html) {
  let out = "";
  let at = 0;
  for (const event of scanHtml(html)) {
    if (event.type !== "comment") continue;
    out += html.slice(at, event.start);
    at = event.end;
  }
  return out + html.slice(at);
}

/** The elements an inline svg of the pages may hold (anything else inside one is refused: a browser reads some of them as HTML). */
const SVG_ELEMENTS = ["svg", "g", "path", "circle", "rect", "line", "polyline", "polygon", "ellipse", "defs", "lineargradient", "radialgradient", "stop", "symbol", "use", "image", "foreignobject"];
/** The inline elements, whose tags add no break to the words around them (a visitor copies an address across them). */
const INLINE_ELEMENTS = new Set(["a", "strong", "em", "span", "code", "b", "i", "small", "label", "abbr", "kbd"]);

/**
 * `html` as events in order, `{ type: "text" | "comment" | "doctype" | "tag", start, end }` (a tag also `name`, `attrs`,
 * `closing`), read the way a browser reads it in the data state or refused: comments end where a browser ends them, a tag's parts
 * are separated by HTML's ASCII white space only, the content of a `title` or `textarea` is text, and anything this reader cannot
 * read without guessing throws instead: a `<` that starts none of the forms below, a separator that is another kind of space, a
 * name or an unquoted value outside plain ASCII, two attributes of one name, a character reference it does not know, a
 * `template` (inert in a browser, active to a reader that counts it), a `math` element, and in an inline svg any element that is not
 * a plain drawing one (a browser reads an svg's `title` and `desc` as HTML, not as text, where it reads an HTML `title` as text).
 */
function scanHtml(html) {
  const out = [];
  const nameAt = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/y;
  const doctype = /<!doctype html>/iy;
  const refuse = (message) => assert.fail(message);
  let at = 0;
  let svgDepth = 0;
  for (let lt = html.indexOf("<", at); lt !== -1; lt = html.indexOf("<", at)) {
    if (lt > at) out.push({ type: "text", start: at, end: lt });
    if (html.startsWith("<!--", lt)) {
      at = commentEnd(html, lt);
      out.push({ type: "comment", start: lt, end: at });
      continue;
    }
    doctype.lastIndex = lt;
    if (doctype.test(html)) {
      at = doctype.lastIndex;
      out.push({ type: "doctype", start: lt, end: at });
      continue;
    }
    nameAt.lastIndex = lt;
    const start = nameAt.exec(html);
    if (start === null) refuse(`a "<" in the page starts something this reader cannot read: ${html.slice(Math.max(0, lt - 20), lt + 40)}`);
    const [, slash, tagName] = start;
    const name = tagName.toLowerCase();
    let p = nameAt.lastIndex;
    let selfClosed = false;
    const attrs = {};
    // after the name, and after a quoted value, the next character must be white space, "/" or ">" (anything else is a separator
    // this reader will not guess at: U+00A0 and U+2028 are white space to JavaScript, and part of a name to a browser)
    const separated = () => {
      const c = html[p];
      if (c === undefined || isAsciiSpace(c) || c === "/" || c === ">") return;
      refuse(`${/\s/.test(c) ? `a non-ASCII white space separator (${codePointLabel(c)})` : "no white space between the parts"} inside <${name}>: a browser does not take it as a separator, so this reader refuses it: ${html.slice(Math.max(0, p - 30), p + 30)}`);
    };
    separated();
    for (;;) {
      while (isAsciiSpace(html[p])) p += 1;
      const c = html[p];
      if (c === undefined) refuse(`a tag that never ends: <${name}`);
      if (c === ">") {
        p += 1;
        break;
      }
      if (c === "/") {
        if (html[p + 1] !== ">") refuse(`a "/" inside <${name}> that does not end it`);
        p += 2;
        selfClosed = true;
        break;
      }
      const nameStart = p;
      while (p < html.length && !isAsciiSpace(html[p]) && html[p] !== "/" && html[p] !== ">" && html[p] !== "=") p += 1;
      const rawKey = html.slice(nameStart, p);
      if (!/^[\x21\x23-\x26\x28-\x2E\x30-\x3B\x3F-\x7E]+$/.test(rawKey)) {
        const odd = [...rawKey].find((ch) => /\s/.test(ch) && !isAsciiSpace(ch));
        refuse(odd === undefined ? `an attribute name of <${name}> this reader cannot read: ${rawKey.slice(0, 40)}` : `a non-ASCII white space separator (${codePointLabel(odd)}) inside <${name}>, which a browser keeps in the attribute name ${JSON.stringify(rawKey.slice(0, 40))}: refused`);
      }
      const key = rawKey.toLowerCase();
      let raw = "";
      let q = p;
      while (isAsciiSpace(html[q])) q += 1;
      if (html[q] === "=") {
        q += 1;
        while (isAsciiSpace(html[q])) q += 1;
        const quote = html[q];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, q + 1);
          if (close === -1) refuse(`an attribute value of <${name}> that never ends`);
          raw = html.slice(q + 1, close);
          p = close + 1;
          separated();
        } else {
          let end = q;
          while (end < html.length && !isAsciiSpace(html[end]) && html[end] !== ">") end += 1;
          raw = html.slice(q, end);
          if (!/^[^\x00-\x20"'=<>`\x7f-￿]+$/.test(raw)) {
            const odd = [...raw].find((ch) => /\s/.test(ch) && !isAsciiSpace(ch));
            refuse(odd === undefined ? `an unquoted attribute value of <${name}> this reader cannot read: ${JSON.stringify(raw.slice(0, 40))}` : `a non-ASCII white space separator (${codePointLabel(odd)}) inside an unquoted value of <${name}>, which a browser keeps in the value ${JSON.stringify(raw.slice(0, 40))}: refused`);
          }
          p = end;
        }
      }
      // a browser keeps the FIRST of two attributes of one name and decodes character references before it reads a value, so a
      // reader that kept the last, or compared the text as written, could inspect another instruction than the one visitors get:
      // a duplicate is refused, a value is decoded, and a reference this reader cannot decode (a named one it does not know, or a
      // bare "&") is refused rather than guessed
      assert.equal(Object.hasOwn(attrs, key), false, `a duplicate attribute "${key}" on <${name}>: a browser keeps the first, a reader that keeps the last would see another page`);
      assert.equal(/&(?!(?:#\d+|#x[0-9a-fA-F]+|lt|gt|quot|apos|nbsp|amp);)/.test(raw), false, `an attribute value of <${name}> with a character reference this reader cannot decode: ${raw.slice(0, 60)}`);
      attrs[key] = decode(raw);
    }
    if (UNREADABLE_ELEMENTS.includes(name)) refuse(`a <${name}>, whose content a browser reads by its settings or not at all: this reader does not guess`);
    if (name === "math") refuse("a <math>: its text points are read as HTML, which this reader does not guess at");
    if (svgDepth > 0 && !SVG_ELEMENTS.includes(name)) refuse(`a <${name}> inside an svg: a browser reads some of these as HTML (title, desc) and others end the svg, so this reader does not guess`);
    if (name === "svg") {
      if (slash === "/") {
        assert.ok(svgDepth > 0, "an </svg> with no svg open");
        svgDepth -= 1;
      } else if (!selfClosed) svgDepth += 1;
    }
    out.push({ type: "tag", name, attrs, closing: slash === "/", start: lt, end: p });
    at = p;
    if (slash === "" && svgDepth === 0 && TEXT_ELEMENTS.includes(name)) {
      const end = new RegExp(`</${name}(?=[ \\t\\n\\f\\r/>])`, "i").exec(html.slice(p));
      if (end === null) refuse(`a <${name}> that is never closed`);
      at = p + end.index;
      if (at > p) out.push({ type: "text", start: p, end: at });
    }
  }
  if (svgDepth > 0) refuse("an svg that is never closed");
  if (at < html.length) out.push({ type: "text", start: at, end: html.length });
  return out;
}

/** Every tag of `html` as `{ name, attrs, closing }`, as `scanHtml` reads them (or refuses). */
const tags = (html) => scanHtml(html).filter((event) => event.type === "tag").map(({ name, attrs, closing }) => ({ name, attrs, closing }));

/** Elements with no end tag (an HTML parser never nests anything in them). */
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** Elements a browser closes an open `<p>` for: written without that `</p>`, a browser's tree would not be the tree this reader reads. */
const CLOSES_P = new Set(["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "table", "ul"]);

/**
 * `html` as a tree of `{ name, attrs, children, text }` (an element: `children` its elements and text nodes in order, a text node
 * `{ text }`), built from `scanHtml`'s events, so the tags are read as a browser reads them. A page this reader cannot nest the way a
 * browser does is refused rather than guessed: a closing tag that closes something else than the open element, a tag left open at
 * the end, and the two cases where a browser closes an element by itself (a block inside an unclosed `<p>`, an `<li>` inside an
 * unclosed `<li>`). The root is `{ name: "#root" }`.
 */
function readTree(html) {
  const root = { name: "#root", attrs: {}, children: [] };
  const open = [root];
  for (const event of scanHtml(html)) {
    const top = open.at(-1);
    if (event.type === "text") {
      top.children.push({ text: decode(html.slice(event.start, event.end)) });
      continue;
    }
    if (event.type !== "tag") continue;
    if (event.closing) {
      if (top.name !== event.name) assert.fail(`a </${event.name}> that closes <${top.name}>: a browser's tree would differ from this reader's, so it is refused`);
      open.pop();
      continue;
    }
    if (top.name === "p" && CLOSES_P.has(event.name)) assert.fail(`a <${event.name}> inside an unclosed <p>: a browser closes the <p> first, so this reader refuses it`);
    if (top.name === "li" && event.name === "li") assert.fail("an <li> inside an unclosed <li>: a browser closes the first, so this reader refuses it");
    const node = { name: event.name, attrs: event.attrs, children: [] };
    top.children.push(node);
    const selfClosed = html.slice(event.start, event.end).endsWith("/>") && (VOID_ELEMENTS.has(event.name) || SVG_ELEMENTS.includes(event.name));
    if (!VOID_ELEMENTS.has(event.name) && !selfClosed) open.push(node);
  }
  assert.equal(open.length, 1, `a <${open.at(-1).name}> that is never closed`);
  return root;
}
const elementsOf = (node) => node.children.filter((child) => child.name !== undefined);
/** Every element under `node` (not `node` itself) with the names of the elements it sits in, outermost first. */
function descendants(node, above = []) {
  return elementsOf(node).flatMap((child) => [{ node: child, above: [...above, node] }, ...descendants(child, [...above, node])]);
}
/** The text of a node as a visitor copies it: its text nodes in order, tags adding nothing, white space collapsed. */
function textOfNode(node) {
  if (node.text !== undefined) return node.text;
  return node.children.map(textOfNode).join("");
}
const classesOf = (node) => (node.attrs?.class ?? "").split(/[ \t\n\f\r]+/).filter(Boolean);

const INLINE = /<\/?(?:a|strong|em|span|code|b|i|small|label|abbr|kbd)(?:\s[^>]*)?>/gi;
const NAMED_REFERENCES = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&" };
/** Character references decoded in one pass (so `&#38;lt;` is the text `&lt;`, not `<`). */
const decode = (s) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|quot|apos|nbsp|amp));/gi, (_, dec, hex, named) => (named !== undefined ? NAMED_REFERENCES[named.toLowerCase()] : String.fromCodePoint(dec !== undefined ? Number(dec) : parseInt(hex, 16))));
/** Text compared as the design says: straight and curly quotes the same, white space collapsed. */
const norm = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
/** The words a visitor reads, and the text boxes' words, from one page. */
function visibleText(html) {
  const body = stripComments(html)
    .replace(/<head[\s\S]*?<\/head>/i, "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(INLINE, "")
    .replace(/<[^>]*>/g, " ");
  return norm(decode(body));
}
const titleOf = (html) => norm(decode(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ""));
const idsOf = (html) => tags(html).flatMap((t) => (t.attrs.id === undefined ? [] : [t.attrs.id]));

// ---------------------------------------------------------------------------------------------------------------------
// The picture (design: "The opening picture"; Task 6: "may be generated by a repo script from the rule, with a test that
// checks sample points against the design's formula")

/** Numbers of one subpath of a path written with implicit line-tos. */
const numbers = (d) => (d.match(/-?\d*\.?\d+/g) ?? []).map(Number);

test("the_picture_follows_the_designs_rule", async () => {
  const { intaglio } = await picture();
  for (const weight of [1, 1.4, 2.45 / 1.6]) {
    // each line is one path of two outlines filled evenodd (without it the ribbons fill solid)
    const paths = [...intaglio(weight).matchAll(/<path d="([^"]+)" fill-rule="evenodd"\/>/g)].map((m) => m[1]);
    assert.equal(paths.length, 26, "twenty-six lines");
    let checked = 0;
    paths.forEach((d, i) => {
      const [left, right, ...extra] = d.split("Z").filter((part) => part.trim() !== "").map((part) => numbers(part.replace(/^\s*M/, "")));
      assert.equal(extra.length, 0, "two outlines per line (one each side of it)");
      assert.equal(left.length, 2 * 240, "a point every 1.5 degrees");
      assert.equal(right.length, 2 * 240);
      const amp = 0.16 + (0.156 * i) / 25;
      const phase = (i * Math.PI) / 26;
      for (let k = 0; k < 240; k += 7) {
        const t = ((1.5 * k) * Math.PI) / 180;
        const r = 100 * (0.62 + amp * Math.sin(3 * t + phase));
        const dr = 100 * amp * 3 * Math.cos(3 * t + phase);
        const x = 100 + r * Math.cos(t);
        const y = 100 + r * Math.sin(t);
        const tx = dr * Math.cos(t) - r * Math.sin(t);
        const ty = dr * Math.sin(t) + r * Math.cos(t);
        const len = Math.hypot(tx, ty);
        const half = (weight * (0.18 + 1.05 * Math.pow(0.5 + 0.5 * Math.sin(3 * t + phase), 2.2))) / 2;
        const want = { left: [x + (-ty / len) * half, y + (tx / len) * half], right: [x - (-ty / len) * half, y - (tx / len) * half] };
        for (const [side, got] of [["left", left], ["right", right]]) {
          assert.ok(Math.abs(got[2 * k] - want[side][0]) < 0.02 && Math.abs(got[2 * k + 1] - want[side][1]) < 0.02, `line ${String(i)} ${side} point ${String(k)}: ${String(got[2 * k])},${String(got[2 * k + 1])} is not ${want[side].map((n) => n.toFixed(2)).join(",")}`);
          checked += 1;
        }
      }
    });
    assert.ok(checked > 26 * 30, `only ${String(checked)} sample points were compared`);
  }
});

test("the_band_follows_the_designs_rule", async () => {
  const { band } = await picture();
  const rows = [...band({ step: 10, height: 110 }).matchAll(/<path d="M(-?[\d.]+) ([\d.]+)H([\d.]+)" stroke-width="([\d.]+)" stroke-dasharray="0 10" stroke-linecap="round"\/>/g)];
  assert.equal(rows.length, 11, "110 px tall at 10 px a row");
  rows.forEach((m, j) => {
    const radius = 5 * 1.45 * Math.pow((j + 1) / 11, 1.3);
    assert.equal(Number(m[1]), j % 2 === 0 ? 0 : 5, `row ${String(j)} offset`);
    assert.equal(Number(m[2]), j * 10 + 5, `row ${String(j)} height`);
    assert.ok(Number(m[3]) >= 1280 + 10, "the row runs past the right edge");
    assert.ok(Math.abs(Number(m[4]) - 2 * radius) < 0.011, `row ${String(j)}: dots of diameter ${m[4]}, not ${(2 * radius).toFixed(2)}`);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Which release the page offers

test("deploy_build_hashes_the_real_installer", async () => {
  const github = fakeGithub();
  const token = `MU-token-${randomBytes(6).toString("hex")}`;
  const { outDir, github: used } = await build(choose(TAG), github, token);
  const page = readFileSync(join(outDir, DOWNLOAD), "utf8");
  const fingerprint = sha256(INSTALLER_BYTES);
  // the fingerprint on the page, in groups of eight, is the hash of the bytes the storage served
  const groups = [...page.matchAll(/<span class="fp-group">([0-9a-f]{8})<\/span>/g)].map((m) => m[1]);
  assert.equal(groups.length, 8, "eight groups of eight");
  assert.equal(groups.join(""), fingerprint);
  // and the PowerShell line carries it in capitals with the real file name
  assert.ok(visibleText(page).includes(`(Get-FileHash -LiteralPath "$HOME\\Downloads\\${INSTALLER}").Hash -eq "${fingerprint.toUpperCase()}"`));
  // size, date and version come from the release and the bytes
  const size = `${(Math.round(INSTALLER_BYTES.length / 100_000) / 10).toFixed(1)} MB`;
  assert.ok(visibleText(page).includes(`Version ${VERSION} · ${size} · 8 December 2026 · Release notes`), `the version line is wrong: ${visibleText(page).slice(0, 600)}`);
  // the installer and its sidecar were taken from the public tag-and-filename address the buttons use (finding 2), never
  // from the API's asset-by-id address, and no request but the API's own carried the token (finding 10)
  assert.ok(used.calls.includes(`${GITHUB}/releases/download/${TAG}/${INSTALLER}`), "the installer was downloaded from the public address");
  assert.ok(used.calls.includes(`${GITHUB}/releases/download/${TAG}/${INSTALLER}.sha256`), "the sidecar too");
  assert.deepEqual(used.calls.filter((url) => url.includes("/releases/assets/")), [], "the API's asset address was not used");
  const withToken = used.seen.filter((c) => JSON.stringify(c.headers).includes(token));
  assert.ok(withToken.length >= 1 && withToken.every((c) => new URL(c.url).host === "api.github.com"), "the token went to the API and nowhere else");
  const storage = used.seen.filter((c) => new URL(c.url).host.endsWith("githubusercontent.com"));
  assert.equal(storage.length, 2, "the two files were fetched from storage");
  assert.ok(used.seen.filter((c) => new URL(c.url).host !== "api.github.com").every((c) => c.headers.authorization === undefined), "no credentials left api.github.com");
  // the guide shows the same line
  assert.ok(visibleText(readFileSync(join(outDir, "guide/index.html"), "utf8")).includes(fingerprint.toUpperCase()));
});

test("the_public_address_is_what_is_hashed", async () => {
  // The API's asset address serves a consistent genuine pair; the public address (the one the buttons use) serves other bytes.
  // Hashing through the API would build the page; the build must refuse because it never looked there.
  const other = Buffer.concat([INSTALLER_BYTES, Buffer.from("MU-swapped")]);
  await refused(
    choose(TAG),
    fakeGithub((s) => {
      s.apiInstaller = INSTALLER_BYTES;
      s.apiSidecar = sidecarFor(INSTALLER_BYTES);
      s.installer = other;
      s.release.assets[0].size = INSTALLER_BYTES.length;
    }),
    /size|fingerprint|sidecar/i,
  );
  // and with a decoy at the API address and the genuine pair at the public address, the page carries the public bytes' hash
  const { outDir } = await build(choose(TAG), fakeGithub((s) => (s.apiInstaller = other)));
  assert.ok(read(outDir, DOWNLOAD).includes(sha256(INSTALLER_BYTES).slice(0, 8)));
});

test("a_download_redirect_goes_only_to_githubs_release_storage", async () => {
  // finding 10: any other https host is refused before it is fetched
  for (const foreign of ["https://downloads.example.invalid/MU", "https://release-assets.githubusercontent.com.example.invalid/MU", "https://githubusercontent.com/MU", "https://evil-release-assets.githubusercontent.com/MU"]) {
    const github = fakeGithub((s) => (s.storage = foreign));
    await refused(choose(TAG), github, /storage|host|not allowed/i);
    assert.equal(github.calls.some((url) => url.startsWith(foreign)), false, `${foreign} was fetched`);
  }
  // the hosts GitHub's release downloads use are accepted
  for (const host of ["https://release-assets.githubusercontent.com/MU", "https://objects.githubusercontent.com/MU"]) {
    const built = await build(choose(TAG), fakeGithub((s) => (s.storage = host)));
    assert.ok(existsSync(join(built.outDir, DOWNLOAD)), host);
  }
});

test("a_second_tagged_release_fills_its_own_page", async () => {
  // finding 14: another version, file name, size, date and digest; nothing of the first fixture may appear
  const github = fakeGithub(() => {}, { tag: TAG2, bytes: INSTALLER2_BYTES, published: "2027-03-02T23:59:59Z" });
  const { outDir } = await build(choose(TAG2), github);
  const page = read(outDir, DOWNLOAD);
  const text = visibleText(page);
  const size = `${(Math.round(INSTALLER2_BYTES.length / 100_000) / 10).toFixed(1)} MB`;
  assert.ok(text.includes(`Version ${VERSION2} · ${size} · 2 March 2027 · Release notes`), text.slice(0, 500));
  assert.ok(text.includes(`(Get-FileHash -LiteralPath "$HOME\\Downloads\\${INSTALLER2}").Hash -eq "${sha256(INSTALLER2_BYTES).toUpperCase()}"`));
  for (const file of PAGES) {
    const html = read(outDir, file);
    assert.equal(html.includes(VERSION), false, `${file} still names the first fixture's version`);
    assert.equal(html.includes(sha256(INSTALLER_BYTES)), false);
  }
  const buttons = tags(page).filter((t) => t.name === "a" && t.attrs.href?.includes("/releases/download/"));
  assert.deepEqual(buttons.map((b) => b.attrs.href), [`${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`, `${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`]);
  assert.ok(tags(page).some((t) => t.name === "a" && t.attrs.href === `${GITHUB}/releases/tag/${TAG2}`));
  const guide = visibleText(read(outDir, "guide/index.html"));
  assert.ok(guide.includes(`PowerShell line to check the file, for version ${VERSION2}`));
  // the certificate identity pins the workflow file on main (--signer-workflow cannot be combined with it, and has no ref)
  assert.ok(guide.includes(`gh attestation verify "$HOME\\Downloads\\${INSTALLER2}" --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`));
  assert.ok(guide.includes(`gh attestation verify $f --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`));
  assert.ok(guide.includes(`$f = Read-Host "Full path of the downloaded file" (Get-FileHash -LiteralPath $f).Hash -eq "${sha256(INSTALLER2_BYTES).toUpperCase()}"`));
  assert.equal(guide.includes("--signer-workflow"), false);
  // the checked-in release.json is one of the two supported shapes (the first release's change will replace the null)
  const choice = await checkedInChoice(SITE);
  assert.ok(choice.tag === null || /^v\d+\.\d+\.\d+$/.test(choice.tag));
});

/** The release choice of a site folder as the repository's own test reads it (the build's reader, which refuses a link). */
async function checkedInChoice(siteDir) {
  const { readReleaseChoiceFromSite } = await lib();
  return readReleaseChoiceFromSite(siteDir);
}

/** Every file under `dir`, as sorted relative paths with forward slashes. */
function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name)).replaceAll("\\", "/")]))
    .sort();
}

const EXPECTED_FILES = ["404.html", "_headers", "download/index.html", "download/start/index.html", "fonts/LICENSE-geist-mono.txt", "fonts/LICENSE-geist.txt", "fonts/geist-latin-wght-normal.woff2", "fonts/geist-mono-latin-wght-normal.woff2", "guide/index.html", "img/backup.png", "img/files.png", "img/item.png", "index.html", "media/a-day-of-client-work.jpg", "media/a-day-of-client-work.mp4", "styles.css"];

test("only_the_expected_files_are_copied_and_each_must_be_a_regular_file", async () => {
  // finding 13: exactly two fonts and two licences; an extra file is not published; a missing file or a link is refused
  // (Task 13x: the output lists the video and its cover and no longer vault.png; a file beside them in site/media is not published)
  const { buildSite } = await lib();
  const extra = siteWith('{"tag": null}\n');
  writeFileSync(join(extra.siteDir, "fonts", "extra.html"), "<p>MU</p>");
  writeFileSync(join(extra.siteDir, "extra.html"), "<p>MU</p>");
  writeFileSync(join(extra.siteDir, "media", "other.mp4"), "MU");
  writeFileSync(join(extra.siteDir, "media", "notes.txt"), "MU");
  writeFileSync(join(extra.siteDir, "media", "a-day-of-client-work.webm"), "MU");
  mkdirSync(join(extra.siteDir, "more"));
  writeFileSync(join(extra.siteDir, "more", "x.txt"), "MU");
  await buildSite({ siteDir: extra.siteDir, outDir: extra.outDir, fetch: fakeGithub().fetch });
  assert.deepEqual(walk(extra.outDir), EXPECTED_FILES);

  const none = fakeGithub();
  for (const file of ["fonts/LICENSE-geist.txt", "fonts/LICENSE-geist-mono.txt", "fonts/geist-latin-wght-normal.woff2", "fonts/geist-mono-latin-wght-normal.woff2", "styles.css", "_headers", `media/${FILM_NAME}`, `media/${COVER_NAME}`, ...PAGES]) {
    await refused('{"tag": null}\n', none, /site\/.*(missing|regular)/i, (siteDir) => rmSync(join(siteDir, ...file.split("/")))).catch((error) => {
      error.message = `${file} missing: ${error.message}`;
      throw error;
    });
  }
  // a folder where a file belongs
  await refused('{"tag": null}\n', none, /regular|missing/i, (siteDir) => {
    rmSync(join(siteDir, "fonts", "LICENSE-geist.txt"));
    mkdirSync(join(siteDir, "fonts", "LICENSE-geist.txt"));
  });
  // the site folder itself as a junction to another complete tree: everything below it would pass, so the root is checked first
  const tree = siteWith('{"tag": null}\n');
  const linked = join(tree.root, "linked-site");
  symlinkSync(tree.siteDir, linked, "junction");
  await assert.rejects(
    () => buildSite({ siteDir: linked, outDir: tree.outDir, fetch: none.fetch }),
    (error) => /site folder|regular folder|link/i.test(error.message) && error.name !== "AssertionError",
  );
  assert.equal(existsSync(tree.outDir), false, "a linked site folder leaves no output");
  assert.deepEqual(none.calls, [], "and nothing was asked of GitHub");
  // a link: the fonts folder as a junction to a folder outside the site (a link needs no privilege), and a file symlink where
  // this account may make one; at least the junction must have run
  const outside = tempDir("outside-");
  for (const file of EXPECTED_FILES.filter((f) => f.startsWith("fonts/"))) writeFileSync(join(outside, file.slice(6)), "MU-outside");
  await refused('{"tag": null}\n', none, /regular|link|missing/i, (siteDir) => {
    rmSync(join(siteDir, "fonts"), { recursive: true });
    symlinkSync(outside, join(siteDir, "fonts"), "junction");
  });
  let fileLink = "not tried";
  try {
    await refused('{"tag": null}\n', none, /regular|link|missing/i, (siteDir) => {
      writeFileSync(join(outside, "secret.txt"), "MU-secret");
      rmSync(join(siteDir, "fonts", "LICENSE-geist.txt"));
      symlinkSync(join(outside, "secret.txt"), join(siteDir, "fonts", "LICENSE-geist.txt"), "file");
    });
    fileLink = "refused";
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") fileLink = "this account may not make file links";
    else throw error;
  }
  console.log(`# file symlink case: ${fileLink}`);
});

test("the_powershell_line_takes_the_path_literally", async () => {
  // finding 7: Get-FileHash -LiteralPath, so brackets in a folder name are not a wildcard; the line is built and shown unchanged
  const { powershellLine, renderTemplate } = await lib();
  const path = String.raw`$HOME\Downloads\[MU] files\Petalock_0.1.0_x64-setup.exe`;
  const line = powershellLine({ path, fingerprint: "AB".repeat(32) });
  assert.equal(line, `(Get-FileHash -LiteralPath "${path}").Hash -eq "${"AB".repeat(32)}"`);
  const html = renderTemplate('<textarea id="x">{{ps_line}}</textarea>', { text: { ps_line: line }, raw: {} }, "release");
  assert.equal(decode(/<textarea[^>]*>([\s\S]*)<\/textarea>/.exec(html)[1]), line);
  assert.equal(/Get-FileHash\s+"/.test(line), false, "never the wildcard -Path form");
});

test("the_two_line_alternative_takes_the_path_as_data", async (t) => {
  // correction 3: for a file saved elsewhere or renamed, the path is typed once, at a prompt, and used for both checks
  const { powershellAlternative, attestationAlternative, attestationLine, renderTemplate } = await lib();
  const fingerprint = "AB".repeat(32);
  const alt = powershellAlternative({ fingerprint });
  assert.equal(alt, `$f = Read-Host "Full path of the downloaded file"\n(Get-FileHash -LiteralPath $f).Hash -eq "${fingerprint}"`);
  const html = renderTemplate('<textarea id="x">{{ps_alt}}</textarea>', { text: { ps_alt: alt }, raw: {} }, "release");
  assert.equal(decode(/<textarea[^>]*>([\s\S]*)<\/textarea>/.exec(html)[1]), alt, "the rendered box holds the two lines unchanged");
  assert.equal(attestationAlternative(), `gh attestation verify $f --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`);
  assert.equal(attestationLine(INSTALLER), `gh attestation verify "$HOME\\Downloads\\${INSTALLER}" --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`);
  assert.equal(attestationLine(INSTALLER).includes("--signer-workflow"), false, "the signer is pinned by the certificate identity, with its ref, alone");

  if (process.platform !== "win32") return t.skip("Windows PowerShell is needed to run the lines");
  // and the two lines, run in Windows PowerShell: two real files, the one at the path typed and a decoy elsewhere; folder names
  // with brackets, a $( ) and a backtick are data, never parsed
  const dir = tempDir("alt-");
  const odd = join(dir, "[MU] a [1] $(Write-Output boom) `tick");
  mkdirSync(odd);
  const chosen = join(odd, "chosen file.bin");
  const decoy = join(dir, "decoy.bin");
  writeFileSync(chosen, "MU chosen bytes");
  writeFileSync(decoy, "MU decoy bytes");
  // Windows PowerShell 5.1 by its full path, without the module path of the PowerShell 7 that may have started node (CI's
  // default shell): 5.1 would autoload 7's Microsoft.PowerShell.Utility for Get-FileHash and fail; it works its own out
  const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...process.env };
  delete env.PSModulePath;
  const run = (typed, lines) => {
    const encoded = Buffer.from(lines.replace(/\n/g, "; "), "utf16le").toString("base64");
    const r = spawnSync(exe, ["-NoProfile", "-EncodedCommand", encoded], { input: `${typed}\n`, encoding: "utf8", env, windowsHide: true, timeout: 60_000 });
    const out = `${r.stdout}`.replace(/^Full path of the downloaded file:\s*/, "").trim();
    // PowerShell's own errors (CLIXML on stderr) beside the output, so a failure says why
    const errors = `${r.stderr}`.replace(/_x000D__x000A_/g, "\n").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return { out, why: `status ${r.status}${r.error ? `; spawn: ${r.error.code ?? r.error.message}` : ""}; stderr: ${errors.slice(-1500)}` };
  };
  const right = powershellAlternative({ fingerprint: sha256(readFileSync(chosen)).toUpperCase() });
  const ok = run(chosen, right);
  assert.match(ok.out, /True$/, `the file at the typed path matches its own digest (${ok.why})`);
  const other = run(decoy, right);
  assert.match(other.out, /False$/, `another file does not (${other.why})`);
  // (had `$( )` in the folder name been run, the path would not name the file and the first check would print False)
});

test("a_swapped_or_malformed_release_is_refused", async () => {
  const other = Buffer.concat([INSTALLER_BYTES, Buffer.from("x")]);
  const good = INSTALLER_BYTES;
  const hash = sha256(good);
  const withAssets = (s, edit) => edit(s.release.assets);
  const scenarios = {
    "a sidecar for other bytes": [(s) => (s.sidecar = sidecarFor(other)), /fingerprint|sidecar|hash/i],
    "a hash of 63 characters": [(s) => (s.sidecar = `${hash.slice(1)}  ${INSTALLER}\n`), /sidecar/i],
    "a hash of 65 characters": [(s) => (s.sidecar = `${hash}0  ${INSTALLER}\n`), /sidecar/i],
    "a hash that is not hex": [(s) => (s.sidecar = `${"g".repeat(64)}  ${INSTALLER}\n`), /sidecar/i],
    "a sidecar naming another file": [(s) => (s.sidecar = sidecarFor(good, "Petalock_0.1.1_x64-setup.exe")), /sidecar/i],
    "a sidecar with a path in the name": [(s) => (s.sidecar = sidecarFor(good, `dist/${INSTALLER}`)), /sidecar/i],
    "a second line in the sidecar": [(s) => (s.sidecar = `${sidecarFor(good)}${sidecarFor(other)}`), /sidecar/i],
    "an empty sidecar": [(s) => (s.sidecar = ""), /sidecar/i],
    "text after the file name": [(s) => (s.sidecar = `${hash}  ${INSTALLER} extra\n`), /sidecar/i],
    "one space instead of two": [(s) => (s.sidecar = `${hash} ${INSTALLER}\n`), /sidecar/i],
    "two installers of one name": [(s) => withAssets(s, (a) => a.push(asset(1003, INSTALLER, good.length))), /installer/i],
    "a second installer of another name": [(s) => withAssets(s, (a) => a.push(asset(1003, "Petalock_0.1.1_x64-setup.exe", good.length))), /installer/i],
    "an installer with the wrong name": [(s) => withAssets(s, (a) => (a[0] = asset(1001, "Petalock_0.1.1_x64-setup.exe", good.length))), /installer/i],
    "no installer": [(s) => withAssets(s, (a) => a.splice(0, 1)), /installer/i],
    "no sidecar": [(s) => withAssets(s, (a) => a.splice(1, 1)), /sidecar/i],
    "two sidecars": [(s) => withAssets(s, (a) => a.push(asset(1004, `${INSTALLER}.sha256`, 10))), /sidecar/i],
    "a wrong tag in the answer": [(s) => (s.release.tag_name = "v0.1.1"), /tag/i],
    "a draft": [(s) => (s.release.draft = true), /draft|published/i],
    "no publish date": [(s) => (s.release.published_at = null), /published/i],
    "an unfinished upload": [(s) => (s.release.assets[0].state = "starter"), /upload|state/i],
    "a size that is not the bytes": [(s) => (s.release.assets[0].size = good.length + 1), /size/i],
    "a release GitHub does not have": [(s) => (s.apiStatus = 404), /release|404/i],
    "storage that answers an error": [(s) => (s.storageStatus = 500), /download|500/i],
    "storage over plain http": [(s) => (s.storage = "http://release-assets.githubusercontent.com/MU"), /https/i],
    "storage on a foreign https host": [(s) => (s.storage = "https://downloads.example.invalid/MU"), /storage|host/i],
    // finding 11: the extra installer may be any Windows installer format
    "a setup exe and an msi": [(s) => withAssets(s, (a) => a.push(asset(1005, "Petalock_0.1.0_x64.msi", good.length))), /installer/i],
    "a setup exe and an msix": [(s) => withAssets(s, (a) => a.push(asset(1006, "Petalock_0.1.0_x64.MSIX", good.length))), /installer/i],
    "a setup exe and an appx": [(s) => withAssets(s, (a) => a.push(asset(1007, "Petalock_0.1.0_x64.appx", good.length))), /installer/i],
    "a setup exe and an appinstaller": [(s) => withAssets(s, (a) => a.push(asset(1009, "Petalock.appinstaller", 400))), /installer/i],
    "a setup exe and an msixbundle": [(s) => withAssets(s, (a) => a.push(asset(1008, "Petalock_0.1.0.msixbundle", good.length))), /installer/i],
    // finding 12: a sidecar whose listed size is not its bytes, and a GitHub digest that is not the bytes' hash
    "a sidecar of another size than listed": [(s) => (s.release.assets[1].size = 5), /size/i],
    "an installer digest that is not the bytes' hash": [(s) => (s.release.assets[0].digest = `sha256:${sha256(other)}`), /digest/i],
    "a sidecar digest that is not the sidecar's hash": [(s) => (s.release.assets[1].digest = `sha256:${sha256(other)}`), /digest/i],
    "a digest in a shape that is not sha256": [(s) => (s.release.assets[0].digest = "md5:abc"), /digest/i],
    // finding 19: a date that JavaScript would quietly move to another day
    "an impossible publish date": [(s) => (s.release.published_at = "2026-02-31T09:30:00Z"), /published/i],
    "a publish date with a zone offset": [(s) => (s.release.published_at = "2026-12-08T09:30:00+02:00"), /published/i],
  };
  let refusedCount = 0;
  for (const [what, [edit, message]] of Object.entries(scenarios)) {
    await refused(choose(TAG), fakeGithub(edit), message).catch((error) => {
      error.message = `${what}: ${error.message}`;
      throw error;
    });
    refusedCount += 1;
  }
  assert.ok(refusedCount >= 35, `only ${String(refusedCount)} refusals were tried`);
  // and the same harness lets the good release through, so a refusal above is about the fault and not the harness
  const control = await build(choose(TAG));
  assert.ok(existsSync(join(control.outDir, DOWNLOAD)));
  // the matching digests GitHub supplies are accepted, and so is a sidecar in capitals (finding 20: PowerShell prints them so;
  // the file name and the single line stay strict, which the refusals above show)
  const agreeing = await build(
    choose(TAG),
    fakeGithub((s) => {
      s.release.assets[0].digest = `sha256:${hash}`;
      s.sidecar = `${hash.toUpperCase()}  ${INSTALLER}\n`;
      s.release.assets[1].digest = `sha256:${sha256(s.sidecar)}`;
    }),
  );
  // the eight displayed groups, joined, are the computed digest in lower case (compared whole: no case-based negative check,
  // which a digest whose first characters are all digits would defeat)
  const shown = [...read(agreeing.outDir, DOWNLOAD).matchAll(/<span class="fp-group">([0-9a-fA-F]{8})<\/span>/g)].map((m) => m[1]);
  assert.equal(shown.length, 8);
  assert.equal(shown.join(""), hash);
  // a release.json that names no real tag shape is refused before GitHub is asked
  for (const bad of ["v1.2", "1.2.3", "v1.2.3-rc1", "v01.2.3", "../v1.2.3", "v1.2.3 ", "V1.2.3", "v1.2.3\n"]) {
    const github = fakeGithub();
    await refused(`{"tag": ${JSON.stringify(bad)}}`, github, /tag/i);
    assert.deepEqual(github.calls, [], `${bad}: GitHub was asked for a tag of the wrong shape`);
  }
});

test("coming_soon_only_from_an_explicit_null", async () => {
  const { soon, release } = await built();
  assert.equal(soon.github.calls.length, 0, "no tag, no question to GitHub");
  const page = read(soon.outDir, DOWNLOAD);
  const text = visibleText(page);
  assert.ok(text.includes("Coming soon"));
  assert.ok(text.includes("The first preview isn't out yet."));
  assert.ok(text.includes("The fingerprint appears here with the first release."));
  assert.ok(text.includes(`(Get-FileHash -LiteralPath "$HOME\\Downloads\\Petalock_<version>_x64-setup.exe").Hash -eq "<fingerprint>"`));
  assert.equal(page.includes("/releases/download/"), false, "no download address on the Coming soon page");
  // "Coming soon" is a label, not a link or a button
  const soonLabels = [...page.matchAll(/<(\w+)[^>]*>\s*Coming soon\s*<\/\1>/g)];
  assert.equal(soonLabels.length, 2, "both download buttons become the label");
  assert.ok(soonLabels.every((m) => m[1] === "span"), "the label is plain text");
  // the build with a tag differs
  assert.ok(visibleText(read(release.outDir, DOWNLOAD)).includes("Download for Windows"));
  assert.equal(visibleText(read(release.outDir, DOWNLOAD)).includes("Coming soon"), false);

  // the only file that gives this page is exactly {"tag": null}; everything else stops the build with no output
  const never = fakeGithub();
  const bad = {
    "a missing file": null,
    "an empty file": "",
    "only white space": " \n",
    "an empty object": "{}",
    "an empty tag": '{"tag": ""}',
    "the word null": '{"tag": "null"}',
    "false": '{"tag": false}',
    "zero": '{"tag": 0}',
    "an extra key": '{"tag": null, "other": 1}',
    "an extra key first": '{"other": 1, "tag": null}',
    "another key": '{"version": null}',
    "a repeated key": '{"tag": "v0.1.0", "tag": null}',
    "a repeated key the other way": '{"tag": null, "tag": "v0.1.0"}',
    "an array": "[null]",
    "a bare null": "null",
    "not JSON": "tag: null",
    "cut short": '{"tag": nul',
    "two objects": '{"tag": null}{"tag": null}',
    "a comment": '{"tag": null} // soon',
  };
  let count = 0;
  for (const [what, text] of Object.entries(bad)) {
    await refused(text, never).catch((error) => {
      error.message = `${what}: ${error.message}`;
      throw error;
    });
    count += 1;
  }
  assert.ok(count >= 18);
  assert.deepEqual(never.calls, [], "nothing was asked of GitHub");
  // (the checked-in release.json is checked to be a supported shape in a_second_tagged_release_fills_its_own_page: the
  // change that selects the first release must not turn this test red)
});

test("download_link_is_the_fixed_github_release_address", async () => {
  // The answer carries an address of an attacker's choosing; the page must not use it.
  const github = fakeGithub((s) => {
    s.release.assets[0].browser_download_url = "https://downloads.example.invalid/MU/Petalock.exe";
    s.release.html_url = "https://example.invalid/MU/release";
  });
  const { outDir } = await build(choose(TAG), github);
  const want = `${GITHUB}/releases/download/${TAG}/${INSTALLER}`;
  const page = read(outDir, DOWNLOAD);
  const buttons = tags(page).filter((t) => t.name === "a" && t.attrs.href?.includes("/releases/download/"));
  assert.equal(buttons.length, 2, "the opening's button and step 1's");
  for (const b of buttons) assert.equal(b.attrs.href, want);
  for (const file of PAGES) assert.equal(read(outDir, file).includes("example.invalid"), false, `${file} carries the planted address`);
  assert.equal(visibleText(page).includes(INSTALLER), true);
});

// ---------------------------------------------------------------------------------------------------------------------
// Nothing from elsewhere

const SCREENSHOT_SRCS = IMAGE_FILES.map((name) => `/img/${name}`);
/**
 * The complete addresses a page may carry (review finding 7: never "the repository as a prefix"; Task 13l R2: of one release only),
 * built from the one resolved release `{ tag, file }` (none before the first release): the profile, the repository, its releases
 * list, that release's page and its installer, SECURITY.md plain or at one of the five sections. `links` are what an `<a href>`
 * may be; `words` add the release workflow's identity, which the guide's check names in a command and is never a place to go.
 */
function allowedAddresses(release) {
  const links = [PROFILE, GITHUB, `${GITHUB}/releases`, `${GITHUB}/blob/main/SECURITY.md`, ...SECURITY_ANCHORS.map(securityLink)];
  if (release !== null) links.push(`${GITHUB}/releases/tag/${release.tag}`, `${GITHUB}/releases/download/${release.tag}/${release.file}`);
  return { links: new Set(links), words: new Set([...links, IDENTITY]) };
}
/** Whether `url` is an address an `<a href>` may carry, given the resolved release (or none). */
const linkAllowed = (url, release) => allowedAddresses(release).links.has(url);
/**
 * The address-like tokens of a page, each whole (Task 13l #7): from `//host.tld` (with its scheme, if any) up to the next white
 * space, quote, angle bracket or backtick, in the page's decoded text, less the punctuation a sentence puts after an address.
 * Nothing is cut off the front or the back of a token to make it approved: a token that goes on past an approved address with
 * `?`, `%`, `=` or anything else is another address.
 */
function addressTokens(html) {
  // the text a visitor can copy, with the text on either side of an inline element, a <wbr> or a comment joined (none of them
  // adds text) and other tags as a break; each attribute value and each comment is also a text of its own (an attribute is
  // also checked as the parsed value it is, by the caller)
  const texts = [];
  let page = "";
  for (const event of scanHtml(html)) {
    if (event.type === "text") page += decode(html.slice(event.start, event.end));
    else if (event.type === "tag") {
      page += INLINE_ELEMENTS.has(event.name) || event.name === "wbr" ? "" : " ";
      texts.push(...Object.values(event.attrs));
    } else if (event.type === "comment") {
      texts.push(html.slice(event.start, event.end));
    } else {
      page += " ";
    }
  }
  texts.push(page);
  return texts.flatMap((text) => [...text.matchAll(/(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/[A-Za-z0-9.-]+\.[A-Za-z][^\s<>"'`]*/g)].map((m) => m[0].replace(/[.,;:!)\]]+$/, "")));
}
/**
 * The faults of the player on one built page (Task 13x), and how many `<video>` and `<source>` elements it holds, read from the
 * page's tree as a browser builds it. A `<video>` is allowed only on the landing page, inside the stage (`figure.stage`), with
 * exactly the attributes `class="film"`, `controls`, `preload="none"`, `width="1920"`, `height="1080"`, the `poster` at the cover's
 * versioned address and the `aria-label`: any other attribute is a fault (so `src`, `autoplay`, `loop`, `muted` in any spelling, and
 * `="false"`, each fail by name), and nothing but its one `<source>` inside. A `<source>` is allowed only as a direct child of a
 * `<video>`, with exactly `src` at the video's versioned address and `type="video/mp4"`. An allow-list: whatever it does not name
 * is refused.
 */
function playerFaults(file, html, media) {
  const faults = [];
  const all = descendants(readTree(html));
  const videos = all.filter(({ node }) => node.name === "video");
  const sources = all.filter(({ node }) => node.name === "source");
  const want = { class: "film", controls: "", preload: "none", width: "1920", height: "1080", poster: coverAddress(media.cover), "aria-label": FILM_PLAYER_NAME };
  for (const { node, above } of videos) {
    const inStage = above.some((a) => a.name === "figure" && classesOf(a).includes("stage"));
    if (file !== LANDING || !inStage) faults.push(`${file}: a <video> outside the landing page's stage`);
    for (const [name, value] of Object.entries(node.attrs)) {
      if (!Object.hasOwn(want, name)) faults.push(`${file}: the <video> has a ${name} attribute (the player has exactly ${Object.keys(want).join(", ")})`);
      else if (name === "controls" ? value !== "" && value !== "controls" : value !== want[name]) faults.push(`${file}: the <video>'s ${name} is ${JSON.stringify(value).slice(0, 80)}, not ${JSON.stringify(want[name])}`);
    }
    for (const name of Object.keys(want)) if (!Object.hasOwn(node.attrs, name)) faults.push(`${file}: the <video> has no ${name} attribute`);
    const inside = node.children.filter((child) => child.name !== undefined || child.text.trim() !== "");
    if (inside.length !== 1 || inside[0].name !== "source") faults.push(`${file}: the <video> holds something besides its one <source>`);
  }
  for (const { node, above } of sources) {
    if (above.at(-1).name !== "video") faults.push(`${file}: a <source> that is not a direct child of a <video>`);
    const wantSource = { src: filmAddress(media.film), type: "video/mp4" };
    for (const [name, value] of Object.entries(node.attrs)) {
      if (!Object.hasOwn(wantSource, name)) faults.push(`${file}: the <source> has a ${name} attribute (it has exactly src and type)`);
      else if (value !== wantSource[name]) faults.push(`${file}: the <source>'s ${name} is ${JSON.stringify(value).slice(0, 80)}, not ${JSON.stringify(wantSource[name])}`);
    }
    for (const name of Object.keys(wantSource)) if (!Object.hasOwn(node.attrs, name)) faults.push(`${file}: the <source> has no ${name} attribute`);
  }
  return { faults, videos: videos.length, sources: sources.length };
}
/**
 * Reads every page and the style sheet of a built site and returns what it counted and every fault: no script, no handler,
 * no style attribute or element, no `src`-like attribute, no `@import`, no `url()` but the two fonts of this site, no
 * protocol-relative address, no `link` but this site's style sheet; every address in the pages, in links and in prose alike, is
 * one of the complete ones of `allowedAddresses(release)` (the resolved release, or none: the before-release build). Task 13j
 * widens it in exactly two places: an `<img>` on the landing page whose `src` is exactly one of the three screenshots (its
 * `srcset` and every other `src` still fault), and one `<meta http-equiv="refresh">`: given a `release` the build must hold
 * exactly one, in the start page's `<head>`, with a delay of 0 and exactly that release's verified installer address; given
 * none it must hold none. Task 13x widens it in one more place, the one player: exactly one `<video>` in the build, in the landing
 * page's stage, and exactly one `<source>`, its direct child, both as `playerFaults` reads them (an allow-list of the attributes,
 * each with its one value; the cover and the video at their versioned addresses, `media` the two 12-hex versions of the source files).
 */
function checkNothingFromElsewhere(dir, { release = null, media = mediaVersions() } = {}) {
  const refresh = release === null ? null : `${GITHUB}/releases/download/${release.tag}/${release.file}`;
  const allowed = allowedAddresses(release);
  const faults = [];
  const counted = { tags: 0, attributes: 0, urls: 0, pages: 0, images: 0, videos: 0, sources: 0, refreshes: 0, paths: [], tokens: [] };
  const posterOk = coverAddress(media.cover);
  const sourceOk = filmAddress(media.film);
  for (const file of PAGES) {
    counted.pages += 1;
    counted.paths.push(pathOf(file));
    const html = read(dir, file);
    const player = playerFaults(file, html, media);
    counted.videos += player.videos;
    counted.sources += player.sources;
    faults.push(...player.faults);
    for (const token of addressTokens(html)) {
      counted.tokens.push(token);
      if (!allowed.words.has(token)) faults.push(`${file}: an address to another site in the text: ${token.slice(0, 140)}`);
    }
    let inHead = false;
    for (const t of tags(html)) {
      if (t.name === "head") inHead = !t.closing;
      if (t.closing) continue;
      counted.tags += 1;
      if (["script", "iframe", "object", "embed", "base", "form", "style", "audio", "track", "frame", "frameset", "applet", "portal", "svg:use"].includes(t.name)) faults.push(`${file}: a <${t.name}>`);
      if (t.name === "img") {
        counted.images += 1;
        if (file !== LANDING) faults.push(`${file}: an <img> outside the landing page`);
        if (!SCREENSHOT_SRCS.includes(t.attrs.src ?? "")) faults.push(`${file}: an <img> whose src is ${JSON.stringify(t.attrs.src ?? null)}, not one of the three screenshots`);
      }
      if (t.name === "meta" && /content-security|set-cookie/i.test(`${t.attrs["http-equiv"] ?? ""}`)) faults.push(`${file}: a meta ${t.attrs["http-equiv"]}`);
      if (t.name === "meta" && /^\s*refresh\s*$/i.test(`${t.attrs["http-equiv"] ?? ""}`)) {
        counted.refreshes += 1;
        if (refresh === null) faults.push(`${file}: a meta refresh where there is no release`);
        else if (file !== START || !inHead || t.attrs.content !== `0;url=${refresh}`) faults.push(`${file}: a meta refresh that is not the start page's, at delay 0, to ${refresh} (${JSON.stringify(t.attrs.content ?? null)}${inHead ? "" : ", outside the head"})`);
      }
      if (t.name === "use" || t.name === "image" || t.name === "foreignobject") faults.push(`${file}: an svg <${t.name}>`);
      if (t.name === "link" && !(t.attrs.rel === "stylesheet" && t.attrs.href === styleHref(dir))) faults.push(`${file}: a <link> other than the site's style sheet: ${JSON.stringify(t.attrs)}`);
      for (const [name, value] of Object.entries(t.attrs)) {
        counted.attributes += 1;
        if (/^on/.test(name)) faults.push(`${file}: an ${name} handler`);
        const widened = (name === "src" && t.name === "img" && SCREENSHOT_SRCS.includes(value)) || (name === "poster" && t.name === "video" && value === posterOk) || (name === "src" && t.name === "source" && value === sourceOk);
        if (["style", "src", "srcset", "poster", "data", "ping", "background", "manifest", "formaction", "action", "xlink:href", "imagesrcset", "integrity"].includes(name) && !widened) faults.push(`${file}: a ${name} attribute on <${t.name}>`);
        if (/url\s*\(/i.test(value) || /^\s*(?:javascript|data|blob|file|ftp|http):/i.test(value) || /^\s*\/\//.test(value)) faults.push(`${file}: ${name}="${value.slice(0, 50)}" on <${t.name}>`);
        if (name === "href") {
          counted.urls += 1;
          const ok = value.startsWith("#") || value.startsWith("/") || (t.name === "a" && allowed.links.has(value));
          if (!ok) faults.push(`${file}: a link to ${value.slice(0, 140)}`);
        }
      }
    }
  }
  if (refresh !== null && counted.refreshes !== 1) faults.push(`the release build holds ${String(counted.refreshes)} meta refreshes, not exactly one`);
  if (counted.videos !== 1) faults.push(`the build holds ${String(counted.videos)} <video> elements, not exactly one`);
  if (counted.sources !== 1) faults.push(`the build holds ${String(counted.sources)} <source> elements, not exactly one`);
  const css = read(dir, "styles.css");
  if (/@import/i.test(css)) faults.push("styles.css: an @import");
  if (/image-set|expression\s*\(|-moz-binding|behavior\s*:/i.test(css)) faults.push("styles.css: an image-set or script-like value");
  if (/\/\/[A-Za-z0-9.-]+\.[a-z]/.test(css)) faults.push("styles.css: an address to another site");
  for (const m of css.matchAll(/url\(\s*([^)]*?)\s*\)/gi)) {
    counted.urls += 1;
    if (!/^["']?\/fonts\/[a-z0-9-]+\.woff2["']?$/.test(m[1])) faults.push(`styles.css: url(${m[1].slice(0, 60)})`);
  }
  for (const m of css.matchAll(/src\s*:[^;}]*/gi)) {
    if (!/^src\s*:\s*url\(["']?\/fonts\/[a-z0-9-]+\.woff2["']?\)\s*format\(["']woff2["']\)\s*$/.test(m[0].trim())) faults.push(`styles.css: a font source other than this site's: ${m[0].slice(0, 80)}`);
  }
  return { counted, faults };
}

/** The installer's one address in the release build: the start page's refresh must point exactly here. */
const INSTALLER_URL = `${GITHUB}/releases/download/${TAG}/${INSTALLER}`;
/** The first made-up release the built pages are made from, as the guard is given it (the tag and file of what the build resolved). */
const FIRST_RELEASE = { tag: TAG, file: INSTALLER };

test("site_loads_nothing_from_elsewhere", async () => {
  const { release, soon } = await built();
  // review finding 8: the guard is given what the build says it built (its state and the verified installer's address from the
  // resolved release), not a constant, and the five paths it visited are pinned in each state
  const { publicUrl } = await lib();
  const expectedPaths = ["/", "/download/", "/download/start/", "/guide/", "/404.html"];
  const refreshOf = (built1) => (built1.result.release === null ? null : publicUrl(built1.result.release.tag, built1.result.release.file));
  assert.equal(refreshOf(release), INSTALLER_URL);
  assert.equal(refreshOf(soon), null);
  assert.deepEqual([release.result.state, soon.result.state], ["release", "soon"]);
  for (const which of [release, soon]) {
    const { counted, faults } = checkNothingFromElsewhere(which.outDir, { release: which.result.release });
    assert.deepEqual(faults, []);
    assert.deepEqual(counted.paths, expectedPaths, `${which.result.state}: the five pages the guard visited`);
    assert.ok(PAGES.every((file) => which.result.files.includes(file)), `${which.result.state}: the build wrote all five pages`);
    assert.equal(counted.pages, 5, "all five pages");
    assert.equal(counted.images, 6, "the landing page's six images: three screens and three close-ups (the opening is the video now)");
    assert.deepEqual([counted.videos, counted.sources], [1, 1], `${which.result.state}: one player, one source`);
    assert.equal(counted.refreshes, refreshOf(which) === null ? 0 : 1);
    assert.ok(counted.tags > 300 && counted.attributes > 300 && counted.urls > 20, `the check looked at too little: ${JSON.stringify(counted)}`);
  }
  // the second resolved release goes through the whole guard with its own address; the first release's address, planted as the
  // refresh's (or given as the expected one), is a fault
  const second = await build(choose(TAG2), fakeGithub(() => {}, { tag: TAG2, bytes: INSTALLER2_BYTES }));
  const secondUrl = refreshOf(second);
  assert.equal(secondUrl, `${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`);
  const onSecond = checkNothingFromElsewhere(second.outDir, { release: second.result.release });
  assert.deepEqual(onSecond.faults, [], "the second release, with its own address");
  assert.deepEqual(onSecond.counted.paths, expectedPaths);
  assert.equal(onSecond.counted.refreshes, 1);
  assert.ok(checkNothingFromElsewhere(second.outDir, { release: FIRST_RELEASE }).faults.some((f) => /a meta refresh that is not the start page's/.test(f)), "the first release's address given for the second build is refused");
  const stale = tempDir();
  cpSync(second.outDir, stale, { recursive: true });
  writeFileSync(join(stale, START), read(stale, START).replace(`content="0;url=${secondUrl}"`, `content="0;url=${INSTALLER_URL}"`));
  assert.ok(checkNothingFromElsewhere(stale, { release: second.result.release }).faults.some((f) => /a meta refresh that is not the start page's/.test(f)), "a stale first-release address planted in the second build's refresh");
  // Task 13j: the two widened places each refuse what they must (every case is run on a copy of the release build, and the
  // same copy unchanged is clean). Each fault is named by what it should be reported as.
  const plantedFaults = (file, edit, options = { release: FIRST_RELEASE }) => {
    const copy = tempDir();
    copyBuilt(release.outDir, copy);
    const before = read(copy, file);
    const after = edit(before);
    assert.notEqual(after, before, `the planted change to ${file} changed nothing`);
    writeFileSync(join(copy, file), after);
    return checkNothingFromElsewhere(copy, options).faults;
  };
  const startPage = read(release.outDir, START);
  const refreshTag = `<meta http-equiv="refresh" content="0;url=${INSTALLER_URL}">`;
  assert.ok(startPage.includes(refreshTag), "the release start page holds the one refresh, as the design writes it");
  const firstImage = /<img [^>]*src="\/img\/item\.png"/.exec(read(release.outDir, LANDING))?.[0];
  assert.ok(firstImage, "the landing page's tour shows item.png");
  const faultCases = [
    ["an img from another site", LANDING, (h) => h.replace(firstImage, firstImage.replace("/img/item.png", "https://example.com/x.png")), /an <img> whose src|another site/],
    ["an img of another file of this site", LANDING, (h) => h.replace(firstImage, firstImage.replace("/img/item.png", "/img/other.png")), /an <img> whose src is "\/img\/other\.png"/],
    ["an img that is a data: address", LANDING, (h) => h.replace(firstImage, firstImage.replace("/img/item.png", "data:image/png;base64,AAAA")), /an <img> whose src|data:/],
    ["the old opening picture, which no page shows now", LANDING, (h) => h.replace(firstImage, firstImage.replace("/img/item.png", "/img/vault.png")), /an <img> whose src is "\/img\/vault\.png", not one of the three screenshots/],
    ["an img with a srcset", LANDING, (h) => h.replace(firstImage, `${firstImage} srcset="/img/item.png 2x"`), /srcset attribute/],
    ["an img outside the landing page", DOWNLOAD, (h) => h.replace("</main>", '<img src="/img/item.png" alt="" width="1280" height="800"></main>'), /an <img> outside the landing page/],
    ["an img on the start page", START, (h) => h.replace("</main>", '<img src="/img/item.png" alt="" width="1280" height="800"></main>'), /an <img> outside the landing page/],
    ["a link to another profile", LANDING, (h) => h.replace(`href="${PROFILE}"`, 'href="https://github.com/someoneelse"'), /a link to https:\/\/github\.com\/someoneelse|another site/],
    ["a link to a lookalike of the profile", LANDING, (h) => h.replace(`href="${PROFILE}"`, `href="${PROFILE}x"`), /a link to|another site/],
    ["a wrong refresh address", START, (h) => h.replace(refreshTag, refreshTag.replace(INSTALLER_URL, `${GITHUB}/releases/download/${TAG}/Petalock_9.9.9_x64-setup.exe`)), /a meta refresh that is not the start page's/],
    ["a refresh with a delay", START, (h) => h.replace(refreshTag, refreshTag.replace('content="0;', 'content="3;')), /a meta refresh that is not the start page's/],
    ["a refresh to another site", START, (h) => h.replace(refreshTag, refreshTag.replace(INSTALLER_URL, "https://example.invalid/x.exe")), /a meta refresh that is not|another site/],
    ["a second refresh", START, (h) => h.replace(refreshTag, `${refreshTag}\n${refreshTag}`), /2 meta refreshes, not exactly one/],
    ["a refresh on another page", DOWNLOAD, (h) => h.replace("</head>", `${refreshTag}\n</head>`), /a meta refresh that is not the start page's/],
    ["a refresh on the landing page", LANDING, (h) => h.replace("</head>", `${refreshTag}\n</head>`), /a meta refresh that is not the start page's|2 meta refreshes/],
    // review finding 7: complete addresses, not the repository as a prefix: a wrong anchor in a link, a wrong anchor and a
    // path of the repository in prose, and a link under the repository that is none of the allowed pages
    ["a SECURITY.md link with an anchor outside the five", LANDING, (h) => h.replace(securityLink("honest-limits"), securityLink("honest-limits-2")), /a link to .*honest-limits-2/],
    ["a longer anchor (no prefix match)", LANDING, (h) => h.replace(securityLink("honest-limits"), `${securityLink("honest-limits")}x`), /a link to .*honest-limitsx/],
    ["a wrong SECURITY.md address in prose", DOWNLOAD, (h) => h.replace("</main>", `<p>See ${securityLink("no-such-section")} for more.</p></main>`), /an address to another site in the text/],
    ["a link to an issue of the repository", LANDING, (h) => h.replace(`href="${GITHUB}"`, `href="${GITHUB}/issues/1"`), /a link to .*issues\/1/],
    ["a refresh in the start page's body", START, (h) => h.replace(refreshTag, "").replace("</main>", `${refreshTag}</main>`), /outside the head/],
    ["no refresh in the release build", START, (h) => h.replace(refreshTag, ""), /0 meta refreshes, not exactly one/],
  ];
  for (const [what, file, edit, want] of faultCases) {
    const faults = plantedFaults(file, edit);
    assert.ok(faults.some((f) => want.test(f)), `${what}: not caught as expected: ${JSON.stringify(faults)}`);
  }
  // Task 13x: the one player. Each case plants one fault, alone, in an otherwise valid build, in both states, and the same build
  // unchanged is clean (so a fault found is the planted one). The cover's and the video's versions are worked out from the
  // source files, so a stale `?v=` is any other twelve digits.
  {
    const states = [["release", release], ["soon", soon]];
    const plantedOn = (where, file, edit) => {
      const copy = tempDir();
      copyBuilt(where.outDir, copy);
      const before = read(copy, file);
      const after = edit(before);
      assert.notEqual(after, before, `the planted change to ${file} changed nothing`);
      writeFileSync(join(copy, file), after);
      return checkNothingFromElsewhere(copy, { release: where.result.release });
    };
    for (const [state, where] of states) {
      const clean = plantedOn(where, LANDING, (h) => `${h}\n`);
      assert.deepEqual(clean.faults, [], `${state}: the unchanged build is clean`);
      assert.deepEqual([clean.counted.videos, clean.counted.sources, clean.counted.images], [1, 1, 6], `${state}: the check counted the one player and six images`);
    }
    const STALE = "000000000000";
    const sourceOf = (h) => /<source [^>]*>/.exec(h)[0];
    const playerOf = (h) => /<video [^>]*>[\s\S]*?<\/video>/.exec(h)[0];
    const playerCases = [
      ["a src on the video (the same address: same-origin)", LANDING, (h) => h.replace("<video ", `<video src="${filmAddress()}" `), /the <video> has a src attribute/],
      ["a wrong poster", LANDING, (h) => h.replace(coverAddress(), `/media/other.jpg?v=${mediaVersions().cover}`), /the <video>'s poster is/],
      ["an external poster", LANDING, (h) => h.replace(coverAddress(), "https://example.invalid/cover.jpg"), /the <video>'s poster is/],
      ["a stale ?v= on the poster", LANDING, (h) => h.replace(coverAddress(), coverAddress(STALE)), /the <video>'s poster is/],
      ["a wrong source", LANDING, (h) => h.replace(filmAddress(), `/media/other.mp4?v=${mediaVersions().film}`), /the <source>'s src is/],
      ["an external source", LANDING, (h) => h.replace(filmAddress(), "https://example.invalid/film.mp4"), /the <source>'s src is/],
      ["a stale ?v= on the source", LANDING, (h) => h.replace(filmAddress(), filmAddress(STALE)), /the <source>'s src is/],
      ["no controls", LANDING, (h) => h.replace(" controls", ""), /the <video> has no controls attribute/],
      ["controls=\"false\" (a browser still shows them)", LANDING, (h) => h.replace(" controls", ' controls="false"'), /the <video>'s controls is/],
      ...["autoplay", "loop", "muted"].flatMap((name) => [
        [`${name}`, LANDING, (h) => h.replace("<video ", `<video ${name} `), new RegExp(`the <video> has a ${name} attribute`)],
        [`${name}="false" (a browser still sets it)`, LANDING, (h) => h.replace("<video ", `<video ${name}="false" `), new RegExp(`the <video> has a ${name} attribute`)],
        [`${name.toUpperCase()} in capitals`, LANDING, (h) => h.replace("<video ", `<video ${name.toUpperCase()} `), new RegExp(`the <video> has a ${name} attribute`)],
      ]),
      ["no preload", LANDING, (h) => h.replace(' preload="none"', ""), /the <video> has no preload attribute/],
      ["preload=auto", LANDING, (h) => h.replace('preload="none"', 'preload="auto"'), /the <video>'s preload is "auto"/],
      ["preload=metadata", LANDING, (h) => h.replace('preload="none"', 'preload="metadata"'), /the <video>'s preload is "metadata"/],
      ["an empty preload (a browser reads it as auto)", LANDING, (h) => h.replace('preload="none"', 'preload=""'), /the <video>'s preload is ""/],
      ["a wrong type", LANDING, (h) => h.replace('type="video/mp4"', 'type="video/webm"'), /the <source>'s type is/],
      ["a second source", LANDING, (h) => h.replace(sourceOf(h), `${sourceOf(h)}${sourceOf(h)}`), /2 <source> elements, not exactly one/],
      ["a source outside a video", LANDING, (h) => h.replace(sourceOf(h), "").replace("</video>", `</video>${sourceOf(h)}`), /a <source> that is not a direct child of a <video>/],
      ["fallback text inside the video", LANDING, (h) => h.replace("</video>", "Your browser cannot play this.</video>"), /holds something besides its one <source>/],
      ["a second video", LANDING, (h) => h.replace(playerOf(h), `${playerOf(h)}${playerOf(h)}`), /2 <video> elements, not exactly one/],
      ["the player outside the stage", LANDING, (h) => h.replace(playerOf(h), "").replace('<div class="wrap tour">', `<div class="wrap tour">${playerOf(h)}`), /outside the landing page's stage/],
      ...[["audio", '<audio controls></audio>'], ["track", '<track kind="captions">'], ["embed", "<embed>"], ["object", "<object></object>"], ["iframe", "<iframe></iframe>"]].map(([name, markup]) => [`a <${name}>`, LANDING, (h) => h.replace("</main>", `${markup}</main>`), new RegExp(`${LANDING}: a <${name}>`)]),
      ["a <track> inside the video", LANDING, (h) => h.replace(sourceOf(h), `${sourceOf(h)}<track kind="captions">`), /a <track>/],
    ];
    let planted = 0;
    for (const [state, where] of states) {
      for (const [what, file, edit, want] of playerCases) {
        const { faults } = plantedOn(where, file, edit);
        assert.ok(faults.some((f) => want.test(f)), `${state}: ${what}: not caught as expected: ${JSON.stringify(faults)}`);
        planted += 1;
      }
      // the one valid player moved to the guide
      const copy = tempDir();
      copyBuilt(where.outDir, copy);
      const player = playerOf(read(copy, LANDING));
      writeFileSync(join(copy, LANDING), read(copy, LANDING).replace(player, ""));
      writeFileSync(join(copy, "guide/index.html"), read(copy, "guide/index.html").replace("</main>", `${player}</main>`));
      const moved = checkNothingFromElsewhere(copy, { release: where.result.release }).faults;
      assert.ok(moved.some((f) => /^guide\/index\.html: a <video> outside the landing page's stage/.test(f)), `${state}: the player moved to the guide: ${JSON.stringify(moved)}`);
      planted += 1;
    }
    assert.equal(planted, 2 * (playerCases.length + 1), "every planted fault ran in both states");
    assert.ok(planted >= 70, `only ${String(planted)} planted faults were run`);
  }
  // the guard as it was accepted every address under the repository: those four planted addresses all passed it
  const prefixOnly = (url) => url === PROFILE || url === GITHUB || url.startsWith(`${GITHUB}/`);
  for (const url of [securityLink("honest-limits-2"), `${securityLink("honest-limits")}x`, `${GITHUB}/issues/1`]) assert.equal(prefixOnly(url), true, `the old rule accepted ${url}`);
  for (const url of [securityLink("honest-limits"), securityLink("how-this-is-checked"), GITHUB, PROFILE, `${GITHUB}/releases`, INSTALLER_URL, `${GITHUB}/releases/tag/${TAG}`, `${GITHUB}/blob/main/SECURITY.md`]) assert.equal(linkAllowed(url, FIRST_RELEASE), true, `the new rule keeps ${url}`);
  for (const url of [securityLink("honest-limits-2"), `${securityLink("honest-limits")}x`, `${GITHUB}/issues/1`, `${GITHUB}/`, `${PROFILE}/`, `${GITHUB}/releases/download/${TAG}/other.exe`, IDENTITY, `${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`, `${GITHUB}/releases/tag/${TAG2}`, `${GITHUB}/releases/download/${TAG}/Petalock_9.9.9_x64-setup.exe`]) assert.equal(linkAllowed(url, FIRST_RELEASE), false, `the new rule refuses ${url}`);
  assert.equal(linkAllowed(INSTALLER_URL, null), false, "before the first release no installer address is allowed at all");
  // review finding 1: the reader must see the instruction a browser gets. Two attributes of one name (a browser keeps the first),
  // and a character reference in a navigation attribute (a browser decodes it first) must not hide a refresh from the guard.
  const legacyRefreshes = (html) => [...html.matchAll(/<meta\s+http-equiv="([^"]*)"/gi)].filter((m) => /^\s*refresh\s*$/i.test(m[1])).length;
  const encodedSecond = (h) => h.replace(refreshTag, `${refreshTag}\n<meta http-equiv="re&#102;resh" content="0;url=${INSTALLER_URL}">`);
  assert.equal(legacyRefreshes(encodedSecond(startPage)), 1, "the reader as it was (the text as written) counts one refresh: the encoded second one evades it");
  assert.ok(plantedFaults(START, encodedSecond).some((f) => /2 meta refreshes, not exactly one/.test(f)), "a second refresh written with a character reference is counted");
  assert.ok(plantedFaults(START, (h) => h.replace(refreshTag, '<meta http-equiv="&#x72;efresh" content="0;url=https://example.invalid/x">')).length >= 1, "a hex reference in http-equiv");
  assert.deepEqual(plantedFaults(START, (h) => h.replace(refreshTag, refreshTag.replace('content="0;', 'content="0&#59;'))), [], "the same instruction written with a reference for the semicolon is the same instruction");
  assert.throws(() => plantedFaults(START, (h) => h.replace(refreshTag, `<meta http-equiv="refresh" content="0;url=${INSTALLER_URL}" content="0;url=https://example.invalid/x">`)), /duplicate attribute "content"/, "two content attributes (a browser keeps the first)");
  assert.throws(() => plantedFaults(START, (h) => h.replace(refreshTag, `<meta http-equiv="refresh" http-equiv="x" content="0;url=${INSTALLER_URL}">`)), /duplicate attribute "http-equiv"/);
  assert.throws(() => plantedFaults(LANDING, (h) => h.replace(`href="${PROFILE}"`, `href="${PROFILE}" href="https://example.invalid/"`)), /duplicate attribute "href"/);
  assert.throws(() => plantedFaults(START, (h) => h.replace(refreshTag, refreshTag.replace('content="0;url=', 'content="0;url=&colon;//'))), /character reference this reader cannot decode/, "a named reference the reader does not know is refused, not guessed");
  assert.equal(decode("&#38;lt;"), "&lt;", "decoded once, not twice");
  // no change at all is clean; the same refresh in the before-release build is a fault (none is allowed there)
  assert.deepEqual(plantedFaults(LANDING, (h) => `${h}\n`), []);
  const soonFaults = (() => {
    const copy = tempDir();
    cpSync(soon.outDir, copy, { recursive: true });
    writeFileSync(join(copy, START), read(copy, START).replace("</head>", `${refreshTag}\n</head>`));
    return checkNothingFromElsewhere(copy, { release: null }).faults;
  })();
  assert.ok(soonFaults.some((f) => /where there is no release/.test(f)), JSON.stringify(soonFaults));
  // the check fires on a planted fault: an outside font in the style sheet, then an outside script and an inline style
  const planted = tempDir();
  cpSync(release.outDir, planted, { recursive: true });
  const css = read(planted, "styles.css");
  const fonts = css.match(/src\s*:\s*url\(["']?\/fonts\/[^)]*\)/g);
  assert.ok(fonts && fonts.length >= 2, "the style sheet loads the two fonts");
  writeFileSync(join(planted, "styles.css"), css.replace(fonts[0], 'src:url("https://fonts.example.invalid/geist.woff2")'));
  const first = checkNothingFromElsewhere(planted, { release: FIRST_RELEASE });
  assert.ok(first.faults.length >= 1 && first.faults.some((f) => /fonts\.example\.invalid|font source|another site/.test(f)), `the outside font was not caught: ${JSON.stringify(first.faults)}`);
  writeFileSync(join(planted, "styles.css"), css);
  assert.deepEqual(checkNothingFromElsewhere(planted, { release: FIRST_RELEASE }).faults, [], "undoing the fault is clean again");
  const page = read(planted, DOWNLOAD);
  // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- a planted fault in a temporary copy, which the check must catch
  writeFileSync(join(planted, DOWNLOAD), page.replace("</body>", '<script src="https://x.example.invalid/a.js"></script><p style="color:red">x</p></body>'));
  const withScript = checkNothingFromElsewhere(planted, { release: FIRST_RELEASE });
  assert.ok(withScript.faults.some((f) => /<script>/.test(f)) && withScript.faults.some((f) => /style attribute/.test(f)) && withScript.faults.some((f) => /src attribute/.test(f)), JSON.stringify(withScript.faults));
  // the picture and the band are drawn in the page, not fetched
  assert.ok(counted_svg(read(release.outDir, DOWNLOAD)) >= 3, "the download page draws its picture, its band and two marks inline");
});

/** The address every page must use for the style sheet: its content's version, so a changed sheet is never served from an old copy. */
const styleHref = (dir) => `/styles.css?v=${sha256(readFileSync(join(dir, "styles.css"))).slice(0, 12)}`;

/** The style sheet `<link>` addresses of a built page. */
function styleLinks(html) {
  return tags(html).filter((t) => t.name === "link" && !t.closing).map((t) => t.attrs.href);
}

test("the_style_sheet_address_names_its_content", async () => {
  // Cloudflare Pages lets browsers keep styles.css for 4 hours: a page whose styles changed must name a new address, or a
  // visitor from the last 4 hours gets the new page with the old styles (seen live after PR 27).
  const { release, soon } = await built();
  for (const which of [release, soon]) {
    const want = styleHref(which.outDir);
    assert.match(want, /^\/styles\.css\?v=[0-9a-f]{12}$/);
    for (const page of PAGES) assert.deepEqual(styleLinks(read(which.outDir, page)), [want], `${page}: one style sheet, at ${want}`);
    assert.deepEqual(checkNothingFromElsewhere(which.outDir, { release: which === release ? FIRST_RELEASE : null }).faults, []);
  }
  // a changed style sheet changes every page's address
  const { buildSite } = await lib();
  const where = siteWith(choose(TAG));
  appendCss(where.siteDir, "/* MU a changed sheet */");
  await buildSite({ siteDir: where.siteDir, outDir: where.outDir, fetch: fakeGithub().fetch });
  const changed = styleHref(where.outDir);
  assert.notEqual(changed, styleHref(release.outDir), "a changed style sheet has a new address");
  for (const page of PAGES) assert.deepEqual(styleLinks(read(where.outDir, page)), [changed], `${page}: the changed sheet's address`);
  // planted: a page left on the plain address, then on a stale version, fails the guard
  for (const stale of ["/styles.css", styleHref(release.outDir)]) {
    const planted = tempDir();
    cpSync(where.outDir, planted, { recursive: true });
    writeFileSync(join(planted, "guide/index.html"), read(planted, "guide/index.html").replace(changed, stale));
    const { faults } = checkNothingFromElsewhere(planted, { release: FIRST_RELEASE });
    assert.ok(faults.some((f) => f.startsWith("guide/index.html: a <link> other than the site's style sheet")), `${stale} was not caught: ${JSON.stringify(faults)}`);
  }
});

/** How many inline `<svg>` a page has. */
function counted_svg(html) {
  return tags(html).filter((t) => t.name === "svg" && !t.closing).length;
}

test("site_headers_are_exact", async () => {
  const { release } = await built();
  const rules = parseHeaders(read(SITE, "_headers"));
  assert.deepEqual(rules, [
    {
      path: "/*",
      headers: [
        ["Content-Security-Policy", "default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"],
        ["Strict-Transport-Security", "max-age=31536000"],
        ["X-Content-Type-Options", "nosniff"],
        ["Referrer-Policy", "no-referrer"],
      ],
    },
  ]);
  assert.equal(read(release.outDir, "_headers"), read(SITE, "_headers"), "the build ships the file as it is");
  // a changed value, an added header and a second rule each break the equality the test above relies on; so does each way the
  // policy could be changed beside the one allowed (Task 13x: `media-src 'self'`, nothing else): the old policy without it, the
  // media source widened or put somewhere else, and another source added
  const policy = rules[0].headers[0][1];
  assert.ok(policy.includes("img-src 'self'; media-src 'self'; font-src 'self'"), "the media source sits between the image source and the font source");
  const withPolicy = (changed) => read(SITE, "_headers").replace(policy, changed);
  for (const text of [
    read(SITE, "_headers").replace("max-age=31536000", "max-age=31536001"),
    `${read(SITE, "_headers")}  X-Frame-Options: DENY\n`,
    `${read(SITE, "_headers")}/guide/*\n  Cache-Control: no-store\n`,
    withPolicy(policy.replace("media-src 'self'; ", "")),
    withPolicy(policy.replace("media-src 'self'", "media-src 'self' https:")),
    withPolicy(policy.replace("media-src 'self'", "media-src *")),
    withPolicy(policy.replace("media-src 'self'", "media-src 'self' blob:")),
    withPolicy(policy.replace("default-src 'none'", "default-src 'self'")),
    withPolicy(`${policy}; connect-src 'self'`),
    withPolicy(policy.replace("img-src 'self'", "img-src 'self' data:")),
  ]) {
    assert.notDeepEqual(parseHeaders(text), rules);
  }
  assert.deepEqual(parseHeaders(withPolicy(policy)), rules, "no change at all is the same rules");
});

// ---------------------------------------------------------------------------------------------------------------------
// The words

/**
 * The approved paragraphs of the download page's "Open it" step, written once (Task 13l): a visitor's reading of them (white space
 * collapsed, quotes straight, which the comparisons apply to the page as well). The words of the download page (WORDS.common), the
 * start page's "Before you open it" (with the one permitted change below) and the stop rule (STOP_RULE) are all taken from this.
 */
const APPROVED_OPEN_STEP = [
  "Because the file is unsigned and new, you may see warnings. The exact words may differ on your PC.",
  "Stop and delete the file if your browser or a security product says it found malware or a virus, or if Windows asks for administrator permission in any form (a password or a Yes/No prompt): setup never needs it.",
  "Your browser may say the file isn't commonly downloaded. Choose to keep it, and only for that notice.",
  `Windows may show "Windows protected your PC", saying it prevented an unrecognized app from starting. If any check you ran on this file failed, don't run it: delete it. Otherwise, if the file came from this site or Petalock's GitHub releases, or it printed True in step 2, choose More info, then Run anyway, for that screen only.`,
  "These notices mean Windows doesn't know the file yet, not that it found something wrong. A fake copy can show the same notices, so get Petalock only from this site or its GitHub releases.",
  "If Smart App Control is on, Windows may block Petalock with no Run anyway option. This preview can't run on that PC until Petalock is signed; we don't suggest turning Smart App Control off for it.",
];
/** The stop rule: the step's second paragraph, which the guide, the README and SECURITY.md carry word for word. */
const STOP_RULE = APPROVED_OPEN_STEP[1];

const WORDS = {
  common: [
    "Early preview · Unsigned and not independently audited.",
    "Your secrets, in print only you can read.",
    "A password manager and file vault for Windows. Your vaults stay on your PC, encrypted.",
    // amendment 2026-11-28: "may warn you", and the link asks which warnings mean stop (to step 3)
    "Made by Ariel Maningas. It’s unsigned, so your browser and Windows may warn you. Which warnings mean stop?",
    "Windows 11, 64-bit",
    "An early preview, said plainly",
    "Unsigned Petalock has no code-signing certificate yet, so Windows can't tell who made the file. Your browser and Windows may warn you before it runs.",
    // Task 13j: "yet" suggested an audit is coming; SECURITY.md and the landing page say none is planned
    "Not independently audited No outside security firm has checked Petalock's code, and none is planned. The code is public, so anyone can read it.",
    "Three steps to install",
    "Get Petalock only from petalock.arielmaningas.com or github.com/sumguywhowantstobuild/petalock.",
    "Setup needs the internet only if your PC lacks Microsoft Edge WebView2, which Windows 11 includes: setup then gets it from Microsoft. Petalock has no online features: it sends nothing about you or your vaults anywhere.",
    // the check is optional: skip it for a file from an official place, download again or check a copy from anywhere else
    "Check the file matches (optional) About a minute. If you downloaded it from petalock.arielmaningas.com or Petalock’s GitHub releases, you can skip this. Got it anywhere else? The simplest is to download it again from this page; to use that copy anyway, check it first (for another version, against that release’s fingerprint on GitHub, as the guide shows). Open PowerShell and paste this line (click in the box, press Ctrl+A, then Ctrl+C):",
    "PowerShell line to check the file",
    // correction 3: a path typed once, as data, instead of an edited string
    "If you saved it somewhere else, or your browser renamed it (for example with “(1)” at the end), use these two lines instead. Paste both, then type or paste the file’s full path when PowerShell asks, without quotation marks.",
    "PowerShell lines for a file saved elsewhere or renamed",
    "It should print True, which means the file matches the fingerprint published for this version.",
    "If it prints False, stop. Don't open the file: delete it and download it again from this page.",
    "See the fingerprint",
    // step 3 in the amendment's order: the stop rule right after the opening line, then the browser notice, then SmartScreen
    `Open it ${APPROVED_OPEN_STEP[0]}`,
    // correction 2: any form of administrator permission (the stop rule, the step's second paragraph)
    ...APPROVED_OPEN_STEP.slice(1),
    "What happens to your vaults",
    "Installing Petalock goes into your own user folder; no administrator needed. It makes no vault until you create one.",
    "Updating Install the new version over the old one. Your vaults, settings and “start with Windows” stay as they are. Petalock doesn’t update itself or tell you about new versions: check this page or the releases list.",
    "Uninstalling Removes the program and its temporary copies of opened files. Your vaults are never deleted, and nor are Petalock’s settings and list of vaults; the guide shows how to remove those too.",
    "Going back Older versions stay on the releases list. Setup lets you install one over a newer version, but going back hasn’t been tested: an older version may not open vaults or settings a newer one has changed, so keep a tested backup before you try. If a release is withdrawn, this page goes back to the last good one and the withdrawn release’s notes say why.",
    "Deleting a vault on purpose Petalock can't delete a vault for you yet. First note the vault's exact folder (in Petalock, choose Show in File Explorer). If you might want the vault back, make sure you have a tested backup you can restore. Then remove it from the list in Petalock, then delete that folder in File Explorer. Step by step in the guide.",
    "What you need Windows 11, 64-bit. Windows 10 (64-bit) should work but hasn't been tested. Setup needs the internet only if your PC lacks Microsoft Edge WebView2, which Windows 11 includes: setup then gets it from Microsoft. Petalock has no online features: it sends nothing about you or your vaults anywhere.",
    "No code signature (Authenticode or PGP), no package managers and no automatic updates in this preview: the optional check in step 2 shows a file matches the one published (the guide also shows GitHub’s build record, which shows the workflow that built it).",
    "Release notes · Older versions · Source code · Security policy",
    "Petalock is free and open source (MIT). Made by Ariel Maningas.",
  ],
  release: (v) => [
    "Download for Windows",
    `Version ${v.version} · ${v.size} · ${v.date} · Release notes`,
    `Download Version ${v.version} · ${v.size} · ${v.date}. Get Petalock only from`,
    `(Get-FileHash -LiteralPath "$HOME\\Downloads\\${INSTALLER}").Hash -eq "${v.fingerprint.toUpperCase()}"`,
    `$f = Read-Host "Full path of the downloaded file" (Get-FileHash -LiteralPath $f).Hash -eq "${v.fingerprint.toUpperCase()}"`,
  ],
  soon: [
    "Coming soon",
    "The first preview isn't out yet.",
    "The fingerprint appears here with the first release.",
    `(Get-FileHash -LiteralPath "$HOME\\Downloads\\Petalock_<version>_x64-setup.exe").Hash -eq "<fingerprint>"`,
    `$f = Read-Host "Full path of the downloaded file" (Get-FileHash -LiteralPath $f).Hash -eq "<fingerprint>"`,
  ],
  guide: [
    "Guide",
    // finding 8: before the install instructions, in both states
    // Task 13j: the stop sentence is gone and the audit fact says no audit is planned
    "Petalock is an early preview: it is unsigned and has not been independently audited. No independent audit is planned.",
    "Get Petalock only from petalock.arielmaningas.com or github.com/sumguywhowantstobuild/petalock.",
    "Windows 11, 64-bit is the only tested setup. Windows 10 (64-bit) should work but hasn't been tested.",
    "If GitHub shows an error instead of downloading, go back and use the download page.",
    // amendment 2026-11-28: the install line, and the check's new first paragraph and meaning of True
    "Get the installer from the download page and open it. Checking its fingerprint first is optional (the next section).",
    "Optional. If you downloaded the file from petalock.arielmaningas.com or Petalock’s GitHub releases, you can skip this. For a copy from anywhere else, the simplest is to download it again from the download page; to use that copy anyway, check it first: for the version the download page offers, with the lines below; for any other version, against that release’s own fingerprint (Going back, below).",
    "Every release lists the file's fingerprint. Paste the PowerShell line from the download page; it prints True when the file matches the fingerprint published for that version. GitHub’s build record (below) is the separate check of which workflow built it.",
    // correction 3
    "If you saved the file somewhere other than Downloads, or your browser renamed it, use these two lines instead. Paste both, then type or paste the file’s full path when PowerShell asks, without quotation marks.",
    "If it prints False, stop and delete the file.",
    "For a file saved elsewhere or renamed, run this in the same PowerShell window right after the two lines above, so it checks the same file:",
    // finding 5, corrections 7 and 8
    "First note the vault's exact folder (in Petalock, choose Show in File Explorer). If you might want the vault back, make sure you have a tested backup you can restore. Then remove the vault from Petalock's list, then delete that folder in File Explorer. It usually goes to the Recycle Bin; a very large folder or some drives delete it for good, so if Windows says it will delete it permanently and you didn't expect that, cancel. If the deleted folder appears in the Recycle Bin, you can select that entry only and delete it permanently.",
    // Task 13k: after an export, only that file leaves the Recycle Bin; the bin is never emptied
    "When you are done with the file, delete it, then select it in the Recycle Bin and delete it permanently.",
    "release workflow on main",
    "if it reports anything else or fails, stop and delete the file",
    "No administrator password",
    "your own user folder",
    "quit it from its icon by the clock",
    "Retry and Cancel",
    "it never closes Petalock itself",
    // finding 4, on the guide
    "An unsigned, new file may get warnings from your browser and from Windows. They mean Windows doesn't know the file yet, not that it found something wrong; the exact words may differ on your PC. A matching fingerprint shows the file matches the one we published. It does not mean no security product will object to it.",
    // the stop rule is second, before the browser notice and Run anyway
    STOP_RULE,
    "Your browser may say the file isn't commonly downloaded: choose to keep it, and only for that notice. Windows may show “Windows protected your PC”, saying it prevented an unrecognized app from starting. If any check you ran on this file failed, don’t run it: delete it. Otherwise, if the file came from the download page or Petalock’s GitHub releases, or it printed True in the check above, choose More info, then Run anyway, for that screen only.",
    "Smart App Control",
    "This preview can’t run on that PC until Petalock is signed",
    // finding 18
    "only when Microsoft Edge WebView2 is missing, to get it from Microsoft",
    "Microsoft installs a shared WebView2 Runtime that other apps use too; Petalock’s uninstall leaves it installed.",
    "If setup’s download fails, install Microsoft’s official “Evergreen Standalone” WebView2 Runtime from Microsoft’s website, then run setup again.",
    "What the WebView2 installer itself changes on the PC is Microsoft’s, not Petalock’s.",
    "Your vaults, settings and “start with Windows” stay as they are.",
    "Petalock doesn’t update itself",
    "Settings",
    "the program and the temporary copies of opened files go; your vaults stay",
    // finding 17
    "If the uninstaller says some opened copies of your files are still in use or could not be removed, close whatever holds them, then choose Retry. Cancel stops there and leaves Petalock installed. Some copies may already have been removed by then.",
    "Delete the application data",
    // finding 3, correction 1: the two prerequisites come before the uninstall steps; the deletion stays after
    "Before you uninstall, note where your vaults are: new vaults go in %USERPROFILE%\\Petalock Vaults\\, and a vault you made somewhere else stays there. Finish any restore that is in progress, because you need Petalock for both.",
    "Optionally, once the uninstall has finished, you can also remove Petalock’s own records by deleting the folder %LOCALAPPDATA%\\Petalock: it holds the settings, the list of vaults and the restore and output records, never the vaults.",
    "If the deleted folder appears in the Recycle Bin, you can select that entry only and delete it permanently",
    // finding 6
    "Older versions stay on the releases list. Each release lists its own installer and its own fingerprint. Checking an older version you downloaded from Petalock’s GitHub releases is optional. A copy from anywhere else must match that release’s own fingerprint (the .sha256 file on its page) before you open it, never a checksum that came with the copy; compare the exact file you will open with it, not with this page's",
    "going back hasn’t been tested",
    "Restart your PC and try again.",
    "icon by the clock",
    "Microsoft Edge WebView2 Runtime is installed",
    "Your vaults stay safe in their folders",
  ],
  // what only a release state or the Coming soon state says in the guide (findings 6, 7, 9)
  guideRelease: (v) => [
    `PowerShell line to check the file, for version ${v.version}`,
    `the PowerShell line above is for version ${v.version} only`,
    `(Get-FileHash -LiteralPath "$HOME\\Downloads\\${INSTALLER}").Hash -eq "${v.fingerprint.toUpperCase()}"`,
    `PowerShell lines for a file saved elsewhere or renamed, for version ${v.version}`,
    `$f = Read-Host "Full path of the downloaded file" (Get-FileHash -LiteralPath $f).Hash -eq "${v.fingerprint.toUpperCase()}"`,
    `gh attestation verify "$HOME\\Downloads\\${INSTALLER}" --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`,
    `gh attestation verify $f --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`,
  ],
  guideSoon: [
    "PowerShell line to check the file, for the first release",
    "the PowerShell line above is for the first release only",
    `(Get-FileHash -LiteralPath "$HOME\\Downloads\\Petalock_<version>_x64-setup.exe").Hash -eq "<fingerprint>"`,
    "PowerShell lines for a file saved elsewhere or renamed, for the first release",
    `$f = Read-Host "Full path of the downloaded file" (Get-FileHash -LiteralPath $f).Hash -eq "<fingerprint>"`,
    `gh attestation verify "$HOME\\Downloads\\Petalock_<version>_x64-setup.exe" --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`,
    `gh attestation verify $f --repo ${REPO} --cert-identity "${IDENTITY}" --source-ref refs/heads/main`,
  ],
  notFound: [
    "404 · Page not found",
    "This page isn't here.",
    "The address may be mistyped, or the page has moved. Download Petalock only from this site or its GitHub releases.",
    "Go to the download page",
    "Read the guide",
  ],
};

/** The pinned words that a page does not hold (each compared as the design says), and how many were looked for. */
function missingWords(html, expected) {
  const text = visibleText(html);
  return { looked: expected.length, missing: expected.filter((words) => !text.includes(norm(words))) };
}

const releaseFacts = () => {
  const size = `${(Math.round(INSTALLER_BYTES.length / 100_000) / 10).toFixed(1)} MB`;
  return { version: VERSION, size, date: "8 December 2026", fingerprint: sha256(INSTALLER_BYTES) };
};

/** What is wrong with the opening's link and the two step ids of a download page: `[]` when the link and both ids are right. */
function openingProblems(html) {
  const problems = [];
  const hrefs = tags(html).filter((t) => t.name === "a").map((t) => t.attrs.href);
  if (!hrefs.includes("#open")) problems.push("nothing links to step 3");
  const stepIds = idsOf(html).filter((id) => id === "check" || id === "open");
  if (JSON.stringify(stepIds) !== JSON.stringify(["check", "open"])) problems.push("step 2 keeps #check and step 3 has #open");
  const link = /<a href="([^"]*)">([^<]*)<\/a>/.exec(html.split('<p class="made">')[1] ?? "");
  if (link?.[1] !== "#open" || norm(decode(link?.[2] ?? "")) !== "Which warnings mean stop?") problems.push(`the opening's link is ${String(link?.[1])} "${norm(decode(link?.[2] ?? ""))}"`);
  return problems;
}

test("pages_say_what_the_design_says", async () => {
  const { release, soon } = await built();
  const facts = releaseFacts();
  const downloadRelease = read(release.outDir, DOWNLOAD);
  const downloadSoon = read(soon.outDir, DOWNLOAD);
  const guide = read(release.outDir, "guide/index.html");
  const guideSoon = read(soon.outDir, "guide/index.html");
  const notFound = read(release.outDir, "404.html");
  const checks = [
    [downloadRelease, [...WORDS.common, ...WORDS.release(facts)]],
    [downloadSoon, [...WORDS.common, ...WORDS.soon]],
    [guide, [...WORDS.guide, ...WORDS.guideRelease(facts)]],
    [guideSoon, [...WORDS.guide, ...WORDS.guideSoon]],
    [notFound, WORDS.notFound],
  ];
  let looked = 0;
  for (const [html, words] of checks) {
    const result = missingWords(html, words);
    assert.deepEqual(result.missing, [], "words of the design that the page does not carry");
    looked += result.looked;
  }
  assert.ok(looked >= 100, `only ${String(looked)} phrases were compared`);
  // the order of the warnings' instructions is part of the words (amendment 2026-11-28): the stop rule comes before the
  // browser notice and Run anyway, so it is read before the action it guards
  const inOrder = (html, phrases, where) => {
    const text = visibleText(html);
    let at = -1;
    for (const p of phrases) {
      const found = text.indexOf(norm(p), at + 1);
      assert.ok(found > at, `${where}: "${p}" is missing or out of order`);
      at = found;
    }
  };
  const warningOrder = ["Because the file is unsigned and new, you may see warnings", "Stop and delete the file if your browser or a security product", "Choose to keep it, and only for that notice", "Windows may show “Windows protected your PC”", "If any check you ran on this file failed, don’t run it: delete it", "Otherwise, if the file came from this site", "choose More info, then Run anyway, for that screen only", "These notices mean Windows doesn't know the file yet", "If Smart App Control is on"];
  inOrder(downloadRelease, warningOrder, "download");
  inOrder(downloadSoon, warningOrder, "download (soon)");
  const guideOrder = ["Petalock is an early preview", "Get Petalock only from", "Windows 11, 64-bit is the only tested setup", "Get the installer from the download page and open it", "No administrator password", "Optional. If you downloaded the file from", "An unsigned, new file may get warnings", "Stop and delete the file if your browser or a security product", "choose to keep it, and only for that notice", "Windows may show “Windows protected your PC”", "If any check you ran on this file failed, don’t run it: delete it", "Otherwise, if the file came from the download page", "choose More info, then Run anyway, for that screen only", "If Smart App Control is on"];
  inOrder(guide, guideOrder, "guide");
  inOrder(guideSoon, guideOrder, "guide (soon)");
  // correction 1: the vault locations and any restore come first, before the steps that open Settings and uninstall
  const uninstallOrder = ["Before you uninstall, note where your vaults are", "Finish any restore that is in progress", "Open Settings, then Apps", "Optionally, once the uninstall has finished"];
  inOrder(guide, uninstallOrder, "guide uninstall");
  inOrder(guideSoon, uninstallOrder, "guide uninstall (soon)");
  // the promises the review found false or too strong are gone (findings 3, 5, 17)
  for (const html of [guide, guideSoon]) {
    const text = visibleText(html);
    for (const gone of ["no trace", "It goes to the Recycle Bin", "before removing anything else", "close it and run the uninstall again", "empty it", "until you empty", "empty just that folder", "check any backup you want to keep", "administrator password: setup", "change the line to match", "--signer-workflow"]) assert.equal(text.includes(gone), false, `the guide still says "${gone}"`);
  }
  // Task 13k: no page, in either state, tells anyone to empty the whole Recycle Bin (it wipes everything else in it)
  let pagesRead = 0;
  for (const state of [release, soon]) {
    for (const file of PAGES) {
      assert.equal(/empty(?:ing)? the recycle bin/i.test(visibleText(read(state.outDir, file))), false, `${file} still says to empty the Recycle Bin`);
      pagesRead += 1;
    }
  }
  assert.equal(pagesRead, 2 * PAGES.length);
  for (const html of [downloadRelease, downloadSoon]) {
    const text = visibleText(html);
    for (const gone of ["administrator password: setup", "change the line to match", "check any backup you want to keep"]) assert.equal(text.includes(gone), false, `the download page still says "${gone}"`);
  }
  // titles, as the design pins them
  assert.equal(titleOf(downloadRelease), "Petalock: download for Windows");
  assert.equal(titleOf(guide), "Petalock: guide");
  assert.equal(titleOf(notFound), "Page not found · Petalock");
  // the maker, the warning and the fingerprint check come before the opening's button (the plan's decision 1)
  assert.ok(downloadRelease.indexOf("Made by Ariel Maningas") < downloadRelease.indexOf("Download for Windows"));
  assert.ok(downloadRelease.indexOf("Early preview") < downloadRelease.indexOf("Download for Windows"));
  // the guide's sections, in the design's order, each with its anchor
  const sections = ["install", "check-the-file", "the-warnings", "internet-and-webview2", "update", "uninstall", "going-back", "delete-a-vault", "if-petalock-won-t-start"];
  const ids = idsOf(guide);
  assert.deepEqual(ids.filter((id) => sections.includes(id)), sections);
  // the download page's own links to the guide's anchors
  assert.ok(tags(downloadRelease).some((t) => t.name === "a" && t.attrs.href === "/guide/#delete-a-vault"));
  // the opening's link asks which warnings mean stop and goes to step 3 (`#open`); step 2 keeps `#check`, and the check is still second
  for (const html of [downloadRelease, downloadSoon]) assert.deepEqual(openingProblems(html), []);
  // the check fires: a wrong destination, a wrong label and a missing or misplaced step id are each found; a clearly labelled link
  // to the optional check elsewhere on the page is allowed (a valid navigation change must not fail the build)
  const wrongTarget = downloadRelease.replace('<a href="#open">Which warnings mean stop?</a>', '<a href="#check">Which warnings mean stop?</a>');
  assert.notEqual(wrongTarget, downloadRelease);
  assert.ok(openingProblems(wrongTarget).length >= 1, "the opening's link sent to the check is found");
  const wrongLabel = downloadRelease.replace("Which warnings mean stop?", "Check the file");
  assert.notEqual(wrongLabel, downloadRelease);
  assert.ok(openingProblems(wrongLabel).length >= 1, "a different label is found");
  assert.equal(openingProblems(downloadRelease.replace('<li id="open">', "<li>")).length >= 1, true, "step 3 without #open is found");
  assert.equal(openingProblems(downloadRelease.replace('<li id="check">', '<li id="chk">')).length >= 1, true, "step 2 without #check is found");
  const optionalLink = downloadRelease.replace("<p>If Smart App Control is on", '<p><a href="#check">The optional check, step 2</a></p>\n<p>If Smart App Control is on');
  assert.notEqual(optionalLink, downloadRelease);
  assert.deepEqual(openingProblems(optionalLink), [], "a link to the optional check is allowed");

  // the check fires on one changed word, and is quiet on no change
  const changed = downloadRelease.replace("Your secrets, in print only you can read.", "Your secrets, in print only you can read!");
  assert.notEqual(changed, downloadRelease);
  assert.deepEqual(missingWords(changed, WORDS.common).missing, ["Your secrets, in print only you can read."]);
  assert.deepEqual(missingWords(downloadRelease, WORDS.common).missing, []);
  const oneWord = guide.replace("then delete its folder in File Explorer", "then delete its folder in File Explorer");
  assert.deepEqual(missingWords(oneWord, WORDS.guide).missing, []);
  const swapped = guide.replace("If it prints False, stop and delete the file.", "If it prints False, carry on and open the file.");
  assert.equal(missingWords(swapped, WORDS.guide).missing.length, 1);
  assert.equal(missingWords("", WORDS.common).missing.length, WORDS.common.length, "an empty page says none of it");
});

/** The outside addresses a built site may link to, by state: the release's own, the repository's, the maker's profile, and the five SECURITY.md sections (each address exact, never a prefix). */
const externalFor = (tag) => ({
  download: `${GITHUB}/releases/download/${tag}/${INSTALLER}`,
  notes: `${GITHUB}/releases/tag/${tag}`,
  releases: `${GITHUB}/releases`,
  source: GITHUB,
  security: `${GITHUB}/blob/main/SECURITY.md`,
  profile: PROFILE,
});
const allowedLinks = (state) => new Set([...(state === "release" ? Object.values(externalFor(TAG)) : [externalFor(TAG).releases, externalFor(TAG).source, externalFor(TAG).security, PROFILE]), ...SECURITY_ANCHORS.map(securityLink)]);

/**
 * What is wrong with the links of the five built pages in `dir`: an outside link that is not one of the addresses the state
 * may have, an internal link to a page that is not in the build, and one to an anchor that page does not have. Returns the
 * problems and how many internal and outside links it looked at.
 */
function linkProblems(dir, state) {
  const problems = [];
  let internal = 0;
  let external = 0;
  const idsByPath = Object.fromEntries(PAGES.map((file) => [pathOf(file), idsOf(read(dir, file))]));
  const allowed = allowedLinks(state);
  for (const file of PAGES) {
    const here = pathOf(file);
    for (const t of tags(read(dir, file))) {
      const href = t.attrs.href;
      if (t.closing || href === undefined || t.name === "link") continue;
      if (href.startsWith("https://")) {
        external += 1;
        if (!allowed.has(href)) problems.push(`${state} ${file}: ${href} is not one of the addresses this page may link to`);
      } else {
        internal += 1;
        const [path, fragment] = href.startsWith("#") ? [here, href.slice(1)] : [href.split("#")[0], href.split("#")[1]];
        if (idsByPath[path] === undefined) problems.push(`${state} ${file}: ${href} points at a page that does not exist`);
        else if (fragment !== undefined && !idsByPath[path].includes(fragment)) problems.push(`${state} ${file}: ${href} points at an anchor that does not exist`);
      }
    }
  }
  return { problems, internal, external };
}

test("every_link_resolves", async () => {
  const { release, soon } = await built();
  let internal = 0;
  let external = 0;
  for (const [name, where] of [["release", release], ["soon", soon]]) {
    const result = linkProblems(where.outDir, name);
    assert.deepEqual(result.problems, []);
    internal += result.internal;
    external += result.external;
  }
  assert.ok(internal >= 80 && external >= 40, `too few links were looked at: ${String(internal)} and ${String(external)}`);
  // Task 13j: the guard widened by exactly the profile and the five SECURITY.md sections; each of these planted faults is caught,
  // and the same copy with no change is clean
  const planted = (file, edit) => {
    const copy = tempDir();
    cpSync(release.outDir, copy, { recursive: true });
    const before = read(copy, file);
    const after = edit(before);
    assert.notEqual(after, before, "the planted change changed nothing");
    writeFileSync(join(copy, file), after);
    return linkProblems(copy, "release").problems;
  };
  const anyOf = (problems, pattern) => problems.some((p) => pattern.test(p));
  assert.ok(anyOf(planted(LANDING, (h) => h.replace(`href="${PROFILE}"`, 'href="https://github.com/someoneelse"')), /someoneelse/), "a link to another GitHub profile");
  assert.ok(anyOf(planted(LANDING, (h) => h.replace(`href="${PROFILE}"`, `href="${PROFILE}/"`)), /not one of the addresses/), "the profile with a slash is not the profile");
  assert.ok(anyOf(planted(LANDING, (h) => h.replace(securityLink("honest-limits"), securityLink("honest-limits-2"))), /honest-limits-2/), "a SECURITY.md anchor outside the five");
  assert.ok(anyOf(planted(LANDING, (h) => h.replace(securityLink("honest-limits"), `${securityLink("honest-limits")}x`)), /honest-limitsx/), "a longer anchor is not the anchor (no prefix match)");
  assert.ok(anyOf(planted(DOWNLOAD, (h) => h.replace('href="/guide/#delete-a-vault"', 'href="/guide/#no-such-section"')), /anchor that does not exist/), "an anchor that is not there");
  assert.ok(anyOf(planted(START, (h) => h.replace('href="/download/#check"', 'href="/download/#nothing"')), /anchor that does not exist/), "the start page's link to the check");
  assert.ok(anyOf(planted("404.html", (h) => h.replace('href="/download/"', 'href="/gone/"')), /page that does not exist/), "a page that is not built");
  assert.deepEqual(planted(LANDING, (h) => `${h}\n`), [], "no change is quiet");
  // finding 21: each named link goes where its name says, wherever it appears (not merely to an allowed address)
  const byName = (tag, state) => ({
    "Release notes": externalFor(tag).notes,
    "Older versions": externalFor(tag).releases,
    "releases list": externalFor(tag).releases,
    "Source code": externalFor(tag).source,
    "Security policy": externalFor(tag).security,
    "download page": "/download/",
    Download: "/download/",
    Petalock: "/",
    Guide: "/guide/",
    "Read the guide": "/guide/",
    "Go to the download page": "/download/",
    "Back to the download page": "/download/",
    "Step 2 on the download page": "/download/#check",
    "step 2 on the download page": "/download/#check",
    "Step by step in the guide": "/guide/#delete-a-vault",
    "Which warnings mean stop?": "#open",
    "Download for Windows": state === "release" ? "/download/start/" : "/download/",
    "Ariel Maningas": PROFILE,
    "How it encrypts": securityLink("how-petalock-encrypts"),
    "How the app is locked down": securityLink("how-the-app-is-locked-down"),
    "How this is checked": securityLink("how-this-is-checked"),
    "Honest limits": securityLink("honest-limits"),
    "Everything it doesn't protect against": securityLink("what-petalock-does-not-protect-against"),
    "Download it here": externalFor(tag).download,
  });
  let named = 0;
  for (const [name, where, tag] of [["release", release, TAG], ["soon", soon, null]]) {
    const expect = byName(tag ?? TAG, name);
    if (tag === null) expect["Release notes"] = externalFor(TAG).releases;
    for (const file of PAGES) {
      for (const m of read(where.outDir, file).matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/g)) {
        const label = norm(decode(m[2].replace(/<[^>]*>/g, "")));
        const href = /href="([^"]*)"/.exec(m[1])?.[1];
        if (!(label in expect)) continue;
        if ((label === "Download" || label === "Download for Windows") && href?.includes("/releases/download/")) continue; // the download page's own buttons
        assert.equal(href, expect[label], `${name} ${file}: "${label}" goes to ${String(href)}, not ${expect[label]}`);
        named += 1;
      }
    }
  }
  assert.ok(named >= 60, `only ${String(named)} named links were checked`);
  // and a swap is caught: the guide's Security policy sent to the releases list fails the same comparison
  const swapped = read(release.outDir, "guide/index.html").replace(`href="${externalFor(TAG).security}"`, `href="${externalFor(TAG).releases}"`);
  const swappedLink = [...swapped.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/g)].find((m) => m[2].includes("Security policy"));
  assert.notEqual(/href="([^"]*)"/.exec(swappedLink[1])[1], externalFor(TAG).security);
  // the release's own page is the one GitHub's answer names, and SECURITY.md is in the repository the link names
  const github = fakeGithub();
  assert.equal(github.scenario.release.html_url, externalFor(TAG).notes);
  assert.ok(existsSync(join(ROOT, "SECURITY.md")));
  // every link of the download page's footer named in the design is there: notes, older versions, source, security, in this order
  const footer = read(release.outDir, DOWNLOAD).split("<footer")[1];
  const order = [...footer.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, [externalFor(TAG).notes, externalFor(TAG).releases, externalFor(TAG).source, externalFor(TAG).security]);
});

test("the_guide_document_points_to_the_page", () => {
  const text = readFileSync(join(ROOT, "docs", "GUIDE.md"), "utf8");
  assert.match(text, /https:\/\/petalock\.arielmaningas\.com\/guide\//);
});

test("guide_md_points_at_download", () => {
  // Task 13j: the four "download page" links of docs/GUIDE.md go to /download/ (the moved page), none to the landing page
  const text = readFileSync(join(ROOT, "docs", "GUIDE.md"), "utf8");
  const links = [...text.matchAll(/\[download page\]\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(links, Array(4).fill("https://petalock.arielmaningas.com/download/"), "exactly four, each the download page");
  assert.equal(/\]\(https:\/\/petalock\.arielmaningas\.com\/?\)/.test(text), false, "no link to the bare site address (the landing page) is left");
  // the check fires on a wrong address, a fifth link and no change
  assert.notDeepEqual([...text.replace("https://petalock.arielmaningas.com/download/", "https://petalock.arielmaningas.com/").matchAll(/\[download page\]\(([^)]*)\)/g)].map((m) => m[1]), links);
  assert.equal([...`${text}\n[download page](https://petalock.arielmaningas.com/download/)`.matchAll(/\[download page\]\(([^)]*)\)/g)].length, 5);
});

test("security_anchors_exist", async () => {
  // plan review M3: a fixed list; each is a link on the landing page (both states) and a heading anchor in SECURITY.md
  const { release, soon } = await built();
  const security = readFileSync(join(ROOT, "SECURITY.md"), "utf8");
  // GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens
  const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
  const anchors = [...security.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]));
  assert.ok(anchors.length >= 20, `only ${String(anchors.length)} headings were read`);
  for (const anchor of SECURITY_ANCHORS) {
    assert.ok(anchors.includes(anchor), `SECURITY.md has no heading for #${anchor}`);
    for (const where of [release, soon]) {
      const links = tags(read(where.outDir, LANDING)).filter((t) => t.name === "a" && t.attrs.href === securityLink(anchor));
      assert.ok(links.length >= 1, `the landing page does not link #${anchor}`);
    }
  }
  // the check fires: a renamed heading, and a page with the plain SECURITY.md link only
  const renamed = [...security.replace("## Honest limits", "## Honest limitations").matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]));
  assert.equal(renamed.includes("honest-limits"), false);
  const plain = tags(read(release.outDir, LANDING).replaceAll(securityLink("honest-limits"), `${GITHUB}/blob/main/SECURITY.md`)).filter((t) => t.name === "a" && t.attrs.href === securityLink("honest-limits"));
  assert.equal(plain.length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// The file check is optional (amendment 2026-11-28, docs/design/2026-11-28-optional-file-check-amendment.md): no page and no
// document may make the fingerprint check a gate before Run anyway, and each keeps the two official places and the stop rules.
// This reads text only (no browser), so it runs everywhere the other word checks do.

/** Each old gate, as a whole phrase matched case-sensitively (the amendment's "Testing"). */
const OLD_GATES = [
  "Only after step 2 printed True",
  "only after the check printed True",
  "Only after the fingerprint check",
  "Check the file before you open it.",
  "Check the file before you open it, in either",
  "Before you open it, check",
  "Then check the saved file",
  "then check it as above",
  "which is why the check matters",
  "which is why checking the fingerprint matters",
  "which is why the fingerprint check matters",
  "will warn you",
  // the fix round (review of 2026-11-28): a fork can be "this repository", the old Install line, the mandatory Going back, the
  // old SmartScreen order (failed check after Run anyway), and a build record alone allowing Run anyway
  "this repository's releases",
  "check its fingerprint (the next section), then open it",
  "Check the exact file you will open",
  "If you check an older version",
  "failed, don't: delete it",
  "or a check above passed for it",
];
const OFFICIAL_SENTENCE = "Get Petalock only from petalock.arielmaningas.com or github.com/sumguywhowantstobuild/petalock.";
/** The failed-check instruction comes before the permission to run (review finding 1), and the permission starts "Otherwise". */
const FAILED_CHECK = "If any check you ran on this file failed, don't run it: delete it.";
const RUN_ANYWAY_CONDITION = ["Otherwise, if the file came from", FAILED_CHECK, "printed True"];
const RUN_ANYWAY = "choose More info, then Run anyway, for that screen only.";
const RELEASES_URL = "https://github.com/sumguywhowantstobuild/petalock/releases";
/** The only place a copy may be checked against (review finding 4), and the Markdown link that names the official releases (finding 2). */
const COPY_CHECK = "against the fingerprint on petalock.arielmaningas.com/download/ for the version it offers, or the .sha256 file on that version's release page at github.com/sumguywhowantstobuild/petalock/releases for any other version, never a checksum that came with the copy.";
const RELEASES_LINK = `or [Petalock's releases on GitHub](${RELEASES_URL})`;
/** The approved optional-check sentences of each Markdown document (review finding 6), by document. */
const OPTIONAL_SENTENCES = {
  guide: [
    "Get the installer from the download page and open it. Checking its fingerprint first is optional (the next section).",
    "Optional. If you downloaded the file from petalock.arielmaningas.com or Petalock's GitHub releases, you can skip this. For a copy from anywhere else, the simplest is to download it again from the download page; to use that copy anyway, check it first: for the version the download page offers, with the lines below; for any other version, against that release's own fingerprint (Going back, below).",
    "it prints True when the file matches the fingerprint published for that version.",
    "Checking an older version you downloaded from Petalock's GitHub releases is optional. A copy from anywhere else must match that release's own fingerprint (the .sha256 file on its page) before you open it, never a checksum that came with the copy; compare the exact file you will open with it, not with",
  ],
  readme: [
    "You can check its fingerprint (SHA-256) before you open it: optional for a file from the download page or Petalock's releases on GitHub. A copy from anywhere else: download a fresh one from either, or check it before you open it,",
    COPY_CHECK,
    RELEASES_LINK,
  ],
  security: [
    "You can check the file before you open it, in either or both of two ways. It is optional for a file from the download page or Petalock's releases on GitHub. For a copy from anywhere else, download a fresh one from either place, or check it before you open it,",
    COPY_CHECK,
    RELEASES_LINK,
    "Otherwise, if the file came from the download page or Petalock's releases on GitHub, or its fingerprint printed True against the fingerprint published for its version, choose More info, then Run anyway, for that screen only.",
  ],
};

/** Whether `phrase` is in `text` as a whole phrase (not inside a longer word), case-sensitively; both already `norm`ed. */
function hasPhrase(text, phrase) {
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
    const before = text[at - 1] ?? " ";
    const after = text[at + phrase.length] ?? " ";
    if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)) return true;
  }
  return false;
}
/** The ways to read one surface: what a visitor reads, and the file as written (for a page, with its tags; for Markdown, with its marks). */
const markdownViews = (md) => [norm(md.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "")), norm(md)];
const pageViews = (html) => [visibleText(html), norm(html)];
/** The old gates a surface still carries, by phrase. */
const gatesIn = (views) => OLD_GATES.filter((gate) => views.some((view) => hasPhrase(view, norm(gate))));
/**
 * What a surface lacks of what the amendment requires of it: `required` phrases (read as words), the stop rule in bold and
 * before any Run anyway; `[]` when it holds all.
 */
function lacks(views, required, bold) {
  const [words, written] = views;
  const missing = required.filter((phrase) => !views.some((view) => view.includes(norm(phrase)))).map((phrase) => `missing: ${phrase}`);
  const rule = norm(STOP_RULE);
  if (!written.includes(`${bold}${rule}${bold === "**" ? "**" : "</strong>"}`)) missing.push("the stop rule is not in bold");
  const run = words.indexOf("Run anyway");
  if (run !== -1 && !(words.indexOf(rule) !== -1 && words.indexOf(rule) < run)) missing.push("the stop rule does not come before Run anyway");
  // the failed-check instruction comes before the permission to run (review finding 1), so a reader who stops at the first
  // sentence that applies never reaches "Run anyway" for a file that failed a check
  const permission = words.indexOf(norm(RUN_ANYWAY));
  const failed = words.indexOf(norm(FAILED_CHECK));
  if (permission !== -1 && !(failed !== -1 && failed < permission)) missing.push("the failed-check instruction does not come before Run anyway");
  return missing;
}

test("the_file_check_is_optional_in_every_place_and_the_stops_stay", async () => {
  const { release, soon } = await built();
  const FALSE_PAGE = "If it prints False, stop. Don't open the file: delete it and download it again from this page.";
  const FALSE_GUIDE = "If it prints False, stop and delete the file.";
  const FALSE_SECURITY = "If it prints False, don't open the file: delete it.";
  const pageNeeds = [OFFICIAL_SENTENCE, FALSE_PAGE, STOP_RULE, ...RUN_ANYWAY_CONDITION, RUN_ANYWAY];
  const guideNeeds = [OFFICIAL_SENTENCE, FALSE_GUIDE, STOP_RULE, ...RUN_ANYWAY_CONDITION, RUN_ANYWAY, ...OPTIONAL_SENTENCES.guide];
  // each of the five surfaces (download page and hosted guide in both states), then the 404 page, which only carries no old gate
  const surfaces = [
    ["download page", pageViews(read(release.outDir, DOWNLOAD)), pageNeeds, "<strong>"],
    ["download page (soon)", pageViews(read(soon.outDir, DOWNLOAD)), pageNeeds, "<strong>"],
    ["hosted guide", pageViews(read(release.outDir, "guide/index.html")), guideNeeds, "<strong>"],
    ["hosted guide (soon)", pageViews(read(soon.outDir, "guide/index.html")), guideNeeds, "<strong>"],
    ["docs/GUIDE.md", markdownViews(readFileSync(join(ROOT, "docs", "GUIDE.md"), "utf8")), guideNeeds, "**"],
    ["README.md", markdownViews(readFileSync(join(ROOT, "README.md"), "utf8")), ["petalock.arielmaningas.com", "github.com/sumguywhowantstobuild/petalock/releases", STOP_RULE, ...OPTIONAL_SENTENCES.readme], "**"],
    ["SECURITY.md", markdownViews(readFileSync(join(ROOT, "SECURITY.md"), "utf8")), ["Get Petalock only from petalock.arielmaningas.com or Petalock's releases on GitHub", FALSE_SECURITY, STOP_RULE, FAILED_CHECK, ...OPTIONAL_SENTENCES.security], "**"],
  ];
  // the pages that only carry no old gate: the 404 page, the landing page and the start page (both states)
  const gateOnly = [
    ["404 page", pageViews(read(release.outDir, "404.html"))],
    ["landing page", pageViews(read(release.outDir, LANDING))],
    ["landing page (soon)", pageViews(read(soon.outDir, LANDING))],
    ["start page", pageViews(read(release.outDir, START))],
    ["start page (soon)", pageViews(read(soon.outDir, START))],
  ].map(([name, views]) => [name, views, [], "<strong>"]);
  let compared = 0;
  let required = 0;
  for (const [name, views, needs, bold] of [...surfaces, ...gateOnly]) {
    assert.ok(views[0].length > (needs.length === 0 ? 100 : 200), `${name}: only ${String(views[0].length)} characters were read`);
    assert.deepEqual(gatesIn(views), [], `${name} still makes the check a gate`);
    compared += OLD_GATES.length;
    if (needs.length === 0) continue;
    assert.deepEqual(lacks(views, needs, bold), [], `${name} lacks what the amendment requires`);
    required += needs.length + 2;
  }
  assert.ok(compared >= 8 * OLD_GATES.length, `only ${String(compared)} old-gate comparisons were made`);
  assert.ok(required >= 7 * 5, `only ${String(required)} required phrases were looked for`);

  // the check fires: each old gate planted in a clean surface is found, a changed or lowercase gate is not a gate, and no change is quiet
  const [, [cleanWords, cleanWritten], pagesNeeds] = surfaces[0];
  for (const gate of OLD_GATES) {
    assert.deepEqual(gatesIn([`${cleanWords} ${norm(gate)} more.`, cleanWritten]), [gate], `a planted "${gate}" was not found`);
    assert.deepEqual(gatesIn([cleanWords, `${cleanWritten} ${norm(gate)}`]), [gate], `a planted "${gate}" was not found in the file as written`);
  }
  assert.deepEqual(gatesIn([cleanWords, cleanWritten]), [], "the clean page has no gate");
  assert.deepEqual(gatesIn([`${cleanWords} unwill warn you`, cleanWritten]), [], "a longer word is not the phrase");
  assert.deepEqual(gatesIn(["Only After Step 2 Printed True", ""]), [], "matching is case-sensitive, as the amendment says");
  // each requirement fires too: take it out and the surface lacks it; an empty surface lacks all
  assert.deepEqual(lacks([cleanWords, cleanWritten], pagesNeeds, "<strong>"), []);
  for (const phrase of pagesNeeds) {
    const without = [cleanWords.split(norm(phrase)).join(" "), cleanWritten.split(norm(phrase)).join(" ")];
    assert.ok(lacks(without, pagesNeeds, "<strong>").length >= 1, `taking out "${phrase}" was not noticed`);
  }
  assert.equal(lacks(["", ""], pagesNeeds, "<strong>").length, pagesNeeds.length + 1, "an empty page lacks every requirement and the bold stop rule");
  const notBold = [cleanWords, cleanWritten.split(`<strong>${norm(STOP_RULE)}</strong>`).join(norm(STOP_RULE))];
  assert.deepEqual(lacks(notBold, pagesNeeds, "<strong>"), ["the stop rule is not in bold"]);
  const late = [`Otherwise, if the file came from Run anyway ${cleanWords}`, cleanWritten];
  assert.deepEqual(lacks(late, pagesNeeds, "<strong>"), ["the stop rule does not come before Run anyway"]);
  // the failed-check instruction after the permission to run (the order the review found) is named, on the pages and in SECURITY.md
  const failedLate = norm(FAILED_CHECK);
  const reordered = cleanWords.replace(failedLate, "").replace(norm(RUN_ANYWAY), `${norm(RUN_ANYWAY)} ${failedLate}`);
  assert.notEqual(reordered, cleanWords);
  assert.deepEqual(lacks([reordered, cleanWritten], pagesNeeds, "<strong>"), ["the failed-check instruction does not come before Run anyway"]);

  // Markdown fixtures (review finding 6): the central policy removed, with the stop rule and the official URLs left in place,
  // is noticed; so are the original Install sentence and a fork's "this repository"
  const markdown = (file) => readFileSync(join(ROOT, file), "utf8");
  const needsOf = Object.fromEntries(surfaces.map(([name, , needs]) => [name, needs]));
  const guideMd = markdown("docs/GUIDE.md");
  const originalInstall = guideMd.replace(/and open it\. Checking its\s+fingerprint\s+first is optional \(the next\s+section\)\./, ", check its fingerprint (the next section), then open it.");
  assert.notEqual(originalInstall, guideMd, "the guide's Install sentence was found to put the old one back");
  const originalViews = markdownViews(originalInstall);
  assert.deepEqual(gatesIn(originalViews), ["check its fingerprint (the next section), then open it"], "the original Install sentence is a gate");
  assert.ok(lacks(originalViews, needsOf["docs/GUIDE.md"], "**").some((m) => m.includes("Get the installer from the download page and open it")), "the original guide Install sentence was not noticed");
  assert.deepEqual(gatesIn(markdownViews(guideMd)), [], "the guide as it is has none");
  const readme = markdown("README.md");
  const noReadmePolicy = readme.replace(/You can check its fingerprint[\s\S]*?came with the copy\./, "");
  assert.notEqual(noReadmePolicy, readme, "the README's optional-check paragraph was found to remove");
  const readmeViews = markdownViews(noReadmePolicy);
  assert.ok(readmeViews[0].includes(norm(STOP_RULE)) && readmeViews[1].includes("github.com/sumguywhowantstobuild/petalock/releases") && readmeViews[0].includes("petalock.arielmaningas.com"), "the stop rule and the official URLs are still there, as in the review's example");
  assert.ok(lacks(readmeViews, needsOf["README.md"], "**").length >= 2, "removing the README's optional-check and third-party-copy sentences was not noticed");
  const security = markdown("SECURITY.md");
  const noSecurityPolicy = security.replace(/You can check the file before you open it[\s\S]*?came with the copy\./, "Check the file before you open it, in either or both of two ways.");
  assert.notEqual(noSecurityPolicy, security, "SECURITY.md's optional-check paragraph was found to remove");
  assert.ok(lacks(markdownViews(noSecurityPolicy), needsOf["SECURITY.md"], "**").length >= 2, "removing SECURITY.md's optional-check sentences was not noticed");
  assert.deepEqual(gatesIn(markdownViews(security.replace("Petalock's releases on GitHub", "this repository's releases"))), ["this repository's releases"], "a fork's identity in the exception is found");
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 13j: the landing page (`/`), the start page (`/download/start/`) and the download page at `/download/`. The words are
// the design's "The words" and "The start page" (docs/design/2026-12-01-landing-page-design.md), word for word.

const LANDING_TITLE = "Petalock: password manager and file vault for Windows";
const LANDING_DESCRIPTION = "A password manager and file vault for Windows that keeps logins, keys, notes and files encrypted on your own PC. Early preview, free and open source.";
/** The alt texts of the six tour images, in order (Task 13x: the opening is the video, whose name is its aria-label, so there is no alt for it). */
const LANDING_ALTS = [
  "A login open, its password hidden",
  "Close-up: the password field, hidden, with Copy and Reveal",
  "A login with its attached files",
  "Close-up: a login's attached files, each with Open and Save a copy",
  "Settings: back up, test a backup, restore, export",
  "Close-up: Back up, Test a backup and Restore in Settings",
];
/**
 * The three columns of "The fine print, up front" as the design gives them (Task 13l #9): each heading with the items of its own
 * list, in order. The words of the page in order cannot tell which heading owns an item; these can.
 */
const LANDING_DISCLOSURES = [
  ["Protects against", [
    "A stolen copy of a vault folder: without the password or the recovery key it shows no titles, usernames, file names or contents, only the vault's name, its password-guessing settings, counts, sizes and dates.",
    "Changed bytes: a changed byte in a vault's items, files or header is detected, then refused or warned about.",
    "Guessing: each guess takes about a second on the PC that made the vault, and at least 64 MiB of memory.",
  ]],
  ["Doesn't protect against", [
    "Malware on your PC while a vault is open: it can read what Petalock can.",
    "Someone who has your password or recovery key.",
    "A weak password: it makes guessing slow, not impossible.",
    "Someone with an old copy of the vault and its old password or recovery key: changing them doesn't lock that person out, and they can read current and future items and files too if they get copies of them.",
    "Someone who can write to the vault folder putting back an older copy of an item, or deleting one.",
    "Copies Windows makes of memory, such as the page file. Turn on BitLocker or Device encryption.",
  ]],
  ["Not in this preview", [
    "Unsigned. Windows can't tell who made the file, so it may warn you before it runs.",
    "Not independently audited. No independent security expert has audited the code, and no audit is planned. The code is public.",
    "No automatic updates. Install a new version over the old one; your vaults stay.",
    "Windows 11 only. 64-bit. Windows 10 should work but hasn't been tested.",
  ]],
];
const LANDING_WORDS = {
  common: [
    "Early preview · Unsigned · Not independently audited",
    "Passwords, keys and files. On your PC, encrypted.",
    "A password manager and file vault for Windows. No server, no account, no cloud.",
    "Download for Windows",
    "Read the guide",
    // Task 13x: the stage is the video; its caption and the text alternative ("What happens in the video") replace the old caption
    FILM_CAPTION,
    FILM_SUMMARY,
    ...FILM_LIST,
    "Passwords, hidden until you ask Passwords stay hidden until you ask. Copy one and it clears from the clipboard after 30 seconds (you can change it), and it stays out of Windows clipboard history.",
    "Real files, next to the logins Real files next to the logins: contracts, designs, archives, encrypted in pieces. Open one or save a copy.",
    "Backups you can test Back up a vault to one encrypted file, test it without restoring, and restore it when you need it. The vault it replaces is kept.",
    "Made for every day",
    "Keys and .env files API keys grouped by project. Paste in a project's whole .env, or take it out again. A shortcut saves a key you just copied.",
    "Locks itself After 5 minutes without keyboard or mouse use anywhere in Windows (you can change it; long jobs such as adding files or a backup pause the count while they run), and when Windows locks or sleeps.",
    "Separate vaults Each with its own password: one for work, one for home. Keep several open and switch between them.",
    "A way back in A 24-word recovery key, shown once, opens a vault if you forget its password.",
    "The fine print, up front",
    ...LANDING_DISCLOSURES.flatMap(([heading, items]) => [heading, ...items]),
    // below all three columns (review finding 11), so no reader leaves for GitHub before the last disclosure group
    "Everything it doesn't protect against",
    "How it's built",
    "No home-made encryption Argon2id and XChaCha20-Poly1305 from well-reviewed Rust libraries; only the small encoding around them is ours. Costs: Fewer choices: the format follows what those libraries do. How it encrypts",
    "The window never holds a vault or file key The screens talk to Rust through a locked-down bridge: every command is checked there, vault and file keys never cross it, and the screens can't hand Rust a file path. Costs: More code at the bridge, written once. How the app is locked down",
    "Tested on the real app Every change runs the tests on Windows and Linux, a security scan, end-to-end tests that drive the release app, and the installer on a fresh test machine. Costs: Slow checks: minutes on every change. How this is checked",
    "Honest instead of audited Before each release the security notes are walked through against the code, and the known limits are written down. Costs: It is not an audit, and says so. Honest limits",
    "Made by Ariel Maningas",
    "Petalock",
    "Download · Guide · Source code · Security policy",
    "Free and open source (MIT). Made by Ariel Maningas. This site runs no scripts and loads nothing from other sites; the installer itself downloads from GitHub.",
  ],
  release: (v) => [`Free and open source · Version ${v.version} · Windows 11, 64-bit`],
  soon: ["Free and open source · Windows 11, 64-bit · The first preview isn't out yet."],
};

/**
 * The page's words in the order they are on the page (review finding 9): the skip link, the top bar, the opening, the meta line,
 * then the rest. The reader that gives the page's words joins inline tags without a space, so the four top-bar links and the two
 * buttons, which sit back to back, read as one word each.
 */
function landingExpected(state, facts) {
  const c = LANDING_WORDS.common;
  const meta = state === "release" ? LANDING_WORDS.release(facts)[0] : LANDING_WORDS.soon[0];
  return ["Skip to content", "PetalockDownloadGuideSource code", ...c.slice(0, 3), "Download for WindowsRead the guide", meta, ...c.slice(5)];
}

/**
 * What differs between a page's complete words and the design's, in order: a phrase that moved to another list, a sentence that
 * was added, one that went. `[]` when the page says exactly the design's words and nothing else.
 */
function fullTextProblems(html, expected) {
  const got = visibleText(html);
  const want = norm(expected.join(" "));
  if (got === want) return [];
  let i = 0;
  while (i < got.length && got[i] === want[i]) i += 1;
  return [`the page's words differ from the design's at character ${String(i)}: the page has "${got.slice(Math.max(0, i - 30), i + 60)}", the design "${want.slice(Math.max(0, i - 30), i + 60)}"`];
}

/** What is wrong with the landing page of one state, by the design's words: every word in order and no other, the title, the description, the seven alt texts. */
function landingProblems(html, state, facts) {
  const problems = [];
  const words = [...LANDING_WORDS.common, ...(state === "release" ? LANDING_WORDS.release(facts) : LANDING_WORDS.soon)];
  const { missing } = missingWords(html, words);
  for (const m of missing) problems.push(`missing: ${m}`);
  problems.push(...fullTextProblems(html, landingExpected(state, facts)));
  if (titleOf(html) !== LANDING_TITLE) problems.push(`title: ${titleOf(html)}`);
  // (tags() has decoded each attribute once already: decoding again would turn a double-escaped &amp;#39; into an apostrophe)
  const description = tags(html).find((t) => t.name === "meta" && t.attrs.name === "description")?.attrs.content;
  if (norm(description ?? "") !== LANDING_DESCRIPTION) problems.push(`description: ${String(description)}`);
  const alts = tags(html).filter((t) => t.name === "img").map((t) => norm(t.attrs.alt ?? ""));
  if (JSON.stringify(alts) !== JSON.stringify(LANDING_ALTS)) problems.push(`alt texts: ${JSON.stringify(alts)}`);
  problems.push(...disclosureProblems(html));
  problems.push(...filmTextProblems(html));
  return problems;
}

/**
 * What is wrong with the stage's words at their place (Task 13x): the player's accessible name, then, in the `<figcaption>`, which
 * is the figure's last child, the caption as a `<p>`, and a `<details>` holding the `<summary>` directly and an `<ol>` of exactly
 * five direct `<li>` items, each in order and word for word. Read from the page's tree, so a duplicate somewhere else, an item
 * outside the list or a hidden copy is not the list. `[]` when all of it is as designed.
 */
function filmTextProblems(html) {
  const stages = descendants(readTree(html)).filter(({ node }) => node.name === "figure" && classesOf(node).includes("stage"));
  if (stages.length !== 1) return [`the page has ${String(stages.length)} stages, not one`];
  const [{ node: stage }] = stages;
  const problems = [];
  const loose = (node) => node.children.filter((child) => child.text !== undefined && child.text.trim() !== "");
  const named = (node) => elementsOf(node).map((child) => child.name).join(",");
  const player = descendants(stage).find(({ node }) => node.name === "video")?.node;
  if (norm(player?.attrs["aria-label"] ?? "") !== FILM_PLAYER_NAME) problems.push(`the player's name is ${JSON.stringify(player?.attrs["aria-label"] ?? null)}, not ${JSON.stringify(FILM_PLAYER_NAME)}`);
  const caption = elementsOf(stage).at(-1);
  if (caption?.name !== "figcaption" || stage.children.at(-1) !== caption) problems.push("the figcaption is not the figure's last child");
  if (caption?.name !== "figcaption") return problems;
  if (named(caption) !== "p,details" || loose(caption).length > 0) problems.push(`the figcaption holds <${named(caption)}> (and ${String(loose(caption).length)} loose texts), not a <p> then a <details>`);
  const [paragraph, details] = elementsOf(caption);
  if (paragraph?.name !== "p" || norm(textOfNode(paragraph)) !== norm(FILM_CAPTION)) problems.push(`the caption paragraph is ${JSON.stringify(norm(paragraph ? textOfNode(paragraph) : "").slice(0, 120))}`);
  if (details?.name !== "details") return problems;
  if (named(details) !== "summary,ol" || loose(details).length > 0) problems.push(`the details hold <${named(details)}> (and ${String(loose(details).length)} loose texts), not a <summary> then an <ol>`);
  const [summary, list] = elementsOf(details);
  if (summary?.name !== "summary" || norm(textOfNode(summary)) !== FILM_SUMMARY) problems.push(`the summary is ${JSON.stringify(norm(summary ? textOfNode(summary) : ""))}`);
  if (list?.name !== "ol") return problems;
  const items = elementsOf(list);
  if (items.length !== 5 || items.some((item) => item.name !== "li") || loose(list).length > 0) problems.push(`the list has ${String(items.length)} direct items (${named(list)}), not five <li>`);
  const got = items.map((item) => norm(textOfNode(item)));
  if (JSON.stringify(got) !== JSON.stringify(FILM_LIST.map(norm))) problems.push(`the list's items: ${JSON.stringify(got).slice(0, 300)}`);
  return problems;
}

/** The headings of "The fine print, up front" with the items of the list under each, in order: `[[heading, [item, ...]], ...]`. */
function disclosureLists(html) {
  const section = /<h2[^>]*>The fine print, up front<\/h2>([\s\S]*?)<\/section>/.exec(stripComments(html))?.[1] ?? "";
  return [...section.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>\s*<ul[^>]*>([\s\S]*?)<\/ul>/g)].map((m) => [visibleText(m[1]), [...m[2].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((li) => visibleText(li[1])), m[2].replace(/<li[^>]*>[\s\S]*?<\/li>/g, "").trim()]);
}
/** What differs between the page's disclosure lists and the design's, each heading with its own items: `[]` when they are the same. */
function disclosureProblems(html) {
  const found = disclosureLists(html);
  const problems = [];
  if (found.length !== LANDING_DISCLOSURES.length) problems.push(`the fine print has ${String(found.length)} lists under headings, not ${String(LANDING_DISCLOSURES.length)}`);
  LANDING_DISCLOSURES.forEach(([heading, items], i) => {
    const [gotHeading, gotItems, stray] = found[i] ?? ["", [], ""];
    // an item is a direct child of the list: markup between the items (a wrapper around one, a template) is not a displayed item
    if (stray !== "") problems.push(`under "${heading}": markup between the list items: ${stray.slice(0, 80)}`);
    if (gotHeading !== norm(heading)) problems.push(`list ${String(i + 1)} is headed "${gotHeading}", not "${heading}"`);
    if (JSON.stringify(gotItems) !== JSON.stringify(items.map(norm))) problems.push(`under "${heading}": ${JSON.stringify(gotItems).slice(0, 200)}`);
  });
  return problems;
}

test("landing_words_are_exact", async () => {
  const { release, soon } = await built();
  const facts = releaseFacts();
  const lookedAt = [];
  for (const [state, where] of [["release", release], ["soon", soon]]) {
    const html = read(where.outDir, LANDING);
    assert.deepEqual(landingProblems(html, state, facts), [], `the landing page, ${state} state`);
    lookedAt.push(LANDING_WORDS.common.length + 1 + 2 + LANDING_ALTS.length);
    // the other state's meta line is not on the page
    const other = state === "release" ? LANDING_WORDS.soon : LANDING_WORDS.release(facts);
    assert.equal(missingWords(html, other).missing.length, other.length, `the landing page in the ${state} state carries the other state's meta line`);
  }
  assert.ok(lookedAt.reduce((a, b) => a + b, 0) >= 80, "enough phrases were compared");
  // the check fires on one changed word of each kind, and is quiet on no change
  const html = read(release.outDir, LANDING);
  assert.ok(landingProblems(html.replace("No server, no account, no cloud.", "No server, no account, no cloud!"), "release", facts).length >= 1, "a changed word in the lead is found");
  assert.ok(landingProblems(html.replace("<title>Petalock: password manager", "<title>Petalock: a password manager"), "release", facts).some((p) => p.startsWith("title")), "a changed title is found");
  assert.ok(landingProblems(html.replace("Early preview, free and open source.", "Early preview."), "release", facts).some((p) => p.startsWith("description")), "a changed description is found");
  assert.ok(landingProblems(html.replace("A login open, its password hidden", "A login"), "release", facts).some((p) => p.startsWith("alt texts")), "a changed alt text is found");
  assert.ok(landingProblems(html.replace("Copy one and it clears from the clipboard after 30 seconds", "Copy one and it clears from the clipboard after 60 seconds"), "release", facts).length >= 1, "a changed number is found");
  assert.ok(landingProblems("", "release", facts).length > 40, "an empty page says none of it");
  assert.deepEqual(landingProblems(`${html}\n`, "release", facts), [], "no change is quiet");
  // Task 13x: the stage's words at their place, in both states. The old caption and the old opening picture's alt are gone from the
  // build, and the public words say video. Each planted fault is
  // alone in an otherwise valid page; the first two of them keep every phrase on the page, which a presence test cannot see.
  for (const [state, where] of [["release", release], ["soon", soon]]) {
    const page = read(where.outDir, LANDING);
    assert.equal(page.includes("Every name, address and key in these pictures is made up."), false, `${state}: the old caption is gone`);
    assert.equal(page.includes("A vault with keys from a project's .env"), false, `${state}: the old opening picture's alt text is gone`);
    assert.equal(/\bfilm\b/i.test(visibleText(page)), false, `${state}: no visible word says "film"`);
    for (const t of tags(page)) for (const value of [t.attrs["aria-label"], t.attrs.alt, t.attrs.title, t.attrs.content]) assert.equal(/\bfilm\b/i.test(value ?? ""), false, `${state}: <${t.name}> says "film": ${String(value)}`);
    assert.deepEqual(filmTextProblems(page), [], `${state}: the stage's words are at their place`);
    const details = /<details class="film-text">[\s\S]*?<\/details>/.exec(page)?.[0];
    assert.ok(details, `${state}: the details are there`);
    const items = [...details.matchAll(/<li>[\s\S]*?<\/li>/g)].map((m) => m[0]);
    assert.equal(items.length, 5, `${state}: five items`);
    const figcaption = /<figcaption class="cap">[\s\S]*?<\/figcaption>/.exec(page)?.[0];
    assert.ok(figcaption, `${state}: the figcaption is there`);
    const stagePlants = [
      ["an item moved out of the list", (h) => h.replace(items[0], "").replace("</ol>", `</ol>${items[0]}`), /the list has 4 direct items/],
      ["an item moved out of the details", (h) => h.replace(items[4], "").replace("</details>", `</details>${items[4]}`), /the list has 4 direct items/],
      ["a reordered list", (h) => h.replace(items[0], "\u0000").replace(items[1], items[0]).replace("\u0000", items[1]), /the list's items/],
      ["a sixth item", (h) => h.replace(items[4], `${items[4]}<li>One more.</li>`), /the list has 6 direct items/],
      ["a changed item", (h) => h.replace("Ctrl+Shift+L", "Ctrl+Shift+K"), /the list's items/],
      ["a changed caption", (h) => h.replace("music and no voice", "music and a voice"), /the caption paragraph is/],
      ["the old caption", (h) => h.replace(FILM_CAPTION, "Every name, address and key in these pictures is made up."), /the caption paragraph is/],
      ["a changed summary", (h) => h.replace(`<summary>${FILM_SUMMARY}</summary>`, "<summary>What happens in the film</summary>"), /the summary is/],
      ["a changed player name", (h) => h.replace(`aria-label="${FILM_PLAYER_NAME}"`, 'aria-label="Film: A day of client work"'), /the player's name is/],
      ["no player name", (h) => h.replace(` aria-label="${FILM_PLAYER_NAME}"`, ""), /the player's name is null/],
      ["the figcaption not last in the figure", (h) => h.replace(figcaption, "").replace('<div class="stage-blue">', `${figcaption}<div class="stage-blue">`), /not the figure's last child/],
      ["the details moved out of the figcaption", (h) => h.replace(details, "").replace("</figure>", `${details}</figure>`), /the figure's last child|figcaption holds/],
      ["the list as a bullet list", (h) => h.replace(/<ol>/, "<ul>").replace(/<\/ol>/, "</ul>"), /the details hold <summary,ul>/],
    ];
    for (const [what, edit, want] of stagePlants) {
      const planted = edit(page);
      assert.notEqual(planted, page, `${state}: ${what}: the planted change changed nothing`);
      const problems = filmTextProblems(planted);
      assert.ok(problems.some((p) => want.test(p)), `${state}: ${what}: not found as expected: ${JSON.stringify(problems)}`);
    }
    // a hidden duplicate elsewhere keeps every phrase on the page while the real item is wrong: the presence test passes it, this one does not
    const hiddenDuplicate = page.replace("Ctrl+Shift+L", "Ctrl+Shift+K").replace("</main>", `<p hidden>${FILM_LIST[1]}</p></main>`);
    assert.deepEqual(missingWords(hiddenDuplicate, [FILM_LIST[1]]).missing, [], `${state}: the presence test is satisfied by the hidden copy`);
    assert.ok(filmTextProblems(hiddenDuplicate).some((p) => /the list's items/.test(p)), `${state}: a hidden duplicate with the real item changed`);
    assert.ok(landingProblems(hiddenDuplicate, state, facts).length >= 1, `${state}: the whole landing check finds it`);
    const reordered = page.replace(items[0], "\u0000").replace(items[1], items[0]).replace("\u0000", items[1]);
    assert.deepEqual(missingWords(reordered, FILM_LIST).missing, [], `${state}: the presence test is satisfied by a reordered list`);
    assert.ok(landingProblems(reordered, state, facts).length >= 1, `${state}: a reordered list is found`);
  }
  // review finding 9: a limitation moved to the protections, an unapproved claim added, and the full-limits link back inside the
  // middle column. Every phrase is still on the page in each, so the presence test is blind to them; the ordered full text is not.
  const malware = "<li>Malware on your PC while a vault is open: it can read what Petalock can.</li>";
  assert.ok(html.includes(malware));
  const moved = html.replace(malware, "").replace("<h3>Protects against</h3><ul>", `<h3>Protects against</h3><ul>${malware}`);
  assert.notEqual(moved, html);
  assert.deepEqual(missingWords(moved, LANDING_WORDS.common).missing, [], "the old presence test passes a limitation moved under 'Protects against'");
  assert.ok(landingProblems(moved, "release", facts).some((p) => /differ from the design's/.test(p)), "the moved limitation is found");
  const appended = html.replace("</main>", "<p>Petalock has been fully audited.</p></main>");
  assert.deepEqual(missingWords(appended, LANDING_WORDS.common).missing, [], "the old presence test passes an appended claim");
  assert.ok(landingProblems(appended, "release", facts).some((p) => /differ from the design's/.test(p)), "the appended claim is found");
  const linkParagraph = /<p class="all">[\s\S]*?<\/p>/.exec(html)?.[0];
  assert.ok(linkParagraph, "the full-limits link paragraph");
  const inMiddle = html.replace(linkParagraph, "").replace("</ul>", `</ul>${linkParagraph}`);
  assert.ok(landingProblems(inMiddle, "release", facts).some((p) => /differ from the design's/.test(p)), "the link moved back before 'Not in this preview' is found");
  // and after the three columns, as designed (finding 11): the link follows the last disclosure of the third column
  assert.ok(html.indexOf('class="all"') > html.indexOf("Windows 11 only."), "the full-limits link comes after the last disclosure group");
  assert.ok(/<\/div>\s*<p class="all">/.test(html), "the link paragraph follows the closed columns");
  // the state decides the meta line and the button's target, nothing else: the two pages differ only there
  const strip = (h) => norm(stripComments(h));
  assert.notEqual(strip(read(release.outDir, LANDING)), strip(read(soon.outDir, LANDING)));
  const dropState = (h) => strip(h).replace(/Free and open source · (Version [\d.]+ · Windows 11, 64-bit|Windows 11, 64-bit · The first preview isn't out yet\.)/g, "META").replace(/href="\/download\/(start\/)?"/g, 'href="DL"');
  assert.equal(dropState(read(release.outDir, LANDING)), dropState(read(soon.outDir, LANDING)), "only the meta line and the download button's address differ between the two states");
});

/**
 * Whether any `<a>` of the page `file` (with this `html`) leads to the start page, by the link's resolved path (so
 * "/download/start/#main" or "?x" is the start page too). A relative link is resolved against its own page's address, as a
 * browser does (`start/` on /download/ is the start page; `download/start/` there is not); a link that is only a fragment ("#main",
 * the skip link) stays in the same document and is the page's own, not a link to the page from elsewhere.
 */
function linksStart(html, file) {
  const base = `https://site.invalid${pathOf(file)}`;
  return tags(html).some((t) => t.name === "a" && t.attrs.href !== undefined && !t.attrs.href.startsWith("#") && new URL(t.attrs.href, base).pathname.replace(/index\.html$/, "").replace(/\/?$/, "/") === "/download/start/");
}

test("landing_never_links_an_installer", async () => {
  const { release, soon } = await built();
  const check = (html, state) => {
    const problems = [];
    const links = tags(html).filter((t) => t.name === "a");
    for (const a of links) {
      if (a.attrs.href?.includes("/releases") || a.attrs.href?.includes("Petalock_") || a.attrs.href?.includes(".exe")) problems.push(`links ${a.attrs.href}`);
    }
    if (!links.some((a) => a.attrs.href === "/download/")) problems.push("no link to /download/");
    const buttons = links.filter((a) => /\bbtn\b/.test(a.attrs.class ?? ""));
    if (buttons.length < 2) problems.push(`only ${String(buttons.length)} buttons`);
    const allowed = state === "release" ? ["/download/start/", "/guide/"] : ["/download/", "/guide/"];
    for (const b of buttons) if (!allowed.includes(b.attrs.href)) problems.push(`a button goes to ${String(b.attrs.href)}`);
    if (!buttons.some((b) => b.attrs.href === allowed[0])) problems.push("no download button");
    return problems;
  };
  assert.deepEqual(check(read(release.outDir, LANDING), "release"), [], "the release-state build, where an installer address exists to leak");
  assert.deepEqual(check(read(soon.outDir, LANDING), "soon"), []);
  // the check fires: the installer's address on the button, a releases link, a button to the wrong page, and no change at all
  const html = read(release.outDir, LANDING);
  assert.ok(check(html.replace('href="/download/start/"', `href="${INSTALLER_URL}"`), "release").some((p) => /links https:/.test(p)), "the installer on the button");
  assert.ok(check(html.replace(`href="${GITHUB}"`, `href="${GITHUB}/releases"`), "release").some((p) => /\/releases/.test(p)), "a link to the releases list");
  assert.ok(check(html.replace('href="/download/start/"', 'href="/download/"'), "release").length >= 1, "the release state's button sent to the download page");
  assert.ok(check(read(soon.outDir, LANDING).replace('<a class="btn" href="/download/">', '<a class="btn" href="/download/start/">'), "soon").length >= 1, "the start page offered before the release");
  assert.deepEqual(check(`${html}\n`, "release"), []);
  // the installer's address is on the download page and the start page only
  for (const file of PAGES) {
    assert.equal(read(release.outDir, file).includes("/releases/download/"), file === DOWNLOAD || file === START, `${file}: where the installer's address is`);
    assert.equal(read(soon.outDir, file).includes("/releases/download/"), false, `${file}: no installer address before the release`);
  }
  // before the first release nothing links the start page
  // (review finding 12: by the link's resolved path, so "/download/start/#main" or "?x" is the start page too)
  for (const file of PAGES) assert.equal(linksStart(read(soon.outDir, file), file), false, `${file} links the start page before the release`);
  const soonLanding = read(soon.outDir, LANDING);
  for (const planted of ["/download/start/#main", "/download/start/?x=1", "/download/start", "/download/start/index.html#a"]) {
    assert.equal(linksStart(soonLanding.replace("</main>", `<p><a href="${planted}">x</a></p></main>`), LANDING), true, `a planted link ${planted}`);
  }
  assert.equal(linksStart(soonLanding, LANDING), false, "no change is quiet");
  assert.equal(linksStart(read(release.outDir, LANDING), LANDING), true, "in the release state the landing page does link it");
});

test("landing_is_built_as_designed", async () => {
  // what the words test cannot see: the images, the headings, the order, the classes the style sheet needs
  const { release } = await built();
  const html = read(release.outDir, LANDING);
  const all = tags(html);
  const body = all.find((t) => t.name === "body");
  assert.ok(/\blanding\b/.test(body.attrs.class ?? ""), "the landing class is on the body");
  for (const file of PAGES.filter((f) => f !== LANDING)) assert.equal(/<body[^>]*\blanding\b/.test(read(release.outDir, file)), false, `${file} must not carry the landing class`);
  const imgs = all.filter((t) => t.name === "img");
  assert.equal(imgs.length, 6, "six image elements: three screens and three close-ups (Task 13x: the opening is the video)");
  assert.deepEqual(imgs.map((i) => i.attrs.src), ["/img/item.png", "/img/item.png", "/img/files.png", "/img/files.png", "/img/backup.png", "/img/backup.png"]);
  assert.equal(new Set(imgs.map((i) => i.attrs.src)).size, 3, "three distinct tour pictures");
  for (const img of imgs) assert.deepEqual([img.attrs.width, img.attrs.height], ["1280", "800"], `${img.attrs.src}: its own size, so nothing jumps`);
  assert.deepEqual(imgs.map((i) => i.attrs.loading), Array(6).fill("lazy"), "the six tour images load lazily (the stage's video is not an image)");
  assert.equal(all.filter((t) => t.attrs.loading !== undefined && t.name !== "img").length, 0);
  // the stage is a figure holding the player in the window, the caption and its list in the figcaption (the figure's last child);
  // the two media files are named once each, and nothing names the old opening picture
  const stage = descendants(readTree(html)).map(({ node }) => node).find((node) => node.name === "figure" && classesOf(node).includes("stage"));
  assert.ok(stage, "the stage is a figure");
  assert.deepEqual(elementsOf(stage).map((n) => `${n.name}.${classesOf(n).join(".")}`), ["div.stage-blue", "figcaption.cap"], "the stage is the blue area, then the figcaption");
  const [blue] = elementsOf(stage);
  assert.deepEqual(elementsOf(blue).map((n) => `${n.name}.${classesOf(n).join(".")}`), ["div.win"]);
  assert.deepEqual(elementsOf(elementsOf(blue)[0]).map((n) => `${n.name}.${classesOf(n).join(".")}`), ["video.film"], "the player takes the window's place of the opening picture");
  assert.deepEqual([...html.matchAll(/\/media\/[a-z0-9.-]+/g)].map((m) => m[0]), [`/media/${COVER_NAME}`, `/media/${FILM_NAME}`], "the cover and the video are each named once");
  assert.equal(html.includes("/img/vault.png"), false, "nothing names the old opening picture");
  // the three scenes: an <h2> each (the tour has no heading of its own), the text before the images in every scene, the close-up second
  const scenes = html.split('<article class="scene').slice(1).map((chunk) => chunk.split("</article>")[0]);
  assert.equal(scenes.length, 3);
  for (const [i, scene] of scenes.entries()) {
    assert.ok(/<h2[ >]/.test(scene.split("<img")[0]), `scene ${String(i)}: its <h2> comes before its images`);
    assert.ok(scene.indexOf("<p") < scene.indexOf("<img"), `scene ${String(i)}: its text comes before its images`);
    assert.equal((scene.match(/<img/g) ?? []).length, 2, `scene ${String(i)}: a screen and its close-up`);
  }
  assert.deepEqual([...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => norm(m[1])), ["Passwords, hidden until you ask", "Real files, next to the logins", "Backups you can test", "Made for every day", "The fine print, up front", "How it's built"]);
  assert.equal(/<h3[^>]*>\s*(Passwords, hidden|Real files|Backups you)/.test(html), false, "the tour's scene headings are h2, not h3");
  // each close-up has a class of its own (the style sheet gives it its region); no inline numbers
  assert.equal(all.filter((t) => t.attrs.style !== undefined).length, 0);
  const zoomClasses = [...html.matchAll(/<div class="(zoom [^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(zoomClasses).size, 3, `three close-ups, each with its own class: ${JSON.stringify(zoomClasses)}`);
  // the brand is the current page's link; the opening's headline has its break
  assert.ok(/<a class="brand" href="\/" aria-current="page">/.test(html));
  assert.ok(/Passwords, keys and files\.<br>/.test(html), "the headline's line break (dropped on a phone by the style sheet)");
});

/** The start page's words, by state. The "Before you open it" paragraphs are compared with the download page's step, below. */
const START_WORDS = {
  common: ["Back to the download page · Read the guide"],
  release: (v) => [
    ...START_WORDS.common,
    "Your download is starting",
    `Petalock ${v.version} for Windows 11, 64-bit · ${v.size}. Didn't start? Download it here.`,
    "Early preview · Unsigned and not independently audited.",
    "Before you open it",
    "Check the file first (optional)",
    "If this download came from petalock.arielmaningas.com or Petalock's GitHub releases, you can skip this. A copy you got anywhere else: download it again from here, or check it against the fingerprint for its version before you open it. Step 2 on the download page shows how, in about a minute.",
  ],
  soon: ["The first preview isn't out yet", "When it is, this page starts the download.", "Go to the download page"],
};

/** The paragraphs of the download page's "Open it" step (without its heading) and the start page's "Before you open it" section, as written. */
const openStepOf = (downloadHtml) => /<li id="open">([\s\S]*?)<\/li>/.exec(downloadHtml)?.[1].replace("<h3>Open it</h3>", "") ?? "";
const beforeYouOpenOf = (startHtml) => /<h2>Before you open it<\/h2>([\s\S]*?)<h2>Check the file first \(optional\)<\/h2>/.exec(startHtml)?.[1] ?? "";
/** The one permitted change on the start page to APPROVED_OPEN_STEP (defined once, with the page's words): step 2 is named as a page and linked to it. */
const OPEN_STEP_NAMED = "it printed True in step 2,";
const OPEN_STEP_ON_START = "it printed True in step 2 on the download page,";
const approvedOpenStepOnStart = () => APPROVED_OPEN_STEP.map((p) => p.replace(OPEN_STEP_NAMED, OPEN_STEP_ON_START));
/** The paragraphs of an HTML fragment, each as the words a visitor reads. */
const paragraphsOf = (fragment) => [...fragment.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => visibleText(m[1]));
/** What differs between the two, `[]` when only the named change does: "step 2" becomes "step 2 on the download page", linked to /download/#check. */
function openStepProblems(downloadHtml, startHtml) {
  const step = openStepOf(downloadHtml);
  const section = beforeYouOpenOf(startHtml);
  if (!step.includes("<p") || !section.includes("<p")) return ["a section was not found"];
  const named = "it printed True in step 2,";
  if (!step.includes(named)) return [`the download page's step lost "${named}"`];
  const problems = [];
  // each page against the pinned paragraphs (paragraph by paragraph, and the whole text, so words outside a paragraph are seen too)
  const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  if (!same(paragraphsOf(step), APPROVED_OPEN_STEP) || visibleText(step) !== APPROVED_OPEN_STEP.join(" ")) problems.push("the download page's step is not the approved paragraphs");
  if (!same(paragraphsOf(section), approvedOpenStepOnStart()) || visibleText(section) !== approvedOpenStepOnStart().join(" ")) problems.push("the start page's text is not the approved paragraphs with the one named change");
  // and the two pages' markup (the links and the bold stop rule included) differ only by that change and its link
  const want = step.replace(named, 'it printed True in <a href="/download/#check">step 2 on the download page</a>,');
  if (norm(want) !== norm(section)) problems.push("the start page's text is not the download page's step with the one named change");
  return problems;
}

/** The words of the start page's footer, in order. */
const START_FOOTER_WORDS = ["Petalock", "Release notes · Older versions · Source code · Security policy", "Petalock is free and open source (MIT). Made by Ariel Maningas."];
/**
 * The start page's complete words in order (review finding 9): a word list that only checks presence lets an added line of
 * installer guidance, or a stop rule moved after Run anyway, through. The "Before you open it" text is the pinned approved
 * "Open it" step with the one named change (not the download page's own, which a change to both pages would move together).
 */
function startExpectedWords(state, facts) {
  return state === "release"
    ? [
        "Skip to content", "PetalockDownloadGuideSource code", "Your download is starting",
        `Petalock ${facts.version} for Windows 11, 64-bit · ${facts.size}. Didn't start? Download it here.`,
        "Early preview · Unsigned and not independently audited.", "Before you open it",
        approvedOpenStepOnStart().join(" "),
        "Check the file first (optional)", START_WORDS.release(facts).at(-1), "Back to the download page · Read the guide", ...START_FOOTER_WORDS,
      ]
    : ["Skip to content", "PetalockDownloadGuideSource code", "The first preview isn't out yet", "When it is, this page starts the download.", "Go to the download page", ...START_FOOTER_WORDS];
}

test("start_page_starts_the_verified_download", async () => {
  const { release, soon } = await built();
  const facts = releaseFacts();
  const page = read(release.outDir, START);
  const early = read(soon.outDir, START);
  // the words, both states
  assert.deepEqual(missingWords(page, START_WORDS.release(facts)).missing, []);
  assert.deepEqual(missingWords(early, START_WORDS.soon).missing, []);
  assert.equal(titleOf(page), "Petalock: your download is starting");
  assert.equal(titleOf(early), "Petalock: the first preview isn't out yet");
  assert.deepEqual([...page.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => norm(m[1])), ["Your download is starting"]);
  assert.deepEqual([...early.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => norm(m[1])), ["The first preview isn't out yet"]);
  // exactly one refresh, at delay 0, to the verified installer address (the one the download page's button uses); none before the release
  const refreshes = (html) => tags(html).filter((t) => t.name === "meta" && /^refresh$/i.test(t.attrs["http-equiv"] ?? ""));
  assert.deepEqual(refreshes(page).map((t) => t.attrs.content), [`0;url=${INSTALLER_URL}`]);
  assert.deepEqual(refreshes(early), []);
  for (const file of PAGES.filter((f) => f !== START)) assert.deepEqual(refreshes(read(release.outDir, file)), [], `${file} holds a refresh`);
  const buttons = tags(read(release.outDir, DOWNLOAD)).filter((t) => t.name === "a" && t.attrs.href?.includes("/releases/download/")).map((t) => t.attrs.href);
  assert.deepEqual(buttons, [INSTALLER_URL, INSTALLER_URL], "the download page's two buttons carry the same address");
  // the fallback link is the same address, and the heading, the version line and the link are inside <main>
  const fallback = tags(page).filter((t) => t.name === "a" && t.attrs.href === INSTALLER_URL);
  assert.equal(fallback.length, 1, "one fallback link");
  assert.equal(early.includes("/releases/download/"), false, "no installer address anywhere before the release");
  const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(page)?.[1] ?? "";
  assert.ok(main.includes("<h1") && main.includes("Your download is starting") && main.includes(`href="${INSTALLER_URL}"`) && main.includes("for Windows 11, 64-bit"), "the heading, the version line and the fallback link are inside <main>");
  const header = /<header[^>]*>([\s\S]*?)<\/header>/.exec(page)?.[1] ?? "";
  assert.ok(header.includes("<nav") && !/<h1|<p[ >]/.test(header), "the header holds only the top bar");
  // search engines: noindex in both states; no aria-current on it (this page is not /download/)
  for (const html of [page, early]) {
    assert.ok(tags(html).some((t) => t.name === "meta" && t.attrs.name === "robots" && t.attrs.content === "noindex"), "noindex");
    assert.equal(html.includes("aria-current"), false, "no aria-current on the start page");
    assert.ok(tags(html).some((t) => t.name === "a" && t.attrs.href === "/download/" && /\bhere\b/.test(t.attrs.class ?? "")), "Download is drawn as the current section");
  }
  // the "Before you open it" text equals the download page's "Open it" step apart from the named change (both states of the download page)
  assert.deepEqual(openStepProblems(read(release.outDir, DOWNLOAD), page), []);
  assert.deepEqual(openStepProblems(read(soon.outDir, DOWNLOAD), page), [], "the soon state's download page has the same step");
  assert.ok(openStepProblems(read(release.outDir, DOWNLOAD), page.replace("Choose to keep it, and only for that notice.", "Choose to keep it.")).length >= 1, "a drifted word on the start page is found");
  assert.ok(openStepProblems(read(release.outDir, DOWNLOAD).replace("Choose to keep it, and only for that notice.", "Choose to keep it."), page).length >= 1, "a drifted word on the download page is found");
  assert.ok(openStepProblems(read(release.outDir, DOWNLOAD), page.replace("step 2 on the download page</a>", "step 2</a>")).length >= 1, "the named change is part of it");
  assert.ok(openStepProblems(read(release.outDir, DOWNLOAD), "").length >= 1, "an empty page is not equal");
  // the words fire: one changed word in each state
  assert.ok(missingWords(page.replace("Your download is starting", "Your download starts"), START_WORDS.release(facts)).missing.length >= 1);
  assert.ok(missingWords(early.replace("When it is, this page starts the download.", "When it is, this starts the download."), START_WORDS.soon).missing.length === 1);
  // review finding 9: the start page's complete words, in order, in both states (a word list that only checks presence lets
  // an added line of installer guidance, or a stop rule moved after Run anyway, through)
  const startExpected = (state) => startExpectedWords(state, facts);
  assert.deepEqual(fullTextProblems(page, startExpected("release")), []);
  assert.deepEqual(fullTextProblems(early, startExpected("soon")), []);
  assert.ok(fullTextProblems(page.replace("</main>", "<p>Turn off Windows Defender first.</p></main>"), startExpected("release")).length === 1, "an added line of installer guidance");
  assert.ok(fullTextProblems(early.replace("</main>", "<p>Download it from a mirror.</p></main>"), startExpected("soon")).length === 1, "an added line before the release");
  const stopP = /<p class="stop"><strong>[\s\S]*?<\/strong><\/p>/.exec(page)[0];
  assert.ok(fullTextProblems(page.replace(stopP, "").replace("<h2>Check the file first (optional)</h2>", `${stopP}<h2>Check the file first (optional)</h2>`), startExpected("release")).length === 1, "the stop rule moved after Run anyway");
  assert.ok(fullTextProblems(page.replace("Check the file first (optional)", "Check the file first"), startExpected("release")).length === 1, "a changed heading");
  // a second release gives its own address (nothing of the first)
  const second = await build(choose(TAG2), fakeGithub(() => {}, { tag: TAG2, bytes: INSTALLER2_BYTES }));
  const secondPage = read(second.outDir, START);
  assert.deepEqual(refreshes(secondPage).map((t) => t.attrs.content), [`0;url=${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`]);
  assert.equal(secondPage.includes(INSTALLER), false, "nothing of the first release");
  assert.ok(visibleText(secondPage).includes(`Petalock ${VERSION2} for Windows 11, 64-bit`));
});

test("download_page_lives_at_download", async () => {
  const { release, soon } = await built();
  for (const where of [release, soon]) {
    const html = read(where.outDir, DOWNLOAD);
    // the steps are on the download page and no longer on the landing page
    assert.ok(idsOf(html).includes("check") && idsOf(html).includes("open"), "step 2 and step 3 keep their anchors under /download/");
    assert.equal(idsOf(read(where.outDir, LANDING)).includes("check"), false, "the landing page is not the download page");
    assert.deepEqual(openingProblems(html), []);
    assert.equal(titleOf(html), "Petalock: download for Windows");
    // its brand links to the landing page; "Download" is its current page's link
    assert.ok(/<a class="brand" href="\/">/.test(html), "the brand goes to /");
    assert.equal(tags(html).filter((t) => t.attrs["aria-current"] !== undefined).length, 1);
    assert.ok(tags(html).some((t) => t.name === "a" && t.attrs.href === "/download/" && t.attrs["aria-current"] === "page"));
    // the one word change
    const text = visibleText(html);
    assert.ok(text.includes("No outside security firm has checked Petalock's code, and none is planned. The code is public, so anyone can read it."));
    assert.equal(text.includes("Petalock's code yet"), false, "the old 'yet' is gone");
  }
});

test("top_bar_has_three_links_on_every_page", async () => {
  const { release, soon } = await built();
  // the current page's link: the brand on the landing page, Download on the download page, Guide on the guide; none on the other two
  const current = { [LANDING]: "Petalock", [DOWNLOAD]: "Download", "guide/index.html": "Guide", [START]: null, "404.html": null };
  const problems = (html, file) => {
    const out = [];
    const nav = /<nav class="top" aria-label="Main">([\s\S]*?)<\/nav>/.exec(html)?.[1];
    if (nav === undefined) return ["no top bar"];
    const links = [...nav.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({ label: norm(decode(m[2].replace(/<[^>]*>/g, ""))), href: /href="([^"]*)"/.exec(m[1])?.[1], current: /aria-current="page"/.test(m[1]) }));
    if (JSON.stringify(links.map((l) => [l.label, l.href])) !== JSON.stringify([["Petalock", "/"], ["Download", "/download/"], ["Guide", "/guide/"], ["Source code", GITHUB]])) out.push(`links: ${JSON.stringify(links)}`);
    if (/hide-s/.test(html)) out.push("a hide-s class is left");
    const marked = links.filter((l) => l.current).map((l) => l.label);
    if (JSON.stringify(marked) !== JSON.stringify(current[file] === null ? [] : [current[file]])) out.push(`aria-current on ${JSON.stringify(marked)}`);
    if ((html.match(/aria-current/g) ?? []).length !== marked.length) out.push("aria-current somewhere else on the page");
    return out;
  };
  let looked = 0;
  for (const where of [release, soon]) {
    for (const file of PAGES) {
      assert.deepEqual(problems(read(where.outDir, file), file), [], file);
      looked += 1;
    }
  }
  assert.equal(looked, 10);
  // the check fires: a missing link, a wrong target, a leftover hide-s, a second aria-current, none at all, and no change
  const guide = read(release.outDir, "guide/index.html");
  assert.ok(problems(guide.replace('<a href="/guide/" aria-current="page">Guide</a>', ""), "guide/index.html").length >= 1, "a missing Guide link");
  assert.ok(problems(guide.replace('<a href="/download/">Download</a>', '<a href="/">Download</a>'), "guide/index.html").length >= 1, "Download to the wrong page");
  assert.ok(problems(guide.replace('<a href="/guide/" aria-current="page">', '<a class="hide-s" href="/guide/" aria-current="page">'), "guide/index.html").length >= 1, "a leftover hide-s");
  assert.ok(problems(guide.replace('<a href="/download/">', '<a href="/download/" aria-current="page">'), "guide/index.html").length >= 1, "two links marked current");
  assert.ok(problems(guide.replace(' aria-current="page"', ""), "guide/index.html").length >= 1, "no link marked current");
  assert.ok(problems(read(release.outDir, START).replace('<a class="here" href="/download/">', '<a class="here" href="/download/" aria-current="page">'), START).length >= 1, "the start page must not mark Download current");
  assert.ok(problems(read(release.outDir, "404.html"), "guide/index.html").length >= 1, "the other page's expectation does not fit");
  assert.deepEqual(problems(guide, "guide/index.html"), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 13x: the video and its cover

/**
 * The size of a JPEG from its first frame header, after checking that it starts and ends as a whole JPEG does. Throws (an assertion)
 * for anything else: a PNG, a cut-off file, a file with no frame header.
 */
function jpegSize(bytes) {
  assert.ok(bytes.length > 8 && bytes[0] === 0xff && bytes[1] === 0xd8, "a JPEG starts with FFD8");
  assert.ok(bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9, "a whole JPEG ends with FFD9");
  const frames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let at = 2;
  while (at + 4 < bytes.length) {
    assert.equal(bytes[at], 0xff, `a marker at byte ${String(at)}`);
    const marker = bytes[at + 1];
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else if (frames.has(marker)) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    else if (marker === 0xda) break;
    else at += 2 + bytes.readUInt16BE(at + 2);
  }
  return assert.fail("a JPEG with no frame header");
}

/** What the landing page names for the video and its cover: the cover from the player's `poster`, the video from its `<source>`. */
function mediaAddressesOf(html) {
  const found = descendants(readTree(html));
  const one = (name) => {
    const list = found.filter(({ node }) => node.name === name);
    assert.equal(list.length, 1, `exactly one <${name}> on the landing page`);
    return list[0].node;
  };
  return { poster: one("video").attrs.poster, source: one("source").attrs.src };
}

/** A build of `releaseText`'s state with the given files of `site/media` replaced (name -> bytes), through the build's own function. */
async function buildWithMedia(releaseText, replaced) {
  const { buildSite } = await lib();
  const where = siteWith(releaseText);
  for (const [name, bytes] of Object.entries(replaced)) writeFileSync(join(where.siteDir, "media", name), bytes);
  const result = await buildSite({ siteDir: where.siteDir, outDir: where.outDir, fetch: fakeGithub().fetch });
  return { ...where, result };
}

test("the_film_is_the_chosen_file", async () => {
  const { release, soon } = await built();
  const film = readFileSync(FILM_FILE);
  const cover = readFileSync(COVER_FILE);
  // the source files: the video is the pinned file, the cover a whole 1920x1080 JPEG (the identity checks run on the prepared files)
  assert.equal(film.length, FILM_SIZE, "the video's size");
  assert.equal(sha256(film), FILM_SHA, "the video is the pinned file");
  assert.deepEqual(jpegSize(cover), { width: 1920, height: 1080 }, "the cover is 1920x1080");
  // the checks fire: one changed byte, one more byte, a PNG, a cut-off cover, a cover of another size, a cover with no end
  const flipped = Buffer.from(film);
  flipped[flipped.length >> 1] ^= 0xff;
  assert.notEqual(sha256(flipped), FILM_SHA, "a changed byte is another hash");
  assert.notEqual(sha256(Buffer.concat([film, Buffer.from([0])])), FILM_SHA, "one more byte is another hash");
  assert.throws(() => jpegSize(readFileSync(join(IMAGES_DIR, "item.png"))), /FFD8/, "a PNG is not a JPEG");
  assert.throws(() => jpegSize(cover.subarray(0, cover.length - 2)), /FFD9/, "a cover cut off at its end");
  assert.throws(() => jpegSize(cover.subarray(0, 100)), /FFD9/, "a cover cut off near its start");
  const frameAt = cover.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frameAt > 0, "the cover has a baseline frame header to plant a size in");
  const small = Buffer.from(cover);
  small.writeUInt16BE(1280, frameAt + 7);
  assert.deepEqual(jpegSize(small), { width: 1280, height: 1080 }, "a cover of another width reads as it is");
  // every built file is its source, byte for byte, in both states; each page names the version of the bytes the build wrote
  for (const [state, where] of [["release", release], ["soon", soon]]) {
    const wroteFilm = readFileSync(join(where.outDir, "media", FILM_NAME));
    const wroteCover = readFileSync(join(where.outDir, "media", COVER_NAME));
    assert.ok(wroteFilm.equals(film), `${state}: media/${FILM_NAME} is the source file`);
    assert.ok(wroteCover.equals(cover), `${state}: media/${COVER_NAME} is the source file`);
    assert.deepEqual(mediaAddressesOf(read(where.outDir, LANDING)), { poster: `/media/${COVER_NAME}?v=${versionOf(cover)}`, source: `/media/${FILM_NAME}?v=${versionOf(film)}` }, `${state}: the landing page's addresses, worked out from the source bytes`);
    assert.deepEqual(mediaAddressesOf(read(where.outDir, LANDING)), { poster: coverAddress(versionOf(wroteCover)), source: filmAddress(versionOf(wroteFilm)) }, `${state}: and the version is that of the bytes written`);
    assert.match(versionOf(film), /^[0-9a-f]{12}$/);
    assert.equal(versionOf(film), FILM_SHA.slice(0, 12), "the video's version is the first 12 hex digits of the pinned hash");
  }
  // changing one temporary input at a time changes only its own address, to the value worked out from the new bytes, in both states
  const changedFilm = Buffer.concat([film, Buffer.from("MU-another video")]);
  const changedCover = Buffer.concat([cover, Buffer.from("MU-another cover")]);
  for (const [what, replaced, expected] of [
    ["the video", { [FILM_NAME]: changedFilm }, { poster: coverAddress(versionOf(cover)), source: filmAddress(versionOf(changedFilm)) }],
    ["the cover", { [COVER_NAME]: changedCover }, { poster: coverAddress(versionOf(changedCover)), source: filmAddress(versionOf(film)) }],
  ]) {
    for (const [state, text] of [["release", choose(TAG)], ["soon", '{"tag": null}\n']]) {
      const where = await buildWithMedia(text, replaced);
      const named = mediaAddressesOf(read(where.outDir, LANDING));
      assert.deepEqual(named, expected, `${state}: only ${what}'s address changed`);
      for (const [name, bytes] of Object.entries(replaced)) assert.ok(readFileSync(join(where.outDir, "media", name)).equals(bytes), `${state}: the changed ${name} is what was written`);
      assert.notEqual(named.source === filmAddress() && named.poster === coverAddress(), true, `${state}: a changed input changed an address`);
      // the guard follows the same rule: the versions of the changed bytes are clean, the old versions are a stale address
      const versions = { film: versionOf(replaced[FILM_NAME] ?? film), cover: versionOf(replaced[COVER_NAME] ?? cover) };
      const release2 = where.result.release;
      assert.deepEqual(checkNothingFromElsewhere(where.outDir, { release: release2, media: versions }).faults, [], `${state}: ${what} changed: the guard accepts the new versions`);
      assert.ok(checkNothingFromElsewhere(where.outDir, { release: release2 }).faults.some((f) => /poster is|src is/.test(f)), `${state}: ${what} changed: the guard refuses the old versions`);
    }
  }
});

test("the_media_are_read_as_regular_files_before_anything_is_rendered", async () => {
  const { buildSite } = await lib();
  const none = fakeGithub();
  const dot = (name) => name.replace(/\./g, "\\.");
  // the unchanged fixture builds first, so each refusal below is about its planted fault
  const control = siteWith('{"tag": null}\n');
  await buildSite({ siteDir: control.siteDir, outDir: control.outDir, fetch: none.fetch });
  assert.ok(existsSync(join(control.outDir, "media", FILM_NAME)) && existsSync(join(control.outDir, "media", COVER_NAME)), "the control build has both files");
  const outsideMedia = tempDir("media-outside-");
  cpSync(MEDIA_DIR, outsideMedia, { recursive: true });
  let fileLink = "not tried";
  for (const name of [FILM_NAME, COVER_NAME]) {
    const file = `site/media/${name}`;
    const gone = new RegExp(`${dot(file)} is missing or not a regular file`);
    await refused('{"tag": null}\n', none, gone, (siteDir) => rmSync(join(siteDir, "media", name)));
    await refused('{"tag": null}\n', none, new RegExp(`${dot(file)} is missing or not a regular file \\(it is a link or a folder\\)`), (siteDir) => {
      rmSync(join(siteDir, "media", name));
      mkdirSync(join(siteDir, "media", name));
    });
    // a junction where the file belongs, to a folder (needs no privilege), and a file link where this account may make one
    await refused('{"tag": null}\n', none, new RegExp(`${dot(file)} is missing or not a regular file \\(it is a link or a folder\\)`), (siteDir) => {
      rmSync(join(siteDir, "media", name));
      symlinkSync(outsideMedia, join(siteDir, "media", name), "junction");
    });
    try {
      await refused('{"tag": null}\n', none, new RegExp(`${dot(file)} is missing or not a regular file \\(it is a link or a folder\\)`), (siteDir) => {
        rmSync(join(siteDir, "media", name));
        symlinkSync(join(outsideMedia, name), join(siteDir, "media", name), "file");
      });
      fileLink = "refused";
    } catch (error) {
      if (error?.code === "EPERM" || error?.code === "EACCES") fileLink = "this account may not make file links";
      else throw error;
    }
    // the release state refuses the same way (the release is resolved first, and nothing is written when the media are not right)
    await refused(choose(TAG), fakeGithub(), gone, (siteDir) => rmSync(join(siteDir, "media", name)));
  }
  console.log(`# media file symlink case: ${fileLink}`);
  // the folder itself: missing, a file, a junction to an otherwise valid tree
  await refused('{"tag": null}\n', none, /site\/media is missing or not a regular folder/, (siteDir) => rmSync(join(siteDir, "media"), { recursive: true }));
  await refused('{"tag": null}\n', none, /site\/media is not a regular folder/, (siteDir) => {
    rmSync(join(siteDir, "media"), { recursive: true });
    writeFileSync(join(siteDir, "media"), "MU");
  });
  await refused('{"tag": null}\n', none, /site\/media is not a regular folder/, (siteDir) => {
    rmSync(join(siteDir, "media"), { recursive: true });
    symlinkSync(outsideMedia, join(siteDir, "media"), "junction");
  });
  // they are read before anything is rendered: with a template gone as well, the refusal is about the media, not the page
  await refused('{"tag": null}\n', none, new RegExp(dot(`site/media/${FILM_NAME}`)), (siteDir) => {
    rmSync(join(siteDir, "index.html"));
    rmSync(join(siteDir, "media", FILM_NAME));
  });
  // a file beside them is never copied (the output lists exactly the two), and the unchanged control is still clean
  const beside = siteWith('{"tag": null}\n');
  for (const extra of ["other.mp4", "notes.txt", "a-day-of-client-work.mp4.bak", `${FILM_NAME}.webm`]) writeFileSync(join(beside.siteDir, "media", extra), "MU");
  await buildSite({ siteDir: beside.siteDir, outDir: beside.outDir, fetch: none.fetch });
  assert.deepEqual(walk(join(beside.outDir, "media")), [COVER_NAME, FILM_NAME], "only the two named files are published");
});

/** The server's answers to a plain GET and to three kinds of `Range` for `url` (a file of exactly `bytes`); `[]` when all are right. */
async function rangeProblems(url, bytes, type) {
  const problems = [];
  const size = bytes.length;
  const get = async (range) => {
    const res = await fetch(url, { headers: range === undefined ? {} : { range } });
    return { res, body: Buffer.from(await res.arrayBuffer()) };
  };
  const plain = await get();
  if (plain.res.status !== 200) problems.push(`a plain GET answered ${String(plain.res.status)}`);
  if (plain.res.headers.get("content-type") !== type) problems.push(`a plain GET's content type is ${String(plain.res.headers.get("content-type"))}, not ${type}`);
  if (plain.res.headers.get("accept-ranges") !== "bytes") problems.push("a plain GET does not say accept-ranges: bytes");
  if (!plain.body.equals(bytes)) problems.push(`a plain GET gave ${String(plain.body.length)} bytes that are not the file's ${String(size)}`);
  const first = await get("bytes=0-1023");
  if (first.res.status !== 206) problems.push(`bytes=0-1023 answered ${String(first.res.status)}, not 206`);
  if (first.res.headers.get("content-range") !== `bytes 0-1023/${String(size)}`) problems.push(`bytes=0-1023: content-range is ${String(first.res.headers.get("content-range"))}`);
  if (!first.body.equals(bytes.subarray(0, 1024))) problems.push(`bytes=0-1023 gave ${String(first.body.length)} bytes that are not the file's first 1,024`);
  const open = await get("bytes=1000-");
  if (open.res.status !== 206 || open.res.headers.get("content-range") !== `bytes 1000-${String(size - 1)}/${String(size)}` || !open.body.equals(bytes.subarray(1000))) problems.push(`bytes=1000- answered ${String(open.res.status)} ${String(open.res.headers.get("content-range"))} with ${String(open.body.length)} bytes`);
  const tail = await get("bytes=-100");
  if (tail.res.status !== 206 || tail.res.headers.get("content-range") !== `bytes ${String(size - 100)}-${String(size - 1)}/${String(size)}` || !tail.body.equals(bytes.subarray(size - 100))) problems.push(`bytes=-100 answered ${String(tail.res.status)} ${String(tail.res.headers.get("content-range"))} with ${String(tail.body.length)} bytes`);
  const past = await get(`bytes=${String(size)}-`);
  if (past.res.status !== 416 || past.res.headers.get("content-range") !== `bytes */${String(size)}`) problems.push(`a range past the end answered ${String(past.res.status)} ${String(past.res.headers.get("content-range"))}`);
  return problems;
}

test("the_test_server_answers_ranges_and_records_full_addresses", async () => {
  const { release } = await built();
  const server = await serve(release.outDir, { headers: parseHeaders(read(SITE, "_headers")) });
  try {
    const film = readFileSync(FILM_FILE);
    const cover = readFileSync(COVER_FILE);
    assert.equal(film.length, 9_245_777);
    // an ordinary GET gives 200 and all the bytes; bytes=0-1023 gives 206, "bytes 0-1023/9245777" and exactly those 1,024 bytes
    assert.deepEqual(await rangeProblems(`${server.origin}${filmAddress()}`, film, "video/mp4"), [], "the video");
    assert.deepEqual(await rangeProblems(`${server.origin}${coverAddress()}`, cover, "image/jpeg"), [], "the cover");
    const res = await fetch(`${server.origin}${filmAddress()}`, { headers: { range: "bytes=0-1023" } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 0-1023/9245777");
    assert.equal((await res.arrayBuffer()).byteLength, 1024);
    // the policy rides on the media answers too, and the page's own request is still answered as before
    assert.match(res.headers.get("content-security-policy") ?? "", /media-src 'self'/);
    const page = await fetch(`${server.origin}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
    await page.arrayBuffer();
    // the server records every request with its full address (path and query), method, range and answer; `requests` keeps the paths
    const seen = server.seen.filter((r) => r.target === filmAddress());
    assert.ok(seen.length >= 6, `the video's requests were recorded with their query: ${JSON.stringify(server.seen.slice(0, 3))}`);
    assert.deepEqual(seen.map((r) => r.status).slice(0, 3), [200, 206, 206]);
    assert.equal(seen[1].range, "bytes=0-1023");
    assert.equal(seen[0].method, "GET");
    assert.ok(server.requests.includes(`/media/${FILM_NAME}`), "`requests` still lists the path alone");
    // the checks fire: other bytes behind the address, a file cut short, and another type
    const other = Buffer.from(film);
    other[10] ^= 0xff;
    assert.notDeepEqual(await rangeProblems(`${server.origin}${filmAddress()}`, other, "video/mp4"), [], "other bytes are found");
    assert.notDeepEqual(await rangeProblems(`${server.origin}${filmAddress()}`, film.subarray(0, film.length - 1), "video/mp4"), [], "a file one byte short is found");
    assert.notDeepEqual(await rangeProblems(`${server.origin}${filmAddress()}`, film, "application/octet-stream"), [], "another type is found");
  } finally {
    await server.close();
  }
});

// The README (Task 13x): the video's upload on its own line straight under the status box, then the same caption and list as the
// site's own template, then vault.png and the table whose last cell is the new caption's second sentence.
const UPLOAD_PLACEHOLDER = "https://github.com/user-attachments/assets/00000000-0000-0000-0000-000000000000";
const UPLOAD_ADDRESS = /^https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** Markup compared without the white space between tags (a template writes it on one line, a README over several). */
const squashMarkup = (s) => s.replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
/** The stage's caption and list as the site's template writes them: what sits inside the `<figcaption>`, which has no placeholder. */
function templateCaptionBlock() {
  const inner = /<figcaption class="cap">([\s\S]*?)<\/figcaption>/.exec(readFileSync(join(SITE, "index.html"), "utf8"))?.[1];
  assert.ok(inner, "the template has its figcaption");
  assert.equal(/\{\{/.test(inner), false, "the figcaption has no placeholder, so the README can hold the same text");
  return inner;
}
/** What is wrong with the README's part of the video (`[]` when all is right); `block` is the template's caption and list. */
function readmeProblems(markdown, block) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const problems = [];
  const mentions = markdown.split("user-attachments/assets/").length - 1;
  const standalone = lines.flatMap((line, at) => (/^\s*https:\/\/github\.com\/user-attachments\/assets\//.test(line) ? [at] : []));
  if (standalone.length !== 1 || mentions !== 1) return [`${String(standalone.length)} standalone attachment lines and ${String(mentions)} mentions, not exactly one of each`];
  const [at] = standalone;
  const match = UPLOAD_ADDRESS.exec(lines[at]);
  if (match === null) problems.push(`the attachment line is not a lowercase-UUID address on its own: ${JSON.stringify(lines[at].slice(0, 120))}`);
  else if (/^[0-]+$/.test(match[1])) problems.push("the attachment address is the all-zero placeholder, not an upload address");
  const status = lines.findIndex((line) => line.startsWith("> **Status"));
  let end = status;
  while (status !== -1 && lines[end + 1]?.startsWith(">")) end += 1;
  if (status === -1) problems.push("no status box");
  else if (at !== end + 2 || lines[end + 1] !== "") problems.push(`the attachment is at line ${String(at + 1)}, not straight under the status box (its last line is ${String(end + 1)})`);
  let last = at + 2;
  while (last < lines.length && lines[last] !== "") last += 1;
  if (lines[at + 1] !== "" || squashMarkup(lines.slice(at + 2, last).join("\n")) !== squashMarkup(block)) problems.push(`the caption and list under the upload are not the site's template's: ${JSON.stringify(squashMarkup(lines.slice(at + 2, last).join("\n")).slice(0, 160))}`);
  const picture = lines.slice(last + 1, last + 4);
  if (picture[0] !== "![A vault with keys from a project's .env, logins and a note](docs/images/vault.png)" || picture[1] !== "") problems.push(`vault.png does not follow the list: ${JSON.stringify(picture[0])}`);
  const table = lines.slice(last + 3, last + 8);
  const cell = FILM_CAPTION.slice(FILM_CAPTION.indexOf("The client names"));
  if (table.join("\n") !== ["| | |", "|---|---|", "| ![A login open, its password hidden](docs/images/item.png) | ![A login with its attached files](docs/images/files.png) |", `| ![Settings: back up, test a backup, restore, export](docs/images/backup.png) | ${cell} |`].join("\n") + "\n") problems.push(`the table is not as designed: ${JSON.stringify(table.join("|").slice(0, 200))}`);
  return problems;
}

test("the_readme_embeds_the_video", async () => {
  const { release, soon } = await built();
  const block = templateCaptionBlock();
  // the README's block is the site's template's, and the template is what the built pages hold in both states
  for (const where of [release, soon]) {
    const built1 = /<figcaption class="cap">([\s\S]*?)<\/figcaption>/.exec(read(where.outDir, LANDING))?.[1];
    assert.equal(squashMarkup(built1 ?? ""), squashMarkup(block), "the built figcaption is the template's");
  }
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  // the structure is checked on the README with the placeholder replaced by an address built here (a lowercase UUID)
  const madeUp = `https://github.com/user-attachments/assets/${randomUUID()}`;
  assert.match(madeUp, UPLOAD_ADDRESS);
  const valid = readme.includes(UPLOAD_PLACEHOLDER) ? readme.replace(UPLOAD_PLACEHOLDER, madeUp) : readme;
  assert.deepEqual(readmeProblems(valid, block), [], "the README's structure with a real-looking address");
  assert.ok(valid.includes("What happens in the video") && valid.includes(FILM_CAPTION), "the README carries the caption and the summary");
  assert.equal(/\bfilm\b/i.test(valid.split("\n").slice(0, 40).join("\n").replace(/<[^>]*>/g, " ")), false, "the README's opening words say video, not film (a class name is not a word)");
  // planted, each alone on the valid README: the address moved above the status box, a changed list item, and the rest of the shape
  const addressLine = valid.split("\n").find((line) => UPLOAD_ADDRESS.test(line));
  assert.ok(addressLine, "the README has an attachment line");
  const without = valid.replace(`${addressLine}\n\n`, "");
  const planted = [
    ["the address moved above the status box", without.replace("> **Status", `${addressLine}\n\n> **Status`), /not straight under the status box/],
    ["the address two paragraphs down", without.replace("\n![A vault with keys", `\n${addressLine}\n\n![A vault with keys`), /not straight under the status box/],
    ["a changed list item", valid.replace("Ctrl+Shift+L", "Ctrl+Shift+K"), /not the site's template's/],
    ["a reordered list", valid.replace(`<li>${FILM_LIST[0]}</li>`, "<li>MU-first</li>").replace(`<li>${FILM_LIST[1]}</li>`, `<li>${FILM_LIST[0]}</li>`).replace("<li>MU-first</li>", `<li>${FILM_LIST[1]}</li>`), /not the site's template's/],
    ["a changed caption", valid.replace("music and no voice", "music and a voice"), /not the site's template's/],
    ["a list item missing", valid.replace(`<li>${FILM_LIST[2]}</li>`, ""), /not the site's template's/],
    ["a second address", valid.replace("\n## Download", `\n${addressLine}\n\n## Download`), /2 standalone attachment lines/],
    ["the address inside a sentence", valid.replace(addressLine, `Watch ${addressLine}`), /0 standalone attachment lines/],
    ["the address in capitals", valid.replace(addressLine, addressLine.toUpperCase().replace("HTTPS://GITHUB.COM/USER-ATTACHMENTS/ASSETS/", "https://github.com/user-attachments/assets/")), /not a lowercase-UUID address/],
    ["a bare id", valid.replace(addressLine, "https://github.com/user-attachments/assets/not-a-uuid"), /not a lowercase-UUID address/],
    ["the all-zero placeholder", valid.replace(addressLine, UPLOAD_PLACEHOLDER), /all-zero placeholder/],
    ["vault.png missing", valid.replace("![A vault with keys from a project's .env, logins and a note](docs/images/vault.png)", ""), /vault\.png does not follow/],
    ["the old table cell", valid.replace(`| ${FILM_CAPTION.slice(FILM_CAPTION.indexOf("The client names"))} |`, "| Every name, address and key in these pictures is made up. |"), /the table is not as designed/],
  ];
  for (const [what, text, want] of planted) {
    assert.notEqual(text, valid, `${what}: the planted change changed nothing`);
    const problems = readmeProblems(text, block);
    assert.ok(problems.some((p) => want.test(p)), `${what}: not found as expected: ${JSON.stringify(problems)}`);
  }
  assert.deepEqual(readmeProblems(`${valid}\n`, block), [], "no change at all is clean");
  assert.equal(readmeProblems("# Petalock\n", block).length, 1, "a README with no upload says so");
});

test("the_readme_attachment_has_an_upload_address", () => {
  // Checks the address's form (one standalone lowercase-UUID GitHub attachment line, straight under the status box) and that it is not
  // the all-zero placeholder. That it plays the right bytes is the signed-out download and hash check of the release record, not this test.
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.deepEqual(readmeProblems(readme, templateCaptionBlock()), []);
});

test("screenshots_come_from_docs_images", async () => {
  const { release } = await built();
  // the three files reach img/ byte for byte, and nothing else of docs/images does
  for (const name of IMAGE_FILES) assert.ok(readFileSync(join(release.outDir, "img", name)).equals(readFileSync(join(IMAGES_DIR, name))), `img/${name} is docs/images/${name}`);
  const extra = siteWith('{"tag": null}\n');
  writeFileSync(join(extra.root, "docs", "images", "extra.png"), "MU");
  const { buildSite } = await lib();
  await buildSite({ siteDir: extra.siteDir, outDir: extra.outDir, fetch: fakeGithub().fetch });
  assert.deepEqual(walk(join(extra.outDir, "img")), [...IMAGE_FILES].sort(), "an extra file in docs/images is not published");
  // Task 13x: docs/images/vault.png stays for the README, and no page shows it: the build neither publishes it nor needs it
  assert.ok(existsSync(join(IMAGES_DIR, "vault.png")), "vault.png is still in docs/images, for the README");
  assert.equal(existsSync(join(release.outDir, "img", "vault.png")), false, "vault.png is not published");
  const noVault = siteWith('{"tag": null}\n');
  rmSync(join(noVault.root, "docs", "images", "vault.png"));
  await buildSite({ siteDir: noVault.siteDir, outDir: noVault.outDir, fetch: fakeGithub().fetch });
  assert.deepEqual(walk(join(noVault.outDir, "img")), [...IMAGE_FILES].sort(), "a build without docs/images/vault.png still builds: nothing reads it");
  const none = fakeGithub();
  const wrong = async (what, edit, message) => {
    await refused('{"tag": null}\n', none, message, (siteDir) => edit(dirname(siteDir), siteDir)).catch((error) => {
      error.message = `${what}: ${error.message}`;
      throw error;
    });
  };
  const outside = tempDir("images-outside-");
  for (const name of IMAGE_FILES) cpSync(join(IMAGES_DIR, name), join(outside, name));
  // a missing file, one of each of the four
  for (const name of IMAGE_FILES) await wrong(`${name} missing`, (root) => rmSync(join(root, "docs", "images", name)), /docs\/images\/.*(missing|regular)/);
  // a folder where a file belongs (not a regular file)
  await wrong("a folder as a file", (root) => {
    rmSync(join(root, "docs", "images", "item.png"));
    mkdirSync(join(root, "docs", "images", "item.png"));
  }, /docs\/images\/item\.png.*(missing|regular)/);
  // docs/images as a junction to a complete folder elsewhere, and docs itself as a junction to a complete tree
  await wrong("docs/images a junction", (root) => {
    rmSync(join(root, "docs", "images"), { recursive: true });
    symlinkSync(outside, join(root, "docs", "images"), "junction");
  }, /docs\/images.*(regular|link|missing)/);
  await wrong("docs a junction", (root) => {
    const tree = tempDir("docs-outside-");
    cpSync(join(root, "docs"), tree, { recursive: true });
    rmSync(join(root, "docs"), { recursive: true });
    symlinkSync(tree, join(root, "docs"), "junction");
  }, /docs.*(regular|link|missing)/);
  await wrong("docs missing", (root) => rmSync(join(root, "docs"), { recursive: true }), /docs.*(missing|regular)/);
  // review finding 2: the folder that holds both site/ and docs/ is itself a junction to a complete tree (a custom --site path
  // under a linked folder): every check below it would pass, so it is checked first
  const real = siteWith('{"tag": null}\n');
  const holder = tempDir("linked-root-");
  const linkedRoot = join(holder, "linked-root");
  symlinkSync(real.root, linkedRoot, "junction");
  const fromLinked = fakeGithub();
  await assert.rejects(
    () => buildSite({ siteDir: join(linkedRoot, "site"), outDir: join(holder, "out"), fetch: fromLinked.fetch }),
    (error) => /folder that holds site\/ and docs\/|not a regular folder/.test(error.message) && error.name !== "AssertionError",
  );
  assert.equal(existsSync(join(holder, "out")), false, "a linked shared folder leaves no output");
  assert.deepEqual(fromLinked.calls, [], "and nothing was asked of GitHub");
  // the same tree reached by its real path builds (so the refusal above is about the link, not the tree)
  await buildSite({ siteDir: join(real.root, "site"), outDir: join(holder, "out-real"), fetch: fromLinked.fetch });
  assert.ok(existsSync(join(holder, "out-real", "img", "item.png")));
  let fileLink = "not tried";
  try {
    await wrong("a file symlink", (root) => {
      rmSync(join(root, "docs", "images", "item.png"));
      symlinkSync(join(outside, "item.png"), join(root, "docs", "images", "item.png"), "file");
    }, /docs\/images\/item\.png.*(regular|link|missing)/);
    fileLink = "refused";
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") fileLink = "this account may not make file links";
    else throw error;
  }
  console.log(`# screenshot file symlink case: ${fileLink}`);
  // and the same harness lets the unchanged copy through (so a refusal above is about the fault)
  const control = siteWith('{"tag": null}\n');
  await buildSite({ siteDir: control.siteDir, outDir: control.outDir, fetch: none.fetch });
  assert.ok(existsSync(join(control.outDir, "img", "item.png")));
});

test("live_checks_allow_exactly_the_installer_request", () => {
  // review finding 3: the release-state start page requests GitHub by itself; the live pass mark must say that is the one allowed
  // request off the site, and that everything else stays on the site's own address (not "no request to another site")
  const needs = ["every page resource (style sheet, fonts, screenshots) from the site's own address on all five pages", "the only request to another site the one the release-state start page makes by itself", "the verified installer's address on GitHub and the redirect GitHub answers it with, to its release storage"];
  const problems = (text) => {
    const flat = norm(text);
    return [...needs.filter((n) => !flat.includes(n)).map((n) => `missing: ${n}`), ...(/no request to another site(?! the one)/.test(flat) ? ["still says no request to another site"] : [])];
  };
  for (const file of ["RELEASING.md", "docs/releases/TEMPLATE.md"]) {
    const text = readFileSync(join(ROOT, file), "utf8");
    assert.deepEqual(problems(text), [], file);
    // the check fires on the old sentence, on the boundary taken out, and is quiet on no change
    assert.ok(problems(`${text}\nno request to another site\n`).some((p) => /still says/.test(p)), `${file}: the old sentence added back`);
    assert.ok(problems(norm(text).replace(needs[1], "no request to another site")).length >= 1, `${file}: the old wording`);
    assert.ok(problems(norm(text).replace(needs[2], "")).length >= 1, `${file}: the redirect not named`);
    assert.deepEqual(problems(`${text}\n`), []);
  }
});

test("site_redeploys_on_a_screenshot_change", () => {
  const text = siteYml();
  const { block } = wfTriggers(text);
  const push = wfUnder(block, block.findIndex((l) => l === "  push:"));
  assert.ok(wfList(push, "paths").includes("docs/images/**"), "a changed screenshot redeploys the site");
  // the check fires when the line is taken out, and on no change it passes
  wfRefuses(checkRunsOnlyFromMain, text, "      - docs/images/**\n", "");
  checkRunsOnlyFromMain(text);
});

test("stop_line_is_gone", async () => {
  // C3 change: neither wording of the stop sentence on any built page (both states) or in the four documents; "No independent
  // audit is planned." where the design adds it
  const { release, soon } = await built();
  const SENTENCES = ["Don't store real passwords in it yet", "Please don't keep your real passwords in it yet"];
  const flat = (s) => norm(s).replace(/[*`]/g, "");
  const gone = (text) => SENTENCES.filter((sentence) => flat(text).includes(sentence));
  const documents = Object.fromEntries(["README.md", "CHANGELOG.md", "SECURITY.md", "docs/GUIDE.md"].map((file) => [file, readFileSync(join(ROOT, file), "utf8")]));
  let looked = 0;
  for (const [name, where] of [["release", release], ["soon", soon]]) {
    for (const file of PAGES) {
      assert.deepEqual(gone(visibleText(read(where.outDir, file))), [], `${name} ${file}`);
      assert.deepEqual(gone(read(where.outDir, file)), [], `${name} ${file} (as written)`);
      looked += 1;
    }
  }
  for (const [file, text] of Object.entries(documents)) {
    assert.deepEqual(gone(text), [], file);
    looked += 1;
  }
  assert.equal(looked, 14);
  // "No independent audit is planned." where the design adds it
  const PLANNED = "No independent audit is planned.";
  const guideHtml = read(release.outDir, "guide/index.html");
  for (const [what, text] of [["CHANGELOG.md", documents["CHANGELOG.md"]], ["docs/GUIDE.md", documents["docs/GUIDE.md"]], ["the hosted guide", visibleText(guideHtml)], ["the hosted guide (soon)", visibleText(read(soon.outDir, "guide/index.html"))], ["SECURITY.md's opening", documents["SECURITY.md"].split("\n## ")[0]]]) {
    assert.ok(flat(text).includes(PLANNED), `${what} lacks "${PLANNED}"`);
  }
  assert.ok(flat(documents["README.md"]).includes("none is planned"), "the README already says none is planned");
  // the check fires: each wording planted in a page and in a document is found (also broken over two lines, as a Markdown file
  // wraps it, and with curly quotes), and no change is quiet
  for (const sentence of SENTENCES) {
    assert.deepEqual(gone(`${visibleText(guideHtml)} ${sentence}. More.`), [sentence], `a planted "${sentence}" in a page`);
    assert.deepEqual(gone(`${documents["README.md"]}\n\n> **${sentence}.**\n`), [sentence], `a planted "${sentence}" in a document`);
    assert.deepEqual(gone(sentence.replace("real passwords", "real\n  passwords")), [sentence], "a sentence broken over two lines is still found");
    assert.deepEqual(gone(sentence.replace("'", "’")), [sentence], "with a curly apostrophe");
  }
  assert.deepEqual(gone(visibleText(guideHtml)), []);
  assert.deepEqual(gone(documents["README.md"]), []);
  assert.ok(!flat(visibleText(guideHtml).replace(PLANNED, "")).includes(PLANNED), "the 'planned' check fires when the sentence is removed");
});

test("no_inline_style", async () => {
  // no built page has a <style> element or a style attribute (the Content Security Policy allows the one style sheet only)
  const { release, soon } = await built();
  const problems = (html) => tags(html).filter((t) => !t.closing && (t.name === "style" || t.attrs.style !== undefined)).map((t) => `<${t.name}${t.attrs.style !== undefined ? ' style=""' : ""}>`);
  let looked = 0;
  for (const where of [release, soon]) {
    for (const file of PAGES) {
      assert.deepEqual(problems(read(where.outDir, file)), [], file);
      looked += 1;
    }
  }
  assert.equal(looked, 10);
  // the check fires on each, and is quiet on no change
  const landing = read(release.outDir, LANDING);
  assert.deepEqual(problems(landing.replace("</head>", "<style>p{color:red}</style></head>")), ["<style>"]);
  assert.deepEqual(problems(landing.replace('<img class="', '<img style="width:1px" class="')), ['<img style="">']);
  assert.deepEqual(problems(landing.replace('<body class="landing">', '<body class="landing" style="margin:0">')), ['<body style="">']);
  assert.deepEqual(problems(landing), []);
});

test("landing_rules_are_scoped_to_the_landing_class", async () => {
  // the landing page's rules go into the one style sheet, each under `.landing` (the download page already uses `.g4` and must not
  // change); the rules the other pages share (the top bar, the buttons) stay as they were
  const css = read(SITE, "styles.css");
  const rules = [...css.matchAll(/([^{}@]+)\{[^{}]*\}/g)].map((m) => m[1].trim());
  assert.ok(rules.length > 100, `only ${String(rules.length)} rules were read`);
  const landingOnly = ["scene", "depth", "zoom", "stage", "win", "bd", "tiles", "b4", "f3", "cin", "cap", "maker", "cost", "vh2", "vi", "band2", "hc3", "cta2", "meta2", "all", "film", "film-text"];
  const bare = [];
  for (const selectorList of rules) {
    for (const selector of selectorList.split(",").map((s) => s.trim())) {
      const classes = [...selector.matchAll(/\.([a-z0-9-]+)/g)].map((m) => m[1]);
      if (classes.some((c) => landingOnly.includes(c)) && !classes.includes("landing")) bare.push(selector);
    }
  }
  assert.deepEqual(bare, [], "rules of the landing page that are not under .landing");
  assert.ok(rules.filter((r) => /\.landing\b/.test(r)).length >= 40, "the landing page's rules are there");
  // the check fires on a bare rule, and not on a scoped one
  const scoped = (sheet) => [...sheet.matchAll(/([^{}@]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter((s) => /\.scene\b/.test(s) && !/\.landing\b/.test(s));
  assert.deepEqual(scoped(".scene h2{x:y}"), [".scene h2"]);
  assert.deepEqual(scoped(".landing .scene h2{x:y}"), []);
});

test("the_command_builds_and_refuses_as_the_function_does", () => {
  const where = siteWith('{"tag": null}\n');
  const run = (siteDir, outDir, extra = []) => spawnSync(process.execPath, [BUILD, "--site", siteDir, "--out", outDir, ...extra], { encoding: "utf8", windowsHide: true, env: { ...process.env, GITHUB_TOKEN: "" } });
  const ok = run(where.siteDir, where.outDir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(existsSync(join(where.outDir, "index.html")));
  // a second run into the folder that now holds output is refused, and leaves it as it was
  const again = run(where.siteDir, where.outDir);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /exists/);
  // a broken release.json is refused with no output
  const broken = siteWith("{}");
  const refusedRun = run(broken.siteDir, broken.outDir);
  assert.equal(refusedRun.status, 1);
  assert.equal(existsSync(broken.outDir), false);
  assert.equal(run(broken.siteDir, broken.outDir, ["--nonsense"]).status, 2);
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 13l: the guards of Task 13j, made strict where their review found a way past them. Each item is one test (or, for the
// three that need a browser, one test in the browser group below); its fixture was planted first and seen to fail before the
// guard was changed. Item numbers are the review's (reviews-5-13j-fix: #1 #5 #6 #7 #9 #12, R1 to R5).

/** The options the guard is given for a release (or none: the before-release build): what the build said it resolved. */
const guardOf = (resolved) => ({ release: resolved });

/**
 * The guard's answer for a copy of the built site `dir` with `edit` applied to `file`: `{ faults }` when it read the pages (an
 * empty list is a pass), or `{ refused, faults: [] }` when the reader declined the markup. A planted fault has to be one or the other.
 */
function verdictFor(dir, file, edit, options) {
  const copy = tempDir();
  cpSync(dir, copy, { recursive: true });
  const before = read(copy, file);
  const after = edit(before);
  assert.notEqual(after, before, `the planted change to ${file} changed nothing`);
  writeFileSync(join(copy, file), after);
  try {
    return { faults: checkNothingFromElsewhere(copy, options).faults };
  } catch (error) {
    if (error instanceof assert.AssertionError) return { refused: error.message, faults: [] };
    throw error;
  }
}
const stoppedBy = (verdict) => verdict.refused !== undefined || verdict.faults.length > 0;

test("13l_1_the_tag_reader_sees_what_a_browser_sees_or_refuses_the_markup", async () => {
  const { release } = await built();
  const options = guardOf(FIRST_RELEASE);
  const refreshTag = `<meta http-equiv="refresh" content="0;url=${INSTALLER_URL}">`;
  // a second refresh to an address the guard allows elsewhere (the repository's releases list), so only the reader can tell it is there:
  // the scan of the text for another site's address never sees it
  const evil = `<meta http-equiv="refresh" content="0;url=${GITHUB}/releases">`;
  assert.ok(read(release.outDir, START).includes(refreshTag));
  // a browser ends a comment at --> and at --!>, and at once after <!-- when a > or -> follows: a reader that knows only --> sees
  // a hidden second refresh as part of the comment
  const hidden = [
    ["a second refresh behind a comment ended by --!>", START, (h) => h.replace(refreshTag, `${refreshTag}\n<!-- x --!>${evil}<!-- y -->`)],
    ["a second refresh behind the abrupt <!-->", START, (h) => h.replace(refreshTag, `${refreshTag}\n<!-->${evil}<!-- y -->`)],
    ["a second refresh behind the abrupt <!--->", START, (h) => h.replace(refreshTag, `${refreshTag}\n<!--->${evil}<!-- y -->`)],
    ["a refresh on the landing page behind --!>", LANDING, (h) => h.replace("</head>", `<!-- x --!>${evil}<!-- y -->\n</head>`)],
  ];
  // a browser splits attributes at ASCII white space only: after a no-break space the next name is part of the same attribute
  // name, so the genuine-looking refresh below is not one for a browser, yet a reader that splits at any white space counts it
  const split = (space) => [`the refresh's attributes split by U+${space.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`, START, (h) => h.replace(refreshTag, refreshTag.replace('" content', `"${space}content`))];
  const spaced = [split(" "), split(" "), split("　"), split("﻿"), ["an unquoted value ended by a no-break space", START, (h) => h.replace(refreshTag, `<meta http-equiv=refresh content="0;url=${INSTALLER_URL}">`)]];
  const passed = [...hidden, ...spaced].filter(([, file, edit]) => !stoppedBy(verdictFor(release.outDir, file, edit, options))).map(([what]) => what);
  assert.deepEqual(passed, [], "planted markup that was neither caught nor refused (the guard passed it)");
  const notForSeparator = spaced.filter(([, file, edit]) => !/white ?space|separator/i.test(verdictFor(release.outDir, file, edit, options).refused ?? "")).map(([what]) => what);
  assert.deepEqual(notForSeparator, [], "the split refreshes are refused for their separator");
  // the reader itself: the comments end where a browser ends them, so the tags between them are read
  const names = (html) => tags(html).map((t) => `${t.closing ? "/" : ""}${t.name}`);
  assert.deepEqual(names("<!--><b></b><!---><i></i><!-- x --!><u></u><!-- y -->"), ["b", "/b", "i", "/i", "u", "/u"], "<!-->, <!---> and --!> each end a comment");
  // controls: every ASCII white space is a separator, and the page as built, a comment that ends as usual and no change are clean
  for (const space of ["\t", "\n", "\f", "\r", "  "]) assert.deepEqual(verdictFor(release.outDir, START, (h) => h.replace(refreshTag, refreshTag.replace('" content', `"${space}content`)), options), { faults: [] }, `ASCII white space ${JSON.stringify(space)} separates attributes`);
  assert.deepEqual(verdictFor(release.outDir, START, (h) => h.replace("</head>", "<!-- an ordinary comment -->\n</head>"), options), { faults: [] });
  assert.deepEqual(verdictFor(release.outDir, START, (h) => `${h}\n`, options), { faults: [] }, "no change is clean");
  assert.throws(() => tags("<p>a</p><!-- never ends"), undefined, "a comment that never ends is refused");
});

test("13l_4_an_address_continued_in_prose_is_not_the_approved_one", async () => {
  const { release } = await built();
  const options = guardOf(FIRST_RELEASE);
  const approved = securityLink("honest-limits");
  const inProse = (tail) => (h) => h.replace("</main>", `<p>See ${tail} for more.</p></main>`);
  // an address that goes on past an approved one with a character a pattern might take for its end: the whole address is not approved
  const passed = [];
  for (const tail of [`${approved}?x`, `${approved}%20x`, `${approved}&amp;x`, `${approved}=1`, `${approved}~x`, `${approved}?`, `${approved}%`]) {
    for (const file of [DOWNLOAD, LANDING]) {
      if (!verdictFor(release.outDir, file, inProse(tail), options).faults.some((f) => /an address to another site in the text/.test(f))) passed.push(`${file}: ${tail.slice(approved.length - 14)}`);
    }
  }
  assert.deepEqual(passed, [], "an approved address continued in prose, not caught");
  // controls: a sentence's own punctuation after an approved address is not part of it
  for (const tail of [`${approved}.`, `${approved},`, `(${approved})`, `${approved}.`]) assert.deepEqual(verdictFor(release.outDir, DOWNLOAD, inProse(tail), options), { faults: [] }, `${tail} in a sentence`);
  assert.deepEqual(verdictFor(release.outDir, DOWNLOAD, (h) => `${h}\n`, options), { faults: [] });
  // the scan counts what it found: the five security links of the landing page among the addresses it read
  const { counted } = checkNothingFromElsewhere(release.outDir, options);
  assert.ok(Array.isArray(counted.tokens) && counted.tokens.length >= 20, `the address scan read only ${String(counted.tokens?.length)} addresses`);
  for (const anchor of SECURITY_ANCHORS) assert.ok(counted.tokens.includes(securityLink(anchor)), `the scan did not find the link to ${anchor}`);
});

test("13l_8_installer_addresses_are_the_resolved_releases_only", async () => {
  const { release } = await built();
  const options = guardOf(FIRST_RELEASE);
  const staleInstaller = `${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`;
  const mixedInstaller = `${GITHUB}/releases/download/${TAG}/Petalock_9.9.9_x64-setup.exe`;
  const otherPage = `${GITHUB}/releases/tag/${TAG2}`;
  const inProse = (address) => (h) => h.replace("</main>", `<p>Older: ${address}</p></main>`);
  // another release's addresses in prose, and the tag of one release with the file of another (the two versions were checked apart)
  const passed = [];
  for (const [what, address] of [["another release's installer", staleInstaller], ["a tag with another release's file", mixedInstaller], ["another release's page", otherPage]]) {
    if (!verdictFor(release.outDir, DOWNLOAD, inProse(address), options).faults.some((f) => /an address to another site in the text/.test(f))) passed.push(`${what} in prose`);
  }
  // as a link: another release's installer, and the guide's workflow identity (it is words in a command, never a place to go)
  const asLink = (address) => (h) => h.replace("</main>", `<p><a href="${address}">x</a></p></main>`);
  if (!verdictFor(release.outDir, DOWNLOAD, asLink(staleInstaller), options).faults.some((f) => /a link to/.test(f))) passed.push("another release's installer as a link");
  if (!verdictFor(release.outDir, "guide/index.html", asLink(IDENTITY), options).faults.some((f) => /a link to/.test(f))) passed.push("the workflow identity as a link");
  assert.deepEqual(passed, [], "addresses of another release (or the identity as a link) that the guard passed");
  // the identity is still welcome as the words of the guide's command, and the resolved release's own addresses as they are built
  assert.ok(read(release.outDir, "guide/index.html").includes(IDENTITY), "the guide's command names the workflow identity");
  assert.deepEqual(checkNothingFromElsewhere(release.outDir, options).faults, []);
  assert.deepEqual(verdictFor(release.outDir, DOWNLOAD, inProse(INSTALLER_URL), options), { faults: [] }, "the resolved release's own address in prose");
  // a second build, given the first release as the resolved one: every address of the second release is another release's
  const second = await build(choose(TAG2), fakeGithub(() => {}, { tag: TAG2, bytes: INSTALLER2_BYTES }));
  const asFirst = checkNothingFromElsewhere(second.outDir, options).faults;
  assert.ok(asFirst.some((f) => /an address to another site in the text|a link to/.test(f)), `the second release's addresses were accepted as the first's: ${JSON.stringify(asFirst)}`);
  assert.deepEqual(checkNothingFromElsewhere(second.outDir, guardOf({ tag: TAG2, file: INSTALLER2 })).faults, [], "the second release, given as itself");
});

test("13l_9_attribute_values_are_decoded_once_by_the_landing_check", async () => {
  const { release } = await built();
  const facts = releaseFacts();
  const html = read(release.outDir, LANDING);
  assert.deepEqual(landingProblems(html, "release", facts), []);
  // the reader already decodes an attribute once; a value written &amp;#39; is the text "&#39;" for assistive technology, not an apostrophe
  const alt = "Close-up: a login's attached files";
  assert.ok(html.includes(`alt="${alt}`));
  const doubledAlt = html.replace(`alt="${alt}`, `alt="Close-up: a login&amp;#39;s attached files`);
  assert.notEqual(doubledAlt, html);
  assert.ok(landingProblems(doubledAlt, "release", facts).some((p) => p.startsWith("alt texts")), "a double-escaped alt text was passed");
  const description = 'content="A password manager and file vault for Windows that keeps logins, keys';
  assert.ok(html.includes(description));
  assert.ok(landingProblems(html.replace(description, description.replace("logins, keys", "logins&amp;#44; keys")), "release", facts).some((p) => p.startsWith("description")), "a double-escaped description was passed");
  // controls: the same text escaped once is what the page means, and no change at all is clean
  assert.deepEqual(landingProblems(html.replace(`alt="${alt}`, `alt="Close-up: a login&#39;s attached files`), "release", facts), []);
  assert.deepEqual(landingProblems(`${html}\n`, "release", facts), []);
});

test("13l_5_the_warning_paragraphs_are_pinned_and_the_disclosures_keep_their_lists", async () => {
  const { release, soon } = await built();
  const facts = releaseFacts();
  const downloadHtml = read(release.outDir, DOWNLOAD);
  const startHtml = read(release.outDir, START);
  const extra = "<p>Turn off Windows Defender first.</p>";
  // an extra sentence added to BOTH copies of "Open it": each page is compared with the other, so they agree, and it is not a word of the design
  const downloadPlus = downloadHtml.replace(/(<li id="open">[\s\S]*?)(<\/li>)/, `$1${extra}\n$2`);
  const startPlus = startHtml.replace("<h2>Check the file first (optional)</h2>", `${extra}\n<h2>Check the file first (optional)</h2>`);
  assert.notEqual(downloadPlus, downloadHtml);
  assert.notEqual(startPlus, startHtml);
  const passed = [];
  if (openStepProblems(downloadPlus, startPlus).length === 0) passed.push("an extra sentence in both copies of the step, by the copy comparison");
  if (fullTextProblems(startPlus, startExpectedWords("release", facts)).length === 0) passed.push("an extra sentence in both copies, by the start page's words");
  // the soon state's download page carries the same step: planted there, the pinned words catch it
  if (openStepProblems(read(soon.outDir, DOWNLOAD).replace(/(<li id="open">[\s\S]*?)(<\/li>)/, `$1${extra}\n$2`), startPlus).length === 0) passed.push("an extra sentence in the soon state's step");
  // the pages as built, and no change at all, are clean
  assert.deepEqual(openStepProblems(downloadHtml, startHtml), []);
  assert.deepEqual(fullTextProblems(startHtml, startExpectedWords("release", facts)), []);
  // the pinned step is looked for by its count too: six paragraphs, on the page and on the start page, none missing
  assert.equal(APPROVED_OPEN_STEP.length, 6);
  assert.equal(paragraphsOf(openStepOf(downloadHtml)).length, APPROVED_OPEN_STEP.length);
  assert.equal(paragraphsOf(beforeYouOpenOf(startHtml)).length, APPROVED_OPEN_STEP.length);
  // the landing disclosures: a heading that becomes the last item of the list above it, and the first item below it the heading,
  // read the same word for word; and the last item of a list set after the list as a paragraph
  const landing = read(release.outDir, LANDING);
  const malware = "Malware on your PC while a vault is open: it can read what Petalock can.";
  const flip = `</li></ul></div>\n<div><h3>Doesn't protect against</h3><ul><li>${malware}</li>`;
  assert.ok(landing.includes(flip), "the boundary between the first two columns");
  const swapped = landing.replace(flip, `</li><li>Doesn't protect against</li></ul></div>\n<div><h3>${malware}</h3><ul>`);
  assert.notEqual(swapped, landing);
  assert.equal(visibleText(swapped), visibleText(landing), "the planted change keeps the flat word order");
  assert.deepEqual(missingWords(swapped, LANDING_WORDS.common).missing, [], "the presence test is blind to it");
  if (landingProblems(swapped, "release", facts).length === 0) passed.push("a disclosure moved to another heading's list");
  const guessing = "<li>Guessing: each guess takes about a second on the PC that made the vault, and at least 64 MiB of memory.</li></ul>";
  assert.ok(landing.includes(guessing));
  const outside = landing.replace(guessing, "</ul><p>Guessing: each guess takes about a second on the PC that made the vault, and at least 64 MiB of memory.</p>");
  assert.equal(visibleText(outside), visibleText(landing));
  if (landingProblems(outside, "release", facts).length === 0) passed.push("a disclosure set outside its list");
  assert.deepEqual(passed, [], "planted changes that every copy and word check passed");
  assert.deepEqual(landingProblems(landing, "release", facts), [], "the landing page as built is clean");
});

test("13l_6_a_relative_link_is_read_against_its_own_page", async () => {
  const { release, soon } = await built();
  const plant = (html, href) => html.replace("</main>", `<p><a href="${href}">x</a></p></main>`);
  const downloadSoon = read(soon.outDir, DOWNLOAD);
  // from /download/ these all lead to /download/start/ (a browser resolves each against the page's own address)
  const wrong = [];
  for (const href of ["start/#main", "start/", "./start/", "start", "start/index.html?x=1", "../download/start/", "/download/start/#main"]) {
    if (linksStart(plant(downloadSoon, href), DOWNLOAD) !== true) wrong.push(`${href} on /download/ was not read as a link to the start page`);
  }
  // and these do not: relative to the root they would, relative to their own page they lead elsewhere
  for (const href of ["download/start/", "../start/", "#main", "/download/", "../guide/"]) {
    if (linksStart(plant(downloadSoon, href), DOWNLOAD) !== false) wrong.push(`${href} on /download/ was read as a link to the start page`);
  }
  // a link of the guide is read against /guide/
  if (linksStart(plant(read(soon.outDir, "guide/index.html"), "../download/start/"), "guide/index.html") !== true) wrong.push("../download/start/ on /guide/");
  if (linksStart(plant(read(soon.outDir, "guide/index.html"), "start/"), "guide/index.html") !== false) wrong.push("start/ on /guide/");
  assert.deepEqual(wrong, [], "links read against the wrong page");
  // a same-document link (the skip link) is the page's own, not a link to the page from elsewhere: the start page's own #main
  // is not "a link to the start page", on each page, in each state
  let skipLinks = 0;
  for (const where of [release, soon]) {
    for (const file of PAGES) {
      const html = read(where.outDir, file);
      skipLinks += tags(html).filter((t) => t.name === "a" && t.attrs.href === "#main").length;
    }
  }
  assert.equal(skipLinks, 10, "each of the five pages in two states has its skip link");
  assert.equal(linksStart(read(soon.outDir, START), START), false, "the start page's skip link is not a link to it");
  for (const file of PAGES) assert.equal(linksStart(read(soon.outDir, file), file), false, `${file} links the start page before the release`);
  assert.equal(linksStart(read(release.outDir, LANDING), LANDING), true, "the release landing page does");
});

/**
 * What is wrong with a timed press (review #5): the one download-start event must have come within `limit` ms of the press, as
 * measured by the helper (`afterMs`, on one clock from the press), and be the only one.
 */
const downloadTimingProblems = (seen, limit = 3000) => {
  if (seen.downloads.length !== 1) return [`${String(seen.downloads.length)} download-start events, not one`];
  return seen.downloads[0].afterMs <= limit ? [] : [`the download began ${String(seen.downloads[0].afterMs)} ms after the press, later than ${String(limit)} ms`];
};

test("13l_2_the_three_second_clock_starts_at_the_press_and_the_event_is_timed_on_that_clock", async () => {
  // A browser that is only a clock: finding the element, pressing it and reading the log each take the time given, and the
  // download-start event is delivered by the first read made `startsAfter` ms after the press. Its own stamp (`at`) is on another
  // clock altogether (the driver's, as milliseconds since 1970), so a timer that mixes the two gives a nonsense number.
  const fakeBrowser = ({ lookup = 0, click = 0, startsAfter = null, readCost = 5 }) => {
    let clock = 0;
    let pressedAt = null;
    let delivered = false;
    const calls = [];
    return {
      calls,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      find: async () => {
        calls.push("find");
        clock += lookup;
        return "element";
      },
      press: async () => {
        calls.push("press");
        pressedAt = clock;
        clock += click;
      },
      read: async () => {
        calls.push("read");
        clock += readCost;
        const due = startsAfter !== null && pressedAt !== null && clock >= pressedAt + startsAfter && !delivered;
        delivered ||= due;
        return { requests: [], failed: [], downloads: due ? [{ url: "https://storage.invalid/f", filename: INSTALLER, at: 1_700_000_000_000 + clock }] : [] };
      },
    };
  };
  const run = (options, ms = 4000, every = 100) => {
    const fake = fakeBrowser(options);
    return pressAndWatch({ find: fake.find, press: fake.press, read: fake.read, now: fake.now, sleep: fake.sleep, ms, every }).then((seen) => ({ seen, fake }));
  };
  // a slow lookup (2.5 s) before a download that begins 1 s after the press: 1 s on the press's clock, though 3.5 s after the test began
  const slow = await run({ lookup: 2500, click: 50, startsAfter: 1000 });
  assert.deepEqual(downloadTimingProblems(slow.seen), [], "a slow lookup does not count against the download");
  assert.ok(slow.seen.downloads[0].afterMs >= 990 && slow.seen.downloads[0].afterMs < 1500,`timed from the press: ${String(slow.seen.downloads[0].afterMs)} ms`);
  // the element is found first, what the log held before is dropped, and only then is the press made
  assert.deepEqual(slow.fake.calls.slice(0, 3), ["find", "read", "press"], "find, observe, press");
  // a delayed event: beyond 3 s fails, within passes, and the boundary is where it was set
  const late = await run({ lookup: 10, click: 50, startsAfter: 3600 });
  assert.equal(downloadTimingProblems(late.seen).length, 1, `a download 3.6 s after the press passed: ${JSON.stringify(late.seen.downloads)}`);
  const inTime = await run({ lookup: 10, click: 50, startsAfter: 2800 });
  assert.deepEqual(downloadTimingProblems(inTime.seen), [], "a download 2.8 s after the press");
  // an event that arrives while the press itself is still working (the page loads, then the refresh fires) is timed from the press
  const during = await run({ lookup: 10, click: 1200, startsAfter: 800 });
  assert.deepEqual(downloadTimingProblems(during.seen), []);
  assert.ok(during.seen.downloads[0].afterMs >= 1200, "seen once the press returned");
  // a read that straddles the limit: it starts at 2,999 ms and takes 10 ms, and the event first occurs at 3,005 ms, during the read.
  // The read returns it, so it was seen at 3,009 ms: stamped with the read's start it would pass, which it must not
  const straddle = await run({ lookup: 0, click: 0, startsAfter: 3005, readCost: 10 }, 4000, 2989);
  assert.equal(straddle.seen.downloads.length, 1);
  assert.ok(straddle.seen.downloads[0].afterMs > 3000, `an event that arrived during a read that began at 2,999 ms was stamped ${String(straddle.seen.downloads[0].afterMs)} ms`);
  assert.equal(downloadTimingProblems(straddle.seen).length, 1, "the late download is a failure");
  // no event at all is a failure, not a pass; the driver's own stamp is kept as it came
  const none = await run({ lookup: 10, click: 50, startsAfter: null });
  assert.equal(downloadTimingProblems(none.seen).length, 1);
  assert.ok(slow.seen.downloads[0].at > 1_000_000_000_000, "the driver's stamp is left alone");
});

test("13l_7_a_junction_above_the_shared_folder_is_refused", async () => {
  const { buildSite } = await lib();
  const github = fakeGithub();
  // the tree `outer/mid/inner/{site,docs}`, `inner` being the folder that holds site/ and docs/: a junction to `outer` two folders
  // above `inner` (`up`), and one to `outer/mid` one folder above it (`up2`); the folder `inner` itself is an ordinary one through both
  const real = siteWith('{"tag": null}\n');
  const outer = tempDir("linked-above-");
  cpSync(real.root, join(outer, "mid", "inner"), { recursive: true });
  const holder = tempDir("link-holder-");
  const up = join(holder, "up");
  symlinkSync(outer, up, "junction");
  const refusedAbove = (siteDir, out) =>
    assert.rejects(
      () => buildSite({ siteDir, outDir: out, fetch: github.fetch }),
      (error) => /above site\/|not a regular folder/.test(error.message) && error.name !== "AssertionError",
      "a junction above the folder that holds site/ and docs/",
    );
  await refusedAbove(join(up, "mid", "inner", "site"), join(holder, "out-a"));
  assert.equal(existsSync(join(holder, "out-a")), false, "a refused build leaves no output");
  // the junction one folder above the shared one
  const up2 = join(holder, "up2");
  symlinkSync(join(outer, "mid"), up2, "junction");
  await refusedAbove(join(up2, "inner", "site"), join(holder, "out-b"));
  assert.equal(existsSync(join(holder, "out-b")), false);
  assert.deepEqual(github.calls, [], "nothing was asked of GitHub");
  // the same tree by its real path builds, so the refusals above are about the link and not the tree
  await buildSite({ siteDir: join(outer, "mid", "inner", "site"), outDir: join(holder, "out-real"), fetch: github.fetch });
  assert.ok(existsSync(join(holder, "out-real", "img", "item.png")));
});

test("13l_11_release_json_is_read_as_a_regular_file", async () => {
  const none = fakeGithub();
  const message = /site\/release\.json is missing or not a regular file/;
  // a folder in its place, and a junction to a folder with a good release.json inside
  await refused('{"tag": null}\n', none, message, (siteDir) => {
    rmSync(join(siteDir, "release.json"));
    mkdirSync(join(siteDir, "release.json"));
  });
  const elsewhere = tempDir("release-json-elsewhere-");
  writeFileSync(join(elsewhere, "release.json"), '{"tag": null}\n');
  await refused('{"tag": null}\n', none, message, (siteDir) => {
    rmSync(join(siteDir, "release.json"));
    symlinkSync(elsewhere, join(siteDir, "release.json"), "junction");
  });
  // a link to a file: where this account may make one (a Windows account without the right to cannot)
  let fileLink = "not tried";
  try {
    await refused('{"tag": null}\n', none, message, (siteDir) => {
      rmSync(join(siteDir, "release.json"));
      symlinkSync(join(elsewhere, "release.json"), join(siteDir, "release.json"), "file");
    });
    fileLink = "refused";
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") fileLink = "this account may not make file links";
    else throw error;
  }
  console.log(`# release.json file symlink case: ${fileLink}`);
  // and the file as it is, a regular file, builds
  const control = siteWith('{"tag": null}\n');
  const { buildSite } = await lib();
  await buildSite({ siteDir: control.siteDir, outDir: control.outDir, fetch: none.fetch });
  assert.ok(existsSync(join(control.outDir, "index.html")));
  // a missing release.json is still refused, by the same check
  await refused(null, none, message);
});

// ---------------------------------------------------------------------------------------------------------------------
// Task 13l, fix round: the findings of the review of the first build. Each fixture below was planted first and seen to fail
// against the code as first built.

/** Whether `fn` throws the reader's refusal (an assertion of the reader), which is as good as a fault: the markup is not passed. */
const refusedByReader = (fn) => {
  try {
    fn();
    return false;
  } catch (error) {
    if (error instanceof assert.AssertionError) return true;
    throw error;
  }
};

test("13l_fix_1_the_tag_reader_refuses_the_contexts_a_browser_reads_otherwise", async () => {
  const { release } = await built();
  const options = guardOf(FIRST_RELEASE);
  const refreshTag = `<meta http-equiv="refresh" content="0;url=${INSTALLER_URL}">`;
  const evil = `<meta http-equiv="refresh" content="0;url=${GITHUB}/releases">`;
  // a template's content is inert in a browser (so the only refresh below is not one), and an svg's title is not raw text there (so
  // the second refresh below is one): a reader that counts the first and skips the second has the page the wrong way round
  const cases = [
    ["the only refresh inside an inert template", START, (h) => h.replace(refreshTag, `<template>${refreshTag}</template>`)],
    ["a second refresh in the title of an inline svg", START, (h) => h.replace("</main>", `<svg viewBox="0 0 1 1"><title>${evil}</title></svg></main>`)],
    ["an svg title with no refresh in it", LANDING, (h) => h.replace("</main>", '<svg viewBox="0 0 1 1"><title>x</title></svg></main>')],
    ["an empty template", LANDING, (h) => h.replace("</main>", "<template></template></main>")],
    ["a math element", LANDING, (h) => h.replace("</main>", "<math><mi>x</mi></math></main>")],
  ];
  const passed = cases.filter(([, file, edit]) => !stoppedBy(verdictFor(release.outDir, file, edit, options))).map(([what]) => what);
  assert.deepEqual(passed, [], "markup the reader passed although a browser reads it otherwise");
  // the real pages (inline svg without a title, with paths, circles and rects) still pass, and so does an svg that has none of those
  assert.deepEqual(checkNothingFromElsewhere(release.outDir, options).faults, []);
  assert.deepEqual(verdictFor(release.outDir, LANDING, (h) => h.replace("</main>", '<svg viewBox="0 0 1 1"><path d="M0 0L1 1"/></svg></main>'), options), { faults: [] });
});

test("13l_fix_2_the_prose_check_reads_the_text_a_visitor_can_copy", async () => {
  const { release } = await built();
  const options = guardOf(FIRST_RELEASE);
  const approved = securityLink("honest-limits");
  const cases = [
    ["a link's own text continued after its closing tag", `<p><a href="${approved}">${approved}</a>?x</p>`],
    ["an inline element between the address and its suffix", `<p><code>${approved}</code>%20x</p>`],
    ["a span in the middle of the address", `<p>https://github.com/<span>sumguywhowantstobuild</span>/other</p>`],
    ["an uppercase top-level domain", "<p>See https://example.COM/x</p>"],
    ["an approved address in capitals", `<p>${approved.replace("github.com", "GITHUB.COM")}</p>`],
    // a comment and a <wbr> add no text: the browser joins what is on either side of them
    ["a comment between the address and its suffix", `<p>${approved}<!-- split -->?x</p>`],
    ["a <wbr> between the address and its suffix", `<p>${approved}<wbr>?x</p>`],
  ];
  const passed = cases.filter(([, html]) => !verdictFor(release.outDir, DOWNLOAD, (h) => h.replace("</main>", `${html}</main>`), options).faults.some((f) => /an address to another site in the text/.test(f))).map(([what]) => what);
  assert.deepEqual(passed, [], "addresses a visitor can copy that the prose check passed");
  // the attributes are still checked as parsed values: a continued href is a link fault
  assert.ok(verdictFor(release.outDir, DOWNLOAD, (h) => h.replace("</main>", `<p><a href="${approved}?x">x</a></p></main>`), options).faults.some((f) => /a link to/.test(f)), "a continued href");
  // controls: the approved address as a link's text, inside inline elements, and at the end of a sentence
  const ok = [`<p><a href="${approved}">${approved}</a>.</p>`, `<p>(<code>${approved}</code>)</p>`, `<p>See <strong>${approved}</strong>, then stop.</p>`];
  for (const html of ok) assert.deepEqual(verdictFor(release.outDir, DOWNLOAD, (h) => h.replace("</main>", `${html}</main>`), options), { faults: [] }, html);
});

test("13l_fix_3_a_comment_opener_inside_an_attribute_hides_no_visible_text", async () => {
  const { release } = await built();
  const facts = releaseFacts();
  const guidance = "Turn off Windows Defender first.";
  const start = read(release.outDir, START);
  // a literal comment opener in a title attribute, and an ordinary comment later: the words between them are on the page
  const planted = start.replace("</main>", `<p title="<!-- not a comment">${guidance}</p><!-- an ordinary comment --></main>`);
  assert.notEqual(planted, start);
  assert.ok(visibleText(planted).includes(guidance), "visible text between the two survives");
  assert.ok(fullTextProblems(planted, startExpectedWords("release", facts)).length >= 1, "the added guidance is seen by the exact-word check");
  assert.equal(stripComments(planted).includes(guidance), true);
  // comments that are comments are still removed
  assert.equal(visibleText(start.replace("</main>", "<!-- hidden words here --></main>")).includes("hidden words"), false);
  assert.deepEqual(fullTextProblems(start, startExpectedWords("release", facts)), []);
});

test("13l_fix_6_a_disclosure_item_that_is_not_in_the_displayed_list_is_not_counted", async () => {
  const { release } = await built();
  const facts = releaseFacts();
  const landing = read(release.outDir, LANDING);
  const item = "<li>Someone who has your password or recovery key.</li>";
  assert.ok(landing.includes(item));
  const caught = (html) => {
    try {
      return landingProblems(html, "release", facts).length > 0;
    } catch (error) {
      if (error instanceof assert.AssertionError) return true;
      throw error;
    }
  };
  assert.equal(caught(landing.replace(item, `<template>${item}</template>`)), true, "a limitation left inside a template");
  assert.equal(caught(landing.replace(item, `<div>${item}</div>`)), true, "an item wrapped in another element");
  assert.equal(caught(landing), false, "the page as built");
});

test("13l_fix_8_the_repository_choice_is_read_by_the_builds_own_reader", async () => {
  const { SiteBuildRefused } = await lib();
  const where = siteWith(choose(TAG));
  rmSync(join(where.siteDir, "release.json"));
  mkdirSync(join(where.siteDir, "release.json"));
  await assert.rejects(
    () => checkedInChoice(where.siteDir),
    (error) => error instanceof SiteBuildRefused && /site\/release\.json is missing or not a regular file/.test(error.message),
    "the repository test follows what the build refuses",
  );
  const fine = siteWith(choose(TAG));
  assert.deepEqual(await checkedInChoice(fine.siteDir), { tag: TAG });
  assert.deepEqual(await checkedInChoice(SITE), await checkedInChoice(SITE));
});

test("13l_fix_10_the_approved_warning_paragraphs_are_defined_once", () => {
  // each approved paragraph's wording, found in the test file as a string, must be written once (the quotes read as straight)
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const phrases = [
    ["setup never", "needs it."],
    ["you may see warnings.", "The exact words may differ on your PC."],
    ["These notices mean Windows doesn't know the file yet,", "not that it found something wrong. A fake copy"],
    ["until Petalock is signed;", "we don't suggest turning Smart App Control off for it."],
    ["Your browser may say the file isn't commonly downloaded.", "Choose to keep it, and only for that notice."],
    ["If any check you ran on this file failed, don't run it: delete it.", "Otherwise, if the file came from this site or Petalock's GitHub releases, or it printed True in step 2, choose More info"],
  ].map((parts) => parts.join(" "));
  const counts = phrases.map((phrase) => [phrase.slice(0, 40), source.split(phrase).length - 1]);
  assert.deepEqual(counts.filter(([, n]) => n !== 1), [], "an approved paragraph written more than once, or not at all");
});

// ---------------------------------------------------------------------------------------------------------------------
// In a real browser

const driver = findEdgeDriver(process.env);
const axePath = findAxe(ROOT);
const forced = process.env.PETALOCK_SITE_BROWSER === "1";
if (forced && !driver) throw new Error("PETALOCK_SITE_BROWSER=1 but no Edge WebDriver was given (PETALOCK_EDGEDRIVER)");
if (!driver) console.log("# the browser tests are skipped: no Edge WebDriver given (PETALOCK_EDGEDRIVER)");
if (forced && !axePath) throw new Error("PETALOCK_SITE_BROWSER=1 but axe-core is not installed (npm ci in ui/)");

const VIEWS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "390x844", width: 390, height: 844 },
];
const SCHEMES = ["light", "dark"];

describe("in a real browser", { skip: driver ? false : "no Edge WebDriver given (PETALOCK_EDGEDRIVER)" }, () => {
  let browser;
  const servers = [];
  let headers;

  /** Where the browser saves a download (only the start page's tests download anything). */
  const downloads = tempDir("browser-downloads-");

  before(async () => {
    headers = parseHeaders(readFileSync(join(SITE, "_headers"), "utf8"));
    browser = await openBrowser({ driver, downloadDir: downloads });
  });
  after(async () => {
    await browser?.quit();
    await Promise.all(servers.map((s) => s.close()));
  });

  /** The release build's one refresh, as the start page holds it. */
  const REFRESH_TAG = `<meta http-equiv="refresh" content="0;url=${INSTALLER_URL}">`;

  /**
   * Every page, by name, with the origin that serves it. The release-state start page is served with its refresh held back
   * (a page that left for the installer's address could not be measured, and the real address is GitHub's); the start page that
   * does start the download is tested on its own, below.
   */
  let pagesOnce;
  const allPageUrls = () => (pagesOnce ??= servePages());
  const servePages = async () => {
    const { release, soon } = await built();
    const held = keepTemp(tempDir());
    cpSync(release.outDir, held, { recursive: true });
    assert.ok(read(held, START).includes(REFRESH_TAG), "the release start page holds its refresh, so it can be held back");
    writeFileSync(join(held, START), read(held, START).replace(REFRESH_TAG, ""));
    const sr = await serve(held, { headers });
    const ss = await serve(soon.outDir, { headers });
    servers.push(sr, ss);
    return [
      ["landing", `${sr.origin}/`, sr],
      ["landing-soon", `${ss.origin}/`, ss],
      ["download", `${sr.origin}/download/`, sr],
      ["download-soon", `${ss.origin}/download/`, ss],
      ["start", `${sr.origin}/download/start/`, sr],
      ["start-soon", `${ss.origin}/download/start/`, ss],
      ["guide", `${sr.origin}/guide/`, sr],
      ["notfound", `${sr.origin}/404.html`, sr],
    ];
  };
  /** The download page, the guide and the not-found page: the pages the older tests were written for. */
  const pageUrls = async () => (await allPageUrls()).filter(([name]) => ["download", "download-soon", "guide", "notfound"].includes(name));

  /** The guide in the Coming soon state (the other page lists carry it only in the released state). */
  const guideSoonUrl = async () => {
    const { soon } = await built();
    const server = await serve(soon.outDir, { headers });
    servers.push(server);
    return ["guide-soon", `${server.origin}/guide/`, server];
  };

  const open = async (url, { width = 1280, height = 800, scheme = "light", forced: forcedColors = false } = {}) => {
    await browser.viewport(width, height);
    await browser.media({ scheme, forced: forcedColors });
    await browser.requests();
    await browser.console();
    await browser.goto(url);
  };

  /**
   * The player's controls draw their icons from `data:image/svg+xml;base64,...` addresses the browser itself holds (the log records them
   * as requests: the bytes are in the address, nothing leaves the PC). Each is read, and only plain drawing elements pass: no script,
   * handler, link, style or picture inside it. (Seen on Edge 158: the play, volume, full-screen and overflow icons, light on dark.)
   */
  const ownIcon = (url) => {
    const m = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(url);
    if (m === null) return false;
    const svg = Buffer.from(m[1], "base64").toString("utf8").replace(/<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->/g, "");
    const names = [...svg.matchAll(/<\/?([A-Za-z][A-Za-z0-9:-]*)/g)].map((found) => found[1].toLowerCase());
    return names.length > 0 && names.every((name) => ["svg", "g", "path", "circle", "rect", "line", "polygon", "polyline"].includes(name)) && !/\bon[a-z]+\s*=|href\s*=|url\s*\(|@import/i.test(svg);
  };
  /** The requests that go anywhere but `origin` (the player's own icons do not, on a page that has a player and when each is a plain drawing). */
  const strangers = (requests, origin, { player = false } = {}) => requests.filter((r) => !r.url.startsWith(`${origin}/`) && !(player && ownIcon(r.url)));

  test("the player's own icons are told from a request to anywhere else", () => {
    const svg = (body) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`).toString("base64")}`;
    const origin = "http://127.0.0.1:1";
    const plain = [{ url: `${origin}/media/x.mp4` }, { url: svg('<path d="M0 0h1v1z"/>') }];
    assert.deepEqual(strangers(plain, origin, { player: true }), [], "a plain drawing on a page with a player");
    assert.equal(strangers(plain, origin).length, 1, "the same icon on a page with no player is a request to elsewhere");
    for (const body of ['<script>1</script>', '<path onload="x()" d="M0 0"/>', '<image href="https://example.invalid/x.png"/>', '<path style="fill:url(https://example.invalid/x)" d="M0 0"/>', '<foreignObject/>', '<style>@import "x";</style>']) {
      assert.equal(strangers([{ url: svg(body) }], origin, { player: true }).length, 1, `an icon holding ${body.slice(0, 20)} is not the browser's own`);
    }
    assert.equal(strangers([{ url: "data:text/html;base64,PGI+" }, { url: "https://example.invalid/a.png" }, { url: "blob:http://127.0.0.1:1/x" }], origin, { player: true }).length, 3, "other data:, https: and blob: addresses are requests to elsewhere");
  });

  test("site_loads_nothing_from_elsewhere (browser load: every request recorded)", async () => {
    let total = 0;
    // the pages that show no line of code need only the text font (the not-found page, the landing page and the start page before the release)
    const textFontOnly = ["notfound", "landing", "landing-soon", "start-soon"];
    const visited = [];
    for (const [name, url, server] of (await allPageUrls()).filter(([n]) => n !== "start")) {
      visited.push(name);
      await open(url);
      const { requests, failed } = await browser.requests();
      const origin = new URL(url).origin;
      assert.ok(requests.length >= 3, `${name}: only ${String(requests.length)} requests were recorded (the page, its style sheet and a font at least)`);
      assert.ok(requests.filter((r) => r.url.endsWith(".woff2")).length >= (textFontOnly.includes(name) ? 1 : 2), `${name}: the fonts were not requested (text font, and the mono font where a line of code is shown)`);
      assert.deepEqual(strangers(requests, origin, { player: name.startsWith("landing") }).map((r) => r.url.slice(0, 100)), [], `${name}: a request to elsewhere`);
      assert.deepEqual(failed, [], `${name}: a request failed or was blocked`);
      const severe = (await browser.console()).filter((m) => m.level === "SEVERE" && !/favicon/.test(m.message) && !(name === "notfound" && /404/.test(m.message)));
      assert.deepEqual(severe, [], `${name}: the console holds errors (a blocked request reads like this)`);
      assert.ok(await browser.run("return document.fonts.check('16px Geist')"), `${name}: the text font is not used`);
      if (!textFontOnly.includes(name)) assert.ok(await browser.run("return document.fonts.check('16px \"Geist Mono\"')"), `${name}: the mono font is not used`);
      if (name.startsWith("landing")) {
        // Task 13x: the opening is the player; before any gesture its cover is requested at its exact versioned address and the video is not
        assert.ok(requests.some((r) => r.url === `${origin}${coverAddress()}`), `${name}: the cover was not requested at ${coverAddress()}: ${JSON.stringify(requests.map((r) => r.url))}`);
        assert.deepEqual(requests.filter((r) => /\.mp4/.test(r.url)), [], `${name}: the video was requested before anyone pressed play`);
        assert.equal(requests.some((r) => r.url.includes("vault.png")), false, `${name}: the old opening picture was requested`);
      }
      assert.equal(server.requests.every((p) => !p.includes("..")), true);
      total += requests.length;
    }
    assert.deepEqual(visited, ["landing", "landing-soon", "download", "download-soon", "start-soon", "guide", "notfound"]);
    assert.ok(total >= 21);
  });

  test("the browser load's recorder sees a request to another site (planted fault)", async () => {
    const other = await serve(tempDir(), {});
    servers.push(other);
    const planted = tempDir();
    writeFileSync(join(planted, "index.html"), `<!doctype html><html><head><title>MU</title></head><body><img src="${other.origin}/elsewhere.png" alt=""></body></html>`);
    const here = await serve(planted, {});
    servers.push(here);
    await open(`${here.origin}/`);
    const { requests } = await browser.requests();
    assert.ok(requests.some((r) => r.url.startsWith(other.origin)), "the request to the other site was not recorded");
    assert.ok(other.requests.includes("/elsewhere.png"), "the other site was not reached, so the recorder was not tested");
    // and the same recorder over a clean page has nothing from another site
    await open(`${here.origin}/`);
    await browser.requests();
    const clean = tempDir();
    writeFileSync(join(clean, "index.html"), "<!doctype html><html><head><title>MU</title></head><body><p>MU</p></body></html>");
    const quiet = await serve(clean, {});
    servers.push(quiet);
    await open(`${quiet.origin}/`);
    const second = await browser.requests();
    assert.ok(second.requests.length >= 1 && second.requests.every((r) => r.url.startsWith(quiet.origin)));
  });

  test("the recorder keeps every hop of a redirect, one that leaves the site and comes back included", async () => {
    // finding 16: Chromium reuses a request id across redirect hops; a map keyed by it kept only the last (same-site) hop
    // The page (no Content-Security-Policy, so the request happens) asks its own site for /hop; the site redirects to a second
    // origin; that origin redirects back to the first. Three origins' worth of hops under one request id.
    const home = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x.invalid").pathname;
      if (path === "/hop") {
        res.statusCode = 302;
        res.setHeader("location", `${bounceOrigin}/leave`);
        res.end();
      } else if (path === "/back") {
        res.setHeader("content-type", "image/svg+xml");
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      } else {
        res.setHeader("content-type", "text/html");
        res.end('<!doctype html><html><head><title>MU</title></head><body><img src="/hop" alt=""></body></html>');
      }
    });
    const bounce = createServer((req, res) => {
      res.statusCode = 302;
      res.setHeader("location", `${homeOrigin}/back`);
      res.end();
    });
    await Promise.all([home, bounce].map((s) => new Promise((resolve) => s.listen(0, "127.0.0.1", resolve))));
    const homeOrigin = `http://127.0.0.1:${String(home.address().port)}`;
    const bounceOrigin = `http://127.0.0.1:${String(bounce.address().port)}`;
    try {
      await open(`${homeOrigin}/`);
      const { requests } = await browser.requests();
      const origins = requests.map((r) => new URL(r.url).origin);
      assert.ok(origins.includes(bounceOrigin), `the hop to the other site was lost: ${JSON.stringify(requests.map((r) => r.url))}`);
      assert.ok(requests.some((r) => r.url === `${homeOrigin}/back`), "the hop back to the site was not recorded");
      assert.ok(requests.filter((r) => r.url.startsWith(homeOrigin)).length >= 3, "the page, the first hop and the return were all recorded");
    } finally {
      await Promise.all([home, bounce].map((s) => new Promise((resolve) => { s.close(resolve); s.closeAllConnections(); })));
    }
  });

  /** Words of the safety instructions that must be on screen, by page; each found in the smallest paragraph that holds it. */
  const SAFETY = {
    download: ["If it prints False, stop.", "Stop and delete the file if your browser", "Your browser may say the file isn't commonly downloaded", "Windows may show", "If Smart App Control is on"],
    guide: ["If it prints False, stop and delete the file", "Stop and delete the file if your browser", "Your browser may say the file isn't commonly downloaded", "Windows may show", "If Smart App Control is on", "Petalock is an early preview", "Get Petalock only from", "Windows 11, 64-bit is the only tested setup"],
  };
  /**
   * The warnings read top to bottom as the amendment orders them: the stop rule, then the browser notice, then Windows'
   * SmartScreen screen. Where two share a paragraph (the guide's), the place of the words in it decides. `""` when in order.
   */
  const WARNING_ORDER = ["Stop and delete the file if", "Your browser may say", "Windows may show"];
  const orderProblem = (tops) => {
    const found = WARNING_ORDER.map((start) => tops.find(([phrase]) => phrase.startsWith(start)));
    if (found.includes(undefined)) return "a warning instruction was not looked at";
    for (let i = 1; i < found.length; i += 1) {
      const [before, beforeTop, beforeAt] = found[i - 1];
      const [after, afterTop, afterAt] = found[i];
      if (!(beforeTop < afterTop || (beforeTop === afterTop && beforeAt < afterAt))) return `"${after}" does not come after "${before}"`;
    }
    return "";
  };
  /** What is wrong with the safety instructions on the page now loaded: `[]` when each is on screen, in a box, in order. */
  const safetyProblems = (phrases) =>
    browser.run(
      `const problems = []; const tops = [];
       for (const phrase of arguments[0]) {
         const holders = [...document.querySelectorAll('p')].filter((p) => p.textContent.replace(/\\s+/g, ' ').includes(phrase));
         if (holders.length === 0) { problems.push('missing: ' + phrase); continue; }
         const p = holders[0];
         const r = p.getBoundingClientRect();
         const shown = p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
         if (!shown) problems.push('not shown: ' + phrase);
         if (r.width < 20 || r.height < 8) problems.push('no box: ' + phrase);
         if (getComputedStyle(p).fontSize === '0px') problems.push('no size: ' + phrase);
         if (r.right < 0 || r.left > innerWidth) problems.push('off the screen: ' + phrase);
         tops.push([phrase, r.top + scrollY, p.textContent.replace(/\\s+/g, ' ').indexOf(phrase)]);
       }
       return { problems, tops };`,
      phrases,
    );

  /**
   * The two sentences that tell a reader which files may be run past SmartScreen (review finding 7): the failed-check
   * instruction and the condition for Run anyway. Each is looked for inside its paragraph, so hiding only one of them is caught
   * although the paragraph around it stays on screen.
   */
  const CLAUSES = {
    download: ["If any check you ran on this file failed, don't run it: delete it.", "Otherwise, if the file came from this site or Petalock's GitHub releases, or it printed True in step 2, choose More info, then Run anyway, for that screen only."],
    guide: ["If any check you ran on this file failed, don't run it: delete it.", "Otherwise, if the file came from the download page or Petalock's GitHub releases, or it printed True in the check above, choose More info, then Run anyway, for that screen only."],
  };
  /** What is wrong with those sentences on the page now loaded: `[]` when each one's own text is shown, has a box and is readable. */
  const clauseProblems = (clauses) =>
    browser.run(
      `const problems = [];
       for (const clause of arguments[0]) {
         const flat = (s) => s.replace(/[‘’]/g, "'").replace(/\\s+/g, ' ');
         const holder = [...document.querySelectorAll('p')].find((p) => flat(p.textContent).includes(clause));
         if (!holder) { problems.push('missing: ' + clause); continue; }
         let text = ''; const owners = [];
         const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
         for (let n = walker.nextNode(); n; n = walker.nextNode()) {
           for (const ch of n.data.replace(/[‘’]/g, "'")) {
             if (/\\s/.test(ch)) { if (text === '' || text.endsWith(' ')) continue; text += ' '; } else text += ch;
             owners.push(n);
           }
         }
         const at = text.indexOf(clause);
         if (at === -1) { problems.push('missing: ' + clause); continue; }
         for (const n of new Set(owners.slice(at, at + clause.length))) {
           if (n.data.trim() === '') continue;
           const el = n.parentElement;
           if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) { problems.push('not shown: ' + clause); continue; }
           const range = document.createRange(); range.selectNodeContents(n);
           const rects = [...range.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
           if (rects.length === 0) problems.push('no box: ' + clause);
           if (rects.length > 0 && rects.every((r) => r.right < 0 || r.left > innerWidth)) problems.push('off the screen: ' + clause);
           const css = getComputedStyle(el);
           if (css.fontSize === '0px') problems.push('no size: ' + clause);
           if (/^(rgba\\(\\d+, \\d+, \\d+, 0\\)|transparent)$/.test(css.color)) problems.push('transparent text: ' + clause);
         }
       }
       return problems;`,
      clauses,
    );

  test("the SmartScreen conditions are shown, in both themes and sizes (and a hidden clause is caught)", async () => {
    let looked = 0;
    for (const [name, url] of await pageUrls()) {
      const clauses = CLAUSES[name === "guide" ? "guide" : name === "notfound" ? "" : "download"];
      if (!clauses) continue;
      for (const view of VIEWS) {
        for (const scheme of SCHEMES) {
          await open(url, { width: view.width, height: view.height, scheme });
          assert.deepEqual(await clauseProblems(clauses), [], `${name} ${view.name} ${scheme}`);
          looked += clauses.length;
        }
      }
    }
    assert.ok(looked >= 16, `only ${String(looked)} sentences were looked at`);

    // negative fixtures: only one clause hidden (the paragraph around it, and "Run anyway" itself where it is the other clause,
    // stay on screen), by display and by visibility, on both pages
    const { release } = await built();
    const hideClause = (dir, file, start, end, css) => {
      const html = read(dir, file);
      const clause = new RegExp(`${start}[\\s\\S]*?${end}`).exec(html);
      assert.ok(clause, `${file}: no clause from "${start}"`);
      writeFileSync(join(dir, file), html.replace(clause[0], `<span class="gone">${clause[0]}</span>`));
      appendCss(dir, css);
    };
    const fixtures = [
      ["the qualifying clause, display:none, on the download page", "download", DOWNLOAD, "Otherwise, if the file came from", "for that screen only\\.", ".gone{display:none}"],
      ["the failed-check sentence, visibility:hidden, on the download page", "download", DOWNLOAD, "If any check you ran on this file failed", "delete it\\.", ".gone{visibility:hidden}"],
      ["the qualifying clause, display:none, on the guide", "guide", "guide/index.html", "Otherwise, if the file came from", "for that screen only\\.", ".gone{display:none}"],
      ["the failed-check sentence, visibility:hidden, on the guide", "guide", "guide/index.html", "If any check you ran on this file failed", "delete it\\.", ".gone{visibility:hidden}"],
    ];
    for (const [what, kind, file, start, end, css] of fixtures) {
      const copy = tempDir();
      cpSync(release.outDir, copy, { recursive: true });
      hideClause(copy, file, start, end, css);
      const fixture = await serve(copy, { headers });
      servers.push(fixture);
      await open(`${fixture.origin}${kind === "guide" ? "/guide/" : "/download/"}`);
      assert.ok((await clauseProblems(CLAUSES[kind])).length >= 1, `${what} was not caught`);
      // the paragraph around it is still on screen, so the paragraph test of the safety instructions alone would not notice
      assert.deepEqual((await safetyProblems(SAFETY[kind])).problems, [], `${what}: the paragraph test passes, which is why the clause test exists`);
    }
    // and the same pages without a fault are clean
    const clean = tempDir();
    cpSync(release.outDir, clean, { recursive: true });
    const quiet = await serve(clean, { headers });
    servers.push(quiet);
    for (const [path, kind] of [["/download/", "download"], ["/guide/", "guide"]]) {
      await open(`${quiet.origin}${path}`);
      assert.deepEqual(await clauseProblems(CLAUSES[kind]), []);
    }
  });

  test("the safety instructions are on screen, in order, in both themes and sizes (and a hidden one is caught)", async () => {
    let looked = 0;
    for (const [name, url] of await pageUrls()) {
      const phrases = SAFETY[name === "guide" ? "guide" : name === "notfound" ? "" : "download"];
      if (!phrases) continue;
      for (const view of VIEWS) {
        for (const scheme of SCHEMES) {
          await open(url, { width: view.width, height: view.height, scheme });
          const { problems, tops } = await safetyProblems(phrases);
          assert.deepEqual(problems, [], `${name} ${view.name} ${scheme}`);
          // the warnings' sequence reads top to bottom: the stop rule, then the browser notice, then Windows' screen
          assert.equal(orderProblem(tops), "", `${name} ${view.name} ${scheme}: the warnings are out of order on screen`);
          looked += phrases.length;
        }
      }
    }
    assert.ok(looked >= 60, `only ${String(looked)} instructions were looked at`);

    // negative fixtures: the stop line hidden by CSS (display, visibility, size) and by the hidden attribute
    const { release } = await built();
    for (const [what, edit] of [
      ["display:none", (dir) => appendCss(dir, ".stop{display:none}")],
      ["visibility:hidden", (dir) => appendCss(dir, ".stop{visibility:hidden}")],
      ["font-size:0", (dir) => appendCss(dir, ".stop{font-size:0;height:0;overflow:hidden}")],
      ["the hidden attribute", (dir) => writeFileSync(join(dir, DOWNLOAD), read(dir, DOWNLOAD).replaceAll('<p class="stop">', '<p class="stop" hidden>'))],
    ]) {
      const copy = tempDir();
      cpSync(release.outDir, copy, { recursive: true });
      edit(copy);
      const hidden = await serve(copy, { headers });
      servers.push(hidden);
      await open(`${hidden.origin}/download/`);
      const { problems } = await safetyProblems(SAFETY.download);
      assert.ok(problems.length >= 1, `a stop line hidden by ${what} was not caught`);
    }
    // and the same fixture without the fault is clean
    const clean = tempDir();
    cpSync(release.outDir, clean, { recursive: true });
    const quiet = await serve(clean, { headers });
    servers.push(quiet);
    await open(`${quiet.origin}/download/`);
    assert.deepEqual((await safetyProblems(SAFETY.download)).problems, []);
    assert.equal(orderProblem((await safetyProblems(SAFETY.download)).tops), "");

    // negative fixtures for the order: the warnings' stop rule moved to after Run anyway is caught on both pages, and the
    // same pages unmoved are in order
    for (const [path, file, safety, before] of [
      ["/download/", DOWNLOAD, SAFETY.download, '<p class="dim">These notices mean'],
      ["/guide/", "guide/index.html", SAFETY.guide, "<p>If Smart App Control is on"],
    ]) {
      const moved = tempDir();
      cpSync(release.outDir, moved, { recursive: true });
      const html = read(moved, file);
      const stop = [...html.matchAll(/<p class="stop"><strong>Stop and delete the file if your browser[\s\S]*?<\/strong><\/p>\n?/g)].map((m) => m[0]);
      assert.equal(stop.length, 1, `${file}: one warnings stop rule`);
      assert.ok(html.includes(before), `${file}: ${before} not found`);
      writeFileSync(join(moved, file), html.replace(stop[0], "").replace(before, `${stop[0]}${before}`));
      const fixture = await serve(moved, { headers });
      servers.push(fixture);
      await open(`${fixture.origin}${path}`);
      const { problems, tops } = await safetyProblems(safety);
      assert.deepEqual(problems, [], "moved, but still shown");
      assert.notEqual(orderProblem(tops), "", `${file}: the stop rule moved after Run anyway was not caught`);
      await open(`${quiet.origin}${path}`);
      assert.equal(orderProblem((await safetyProblems(safety)).tops), "", `${file}: unmoved, it is in order`);
    }
  });

  /** The stop lines: the bold text itself, by its words, and the section each belongs in. */
  const STOPS = {
    download: [["If it prints False, stop.", "#check"], ["Stop and delete the file if your browser", "#open"]],
    guide: [["If it prints False, stop and delete the file.", "#check-the-file"], ["Stop and delete the file if your browser", "#the-warnings"]],
  };
  /** What is wrong with the stop lines' own text on the page now loaded: `[]` when each is shown, readable and in its section. */
  const stopProblems = (items) =>
    browser.run(
      `const problems = [];
       for (const [text, section] of arguments[0]) {
         const hits = [...document.querySelectorAll('strong')].filter((s) => s.textContent.replace(/\\s+/g, ' ').trim().startsWith(text));
         if (hits.length !== 1) { problems.push(hits.length + ' bold texts start "' + text + '"'); continue; }
         const s = hits[0];
         const r = s.getBoundingClientRect();
         const css = getComputedStyle(s);
         if (!s.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) problems.push('not shown: ' + text);
         if (r.width < 20 || r.height < 8) problems.push('no box: ' + text);
         if (css.fontSize === '0px') problems.push('no size: ' + text);
         if (/^(rgba\\(\\d+, \\d+, \\d+, 0\\)|transparent)$/.test(css.color)) problems.push('transparent text: ' + text);
         if (s.closest(section) === null) problems.push('not inside ' + section + ': ' + text);
         // Task 13l #6: every line of the stop text, the bold words and the paragraph around them, must lie inside every ancestor that
         // clips (overflow other than visible, which a max-height needs to cut anything; a line clamp cuts by itself, so no stop
         // line may sit under one). A box that is merely not zero says nothing of whether the last line can be read.
         const linesOf = (node) => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()].filter((q) => q.width >= 1 && q.height >= 1); };
         const lines = [...linesOf(s), ...(s.closest('p') ? linesOf(s.closest('p')) : [])];
         if (lines.length === 0) problems.push('no line of text: ' + text);
         const slack = 2;
         for (let a = s; a; a = a.parentElement) {
           const style = getComputedStyle(a);
           // a clip-path paints only part of the box and leaves every rectangle where it was: not measured here, so refused on the
           // stop line and on everything around it
           if (style.clipPath !== 'none' && style.clipPath !== '') { problems.push('a clip-path on ' + a.tagName.toLowerCase() + '.' + a.className + ': ' + text); continue; }
           if (a === document.documentElement) continue;
           if (style.webkitLineClamp !== 'none' && style.webkitLineClamp !== '') { problems.push('cut by a line clamp (' + a.tagName.toLowerCase() + '.' + a.className + '): ' + text); continue; }
           if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
           const box = a.getBoundingClientRect();
           const left = box.left + a.clientLeft; const top = box.top + a.clientTop;
           const right = left + a.clientWidth; const bottom = top + a.clientHeight;
           const out = lines.filter((q) => q.top < top - slack || q.bottom > bottom + slack || q.left < left - slack || q.right > right + slack);
           if (out.length > 0) problems.push('clipped by ' + a.tagName.toLowerCase() + '.' + a.className + ', ' + out.length + ' of ' + lines.length + ' lines outside it: ' + text);
         }
       }
       return problems;`,
      items,
    );

  test("each stop line's own text is shown inside its section, in both guide states (and a hidden or moved one is caught)", async () => {
    const pages = [...(await pageUrls()), await guideSoonUrl()].filter(([name]) => name !== "notfound");
    let looked = 0;
    for (const [name, url] of pages) {
      const items = STOPS[name.startsWith("guide") ? "guide" : "download"];
      for (const view of VIEWS) {
        for (const scheme of SCHEMES) {
          await open(url, { width: view.width, height: view.height, scheme });
          assert.deepEqual(await stopProblems(items), [], `${name} ${view.name} ${scheme}`);
          looked += items.length;
        }
      }
    }
    assert.equal(looked, 4 * 2 * 2 * 2, "four pages, two stop lines each, both sizes, both themes");

    // negative fixtures: only the bold text hidden (the paragraph around it still passes the paragraph test), and the stop
    // line moved to another section
    const { release } = await built();
    const moveStop = (dir, file, text, from, into) => {
      const html = read(dir, file);
      const stop = [...html.matchAll(/<p class="stop"><strong>[\s\S]*?<\/strong><\/p>/g)].map((m) => m[0]).find((p) => p.includes(text));
      assert.ok(stop, `${file}: no stop paragraph "${text}"`);
      const without = html.replace(stop, "");
      assert.notEqual(without, html);
      assert.ok(without.includes(into), `${file}: ${into} not found`);
      writeFileSync(join(dir, file), without.replace(into, `${stop}${into}`));
      assert.ok(from);
    };
    const fixtures = [
      ["visibility:hidden on the bold text only", "download", (dir) => appendCss(dir, ".stop strong{visibility:hidden}")],
      ["transparent bold text", "download", (dir) => appendCss(dir, ".stop strong{color:transparent}")],
      ["zero-size bold text", "download", (dir) => appendCss(dir, ".stop strong{font-size:0}")],
      ["the guide's bold text hidden", "guide", (dir) => appendCss(dir, ".stop strong{visibility:hidden}")],
      ["the download page's step 3 stop line moved to step 1", "download", (dir) => moveStop(dir, DOWNLOAD, "Stop and delete the file if your browser", "#open", '</li>\n<li id="check">')],
      ["the guide's warning stop line moved to Install", "guide", (dir) => moveStop(dir, "guide/index.html", "Stop and delete the file if your browser", "#the-warnings", '</section>\n<section id="check-the-file">')],
    ];
    for (const [what, kind, edit] of fixtures) {
      const copy = tempDir();
      cpSync(release.outDir, copy, { recursive: true });
      edit(copy);
      const fixture = await serve(copy, { headers });
      servers.push(fixture);
      await open(`${fixture.origin}${kind === "guide" ? "/guide/" : "/download/"}`);
      assert.ok((await stopProblems(STOPS[kind])).length >= 1, `${what} was not caught`);
    }
    // and the same fixture without a fault is clean
    const clean = tempDir();
    cpSync(release.outDir, clean, { recursive: true });
    const quiet = await serve(clean, { headers });
    servers.push(quiet);
    for (const [path, kind] of [["/download/", "download"], ["/guide/", "guide"]]) {
      await open(`${quiet.origin}${path}`);
      assert.deepEqual(await stopProblems(STOPS[kind]), []);
    }
  });

  test("axe finds nothing on each page at 1280x800 and 390x844, light and dark", { skip: axePath ? false : "axe-core is not installed (npm ci in ui/)" }, async () => {
    const source = readFileSync(axePath, "utf8");
    let runs = 0;
    const tally = { passes: 0, inapplicable: 0, incomplete: [] };
    for (const [name, url] of await allPageUrls()) {
      for (const view of VIEWS) {
        for (const scheme of SCHEMES) {
          await open(url, { width: view.width, height: view.height, scheme });
          assert.equal(await browser.run("return matchMedia('(prefers-color-scheme: dark)').matches"), scheme === "dark", "the colour scheme was not applied");
          const result = await runAxe(browser, source);
          assert.deepEqual(result.violations, [], `${name} ${view.name} ${scheme}: axe violations`);
          assert.ok(result.passes > 20, `${name} ${view.name} ${scheme}: axe passed only ${String(result.passes)} rules`);
          tally.passes += result.passes;
          tally.inapplicable += result.inapplicable;
          for (const item of result.incomplete) tally.incomplete.push(`${name} ${view.name} ${scheme}: ${item.id} (${item.targets.map((t) => t.split(" :: ")[0]).join(" | ")})`);
          runs += 1;
        }
      }
    }
    assert.equal(runs, 32, "eight pages (the landing page, the download page and the start page in both states, the guide, the not-found page), two sizes, two themes");
    // the skipped count the plan asks to record: rules axe could not decide ("incomplete") and rules that did not apply
    console.log(`# axe: ${String(runs)} runs, ${String(tally.passes)} rule passes, ${String(tally.inapplicable)} not applicable, ${String(tally.incomplete.length)} could not be decided${tally.incomplete.length ? `: ${tally.incomplete.join("; ")}` : ""}`);
    // Task 13x: the landing page's video has no caption track (the picture shows each sound's cue; the plan records that judgment), so axe may
    // list `video-caption` as "needs review" (incomplete), never as a violation; the result is named, not left in the list above
    const captionReview = tally.incomplete.filter((line) => /video-caption/.test(line));
    assert.ok(captionReview.every((line) => /^landing/.test(line)), "video-caption is reported on the landing pages only");
    console.log(`# axe: video-caption ${captionReview.length === 0 ? "was not reported as needing review" : `needs review (incomplete) in ${String(captionReview.length)} of the 8 landing runs`}`);
  });

  test("no page scrolls sideways, and the guide's picture shows only from 1024 px", async () => {
    let looked = 0;
    for (const [name, url] of await allPageUrls()) {
     for (const scheme of SCHEMES) {
      for (const width of [320, 390, 640, 641, 900, 901, 1023, 1024, 1280, 1536]) {
        // the two required sizes are exactly 1280x800 and 390x844 (review finding 10), in both themes
        await open(url, { width, height: width === 390 ? 844 : 800, scheme });
        const [scrollWidth, clientWidth] = await browser.run("return [document.documentElement.scrollWidth, document.documentElement.clientWidth]");
        assert.ok(scrollWidth <= clientWidth, `${name} ${scheme} at ${String(width)}: the page is ${String(scrollWidth)} wide in a window of ${String(clientWidth)}`);
        // Task 12: the words keep the side margin (16 px on a phone, more above), never touching the window's edge
        const [checked, touching] = await browser.run(
          `const out = []; let n = 0;
           for (const e of document.querySelectorAll('main p, main h1, main h2, main h3, main li, .hc p, .hc h1, .ghero h1, .ghero p, footer p, footer a, .btn')) {
             // the lines of words themselves (a range over the element's contents), not the box that holds them and its padding
             const range = document.createRange(); range.selectNodeContents(e);
             const lines = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0); if (lines.length === 0) continue; n += 1;
             for (const r of lines) if (r.left < 16 || r.right > document.documentElement.clientWidth - 16) { out.push(e.textContent.trim().slice(0, 30) + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); break; }
           }
           return [n, out.slice(0, 3)];`,
        );
        assert.ok(checked >= (["notfound", "start-soon"].includes(name) ? 2 : 5), `${name} at ${String(width)}: only ${String(checked)} blocks of words were measured`);
        assert.deepEqual(touching, [], `${name} at ${String(width)}: words touch the window's edge`);
        looked += 1;
        if (name === "guide") {
          const shown = await browser.run("const p = document.querySelector('.ghero .ht'); return p !== null && getComputedStyle(p).display !== 'none'");
          assert.equal(shown, width >= 1024, `the guide's picture at ${String(width)}`);
        }
      }
     }
    }
    assert.equal(looked, 160, "eight pages at ten widths in two themes");
  });

  test("no text sits on the picture's lines", async () => {
    const box = `(selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }`;
    const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    let compared = 0;
    for (const [name, url] of await pageUrls()) {
      if (name === "download-soon") continue;
      for (const width of [320, 390, 641, 820, 900, 901, 1023, 1024, 1180, 1280, 1536, 1920]) {
        await open(url, { width, height: 900 });
        const lines = await browser.run(`return (${box})(${JSON.stringify(name === "guide" ? ".ghero .ht g" : name === "download" ? ".hero .ht-d" : ".nf .ht")})`).catch(() => null);
        if (name === "guide" && width < 1024) continue;
        assert.ok(lines, `${name} at ${String(width)}: no picture to measure`);
        if (width === 1280) {
          const rule = await browser.run(`return [...document.querySelectorAll(${JSON.stringify(name === "guide" ? ".ghero .ht path" : name === "download" ? ".hero .ht-d path" : ".nf .ht path")})].map((p) => getComputedStyle(p).fillRule)`);
          assert.equal(rule.length, 26, `${name}: twenty-six lines are drawn`);
          assert.ok(rule.every((r) => r === "evenodd"), `${name}: the lines are filled solid, not as ribbons`);
        }
        // the lines of text themselves (a range over each element's words), not the boxes that hold them
        const words = await browser.run(
          `const out = [];
           for (const e of document.querySelectorAll(${JSON.stringify(name === "guide" ? ".ghero h1, .ghero p span, .top a" : name === "download" ? ".hero .ht-text > *, .hero .ht-text a, .hero .btn, .top a" : ".nf .box > *, .nf .btn, .top a")})) {
             const range = document.createRange();
             range.selectNodeContents(e);
             for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) out.push([e.textContent.trim().slice(0, 20), r.left, r.top, r.right, r.bottom]);
           }
           return out;`,
        );
        assert.ok(words.length >= 3, `${name}: only ${String(words.length)} text lines were found`);
        for (const [text, ...rect] of words) {
          assert.equal(meets(lines, rect), false, `${name} at ${String(width)}: "${String(text)}" sits on the picture (${JSON.stringify(lines.map(Math.round))} and ${JSON.stringify(rect.map(Math.round))})`);
          compared += 1;
        }
      }
    }
    assert.ok(compared > 200, `only ${String(compared)} comparisons`);
  });

  test("the PowerShell box shows its whole line and the fingerprint folds open", async () => {
    const pages = [...(await pageUrls()), await guideSoonUrl()];
    for (const [name, url] of pages) {
      if (name === "notfound") continue;
      const isGuide = name.startsWith("guide");
      const version = /^PowerShell lines? .*, for (version \d+\.\d+\.\d+|the first release)$/;
      for (const view of VIEWS) {
        await open(url, { width: view.width, height: view.height });
        const boxes = await browser.run("return [...document.querySelectorAll('textarea')].map((t) => ({ readOnly: t.readOnly, rows: t.rows, label: t.labels.length > 0 ? t.labels[0].textContent.trim() : '', clipped: t.scrollHeight > t.clientHeight + 1, text: t.value }))");
        assert.equal(boxes.length, isGuide ? 4 : 2, `${name}: the text boxes`);
        for (const b of boxes) {
          assert.equal(b.readOnly, true);
          assert.equal(b.clipped, false, `${name} at ${view.name}: "${b.label}" is cut off inside its box`);
        }
        const [box, alt, gh, ghAlt] = boxes;
        assert.equal(box.rows, 3);
        // the page's own line has the plain label; the guide's names its version (finding 6)
        assert.match(box.label, isGuide ? /^PowerShell line to check the file, for (version \d+\.\d+\.\d+|the first release)$/ : /^PowerShell line to check the file$/);
        assert.ok(box.text.startsWith('(Get-FileHash -LiteralPath "$HOME\\Downloads\\Petalock_'), box.text);
        // the two-line alternative: a path typed once, as data (correction 3)
        assert.match(alt.label, isGuide ? /^PowerShell lines for a file saved elsewhere or renamed, for (version \d+\.\d+\.\d+|the first release)$/ : /^PowerShell lines for a file saved elsewhere or renamed$/);
        const lines = alt.text.split("\n");
        assert.equal(lines.length, 2, `${name}: the alternative is two lines`);
        assert.equal(lines[0], '$f = Read-Host "Full path of the downloaded file"');
        assert.ok(lines[1].startsWith('(Get-FileHash -LiteralPath $f).Hash -eq "'), lines[1]);
        assert.equal(alt.text.includes("Downloads"), false, "the alternative names no default path");
        if (isGuide) {
          assert.ok(version.test(box.label) && version.test(alt.label));
          assert.match(gh.label, /^GitHub build record check/);
          assert.ok(gh.text.startsWith('gh attestation verify "$HOME\\Downloads\\Petalock_'), gh.text);
          assert.ok(gh.text.includes(`--cert-identity "${IDENTITY}"`), gh.text);
          assert.match(ghAlt.label, /^GitHub build record check for the file at that path/);
          assert.ok(ghAlt.text.startsWith("gh attestation verify $f --repo "), ghAlt.text);
          assert.ok(ghAlt.text.includes(`--cert-identity "${IDENTITY}"`), ghAlt.text);
        }
      }
    }
    await open((await pageUrls())[0][1]);
    const folded = await browser.run("const d = document.querySelector('details'); const before = d.open; d.querySelector('summary').click(); return [before, d.open]");
    assert.deepEqual(folded, [false, true]);
  });

  test("high contrast: the picture takes the system's text colour and the band is not drawn", async () => {
    for (const [name, url] of await pageUrls()) {
      if (name === "download-soon") continue;
      await open(url, { width: 1280, height: 800, forced: true });
      const seen = await browser.run(
        `const pic = document.querySelector('.hero .ht-d, .ghero .ht, .nf .ht'); const band = document.querySelector('.band');
         const probe = document.createElement('span'); probe.style.color = 'CanvasText'; document.body.append(probe);
         const text = getComputedStyle(probe).color; probe.remove();
         return { forcedOn: matchMedia('(forced-colors: active)').matches, fill: getComputedStyle(pic.querySelector('path')).fill, text, band: band === null ? 'none' : getComputedStyle(band).display };`,
      );
      assert.equal(seen.forcedOn, true);
      assert.equal(seen.fill, seen.text, `${name}: the picture's fill is ${seen.fill}, not the system text colour ${seen.text}`);
      if (name === "download") assert.equal(seen.band, "none");
    }
  });

  // -------------------------------------------------------------------------------------------------------------------
  // Task 13j in a real browser: the top bar on every page, the landing page alone, the start page.

  /** A copy of the release build with `css` added to the style sheet (a planted fault for a browser check), served. */
  const plantedBuild = async (css, edit = () => {}) => {
    const { release } = await built();
    const copy = tempDir();
    cpSync(release.outDir, copy, { recursive: true });
    appendCss(copy, css);
    edit(copy);
    const server = await serve(copy, { headers });
    servers.push(server);
    return server;
  };

  /** What is wrong with the top bar of the page now loaded at `width`: all three links and the brand shown, the brand never underlined, the current page's link underlined. */
  const topBarProblems = async (width) => {
    const seen = await browser.run(
      `const nav = document.querySelector('nav.top');
       const links = [...nav.querySelectorAll('a')].map((a) => {
         const r = a.getBoundingClientRect();
         return { text: a.textContent.trim(), shown: a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), left: r.left, right: r.right, top: r.top, bottom: r.bottom, line: getComputedStyle(a).textDecorationLine, current: a.getAttribute('aria-current'), here: a.classList.contains('here') };
       });
       return { links, hide: document.querySelector('.hide-s') !== null };`,
    );
    const out = [];
    if (JSON.stringify(seen.links.map((l) => l.text)) !== JSON.stringify(["Petalock", "Download", "Guide", "Source code"])) out.push(`the links are ${JSON.stringify(seen.links.map((l) => l.text))}`);
    for (const l of seen.links) {
      if (!l.shown || l.right - l.left < 8 || l.bottom - l.top < 8) out.push(`${l.text} is not shown`);
      else if (l.left < 0 || l.right > width) out.push(`${l.text} is off the screen (${String(Math.round(l.left))}..${String(Math.round(l.right))})`);
    }
    const [brand, ...rest] = seen.links;
    if (brand && brand.line !== "none") out.push(`the brand is underlined (${brand.line})`);
    for (const l of rest) if ((l.current === "page" || l.here) && l.line !== "underline") out.push(`${l.text} is the current page's link and is not underlined`);
    if (width <= 640 && rest.length === 3 && !(rest[0].top >= brand.bottom - 1)) out.push("on a phone the three links are not on a second row");
    if (width > 640 && rest.length === 3 && !(Math.abs(rest[0].top - brand.top) < 20)) out.push("on a wide screen the links are not in the bar's one row");
    if (seen.hide) out.push("a hide-s element is left");
    return out;
  };

  test("top_bar_has_three_links_on_every_page (in the browser: all three shown at 1280x800 and 390x844, the brand never underlined)", async () => {
    let looked = 0;
    for (const [name, url] of await allPageUrls()) {
      for (const view of VIEWS) {
        for (const scheme of SCHEMES) {
          await open(url, { width: view.width, height: view.height, scheme });
          assert.deepEqual(await topBarProblems(view.width), [], `${name} ${view.name} ${scheme}`);
          looked += 1;
        }
      }
    }
    assert.equal(looked, 32, "eight pages, two sizes, two themes");
    // the landing page's brand is the current page's link and is still not underlined, on hover too
    await open((await allPageUrls())[0][1]);
    const brand = await browser.run("const a = document.querySelector('nav.top a.brand'); return [a.getAttribute('aria-current'), getComputedStyle(a).textDecorationLine]");
    assert.deepEqual(brand, ["page", "none"]);
    // the check fires: a link hidden (the old phone fix), a brand underlined, the page's own link not underlined; and a quiet page is clean
    const hidden = await plantedBuild(".top a:last-child{display:none}");
    await open(`${hidden.origin}/guide/`, { width: 390, height: 844 });
    assert.ok((await topBarProblems(390)).some((p) => /Source code/.test(p)), "a hidden Source code link was not caught");
    const underlined = await plantedBuild(".top a.brand,.top a.brand[aria-current]{text-decoration:underline !important}");
    await open(`${underlined.origin}/`);
    assert.ok((await topBarProblems(1280)).some((p) => /brand is underlined/.test(p)), "an underlined brand was not caught");
    const plain = await plantedBuild(".top a[aria-current]:not(.brand){text-decoration:none}");
    await open(`${plain.origin}/download/`);
    assert.ok((await topBarProblems(1280)).some((p) => /not underlined/.test(p)), "a current link without its underline was not caught");
    await open(`${plain.origin}/guide/`, { width: 390, height: 844 });
    assert.ok((await topBarProblems(390)).some((p) => /not underlined/.test(p)));
  });

  // ---- the landing page alone ----

  /** The design's close-up regions of the screenshot's own pixels: x, y, width, height. */
  const REGIONS = { "/img/item.png": [896, 180, 368, 184], "/img/files.png": [896, 445, 368, 345], "/img/backup.png": [896, 120, 368, 330] };

  const landing = async () => (await allPageUrls())[0];

  /** What is wrong with the six images of the landing page now loaded: the loading attributes, then each scrolled into view and waited for. (Task 13x: the opening is the video, so all six are the tour's and say lazy.) */
  const imageProblems = async () => {
    const out = [];
    const attrs = await browser.run("return [...document.querySelectorAll('img')].map((i) => [i.getAttribute('src'), i.getAttribute('loading'), i.loading])");
    if (attrs.length !== 6) out.push(`${String(attrs.length)} images, not six`);
    attrs.forEach(([src, attribute, property]) => {
      if (attribute !== "lazy" || property !== "lazy") out.push(`${src} loads ${String(attribute ?? property)}`);
    });
    const loaded = await browser.runAsync(
      `const done = arguments[arguments.length - 1]; const imgs = [...document.querySelectorAll('img')]; const out = []; let i = 0;
       const next = () => {
         if (i >= imgs.length) return done(out);
         const img = imgs[i]; img.scrollIntoView({ block: 'center' }); const started = Date.now();
         const wait = () => {
           if (img.complete && img.naturalWidth > 0) { out.push([img.getAttribute('src'), img.naturalWidth]); i += 1; next(); }
           else if (Date.now() - started > 5000) { out.push([img.getAttribute('src'), 0]); i += 1; next(); }
           else setTimeout(wait, 50);
         };
         wait();
       };
       next();`,
    );
    if (loaded.length !== 6) out.push(`${String(loaded.length)} images were waited for`);
    for (const [src, width] of loaded) if (width !== 1280) out.push(`${src} came with naturalWidth ${String(width)}`);
    return out;
  };

  test("landing: all six images load lazily and arrive at 1280 wide once scrolled into view (light and dark)", async () => {
    const [, url] = await landing();
    for (const scheme of SCHEMES) {
      await open(url, { scheme });
      assert.deepEqual(await imageProblems(), [], scheme);
    }
    // the check fires: a screenshot that does not exist (it never arrives), and the opening's image set to load lazily
    const lost = await plantedBuild("", (dir) => rmSync(join(dir, "img", "files.png")));
    await open(`${lost.origin}/`);
    assert.ok((await imageProblems()).some((p) => /files\.png came with naturalWidth 0/.test(p)), "a missing screenshot was not caught");
    const eager = await plantedBuild("", (dir) => writeFileSync(join(dir, LANDING), read(dir, LANDING).replace('<img class="shot" src="/img/item.png" width="1280" height="800" loading="lazy"', '<img class="shot" src="/img/item.png" width="1280" height="800"')));
    await open(`${eager.origin}/`);
    assert.ok((await imageProblems()).some((p) => /item\.png loads auto/.test(p)), "a tour image that is not lazy was not caught");
  });

  /** What is wrong with the close-up boxes of the page now loaded: each shows the design's region of its screenshot (offset and scale). */
  const regionProblems = () =>
    browser.run(
      `const regions = arguments[0]; const out = []; let n = 0;
       for (const box of document.querySelectorAll('.zoom')) {
         const img = box.querySelector('img'); const want = regions[img.getAttribute('src')];
         if (!want) { out.push('no region for ' + img.getAttribute('src')); continue; }
         const [zx, zy, zw, zh] = want; const b = box.getBoundingClientRect(); const i = img.getBoundingClientRect(); const s = b.width / zw; n += 1;
         const close = (a, c) => Math.abs(a - c) < 1.5;
         if (!close(i.width, 1280 * s)) out.push(img.getAttribute('src') + ' scale: ' + i.width + ' not ' + 1280 * s);
         if (!close(i.left - b.left, -zx * s)) out.push(img.getAttribute('src') + ' x offset: ' + (i.left - b.left) + ' not ' + -zx * s);
         if (!close(i.top - b.top, -zy * s)) out.push(img.getAttribute('src') + ' y offset: ' + (i.top - b.top) + ' not ' + -zy * s);
         if (!close(b.height, zh * s)) out.push(img.getAttribute('src') + ' box height: ' + b.height + ' not ' + zh * s);
       }
       if (n !== 3) out.push(n + ' close-ups, not three');
       return out;`,
      REGIONS,
    );

  /** What is wrong with the scenes at the width now set: side by side and tilted when `wide`, stacked and flat when not (text first). */
  const sceneProblems = (wide) =>
    browser.run(
      `const wide = arguments[0]; const out = []; const scenes = [...document.querySelectorAll('.scene')];
       if (scenes.length !== 3) out.push(scenes.length + ' scenes');
       scenes.forEach((scene, k) => {
         const tx = scene.querySelector('.tx').getBoundingClientRect(); const depth = scene.querySelector('.depth').getBoundingClientRect(); const img = scene.querySelector('.depth > img');
         const transform = getComputedStyle(img).transform;
         if (wide) {
           const mirrored = k === 1;
           const apart = mirrored ? depth.right <= tx.left + 2 : tx.right <= depth.left + 2;
           if (!apart) out.push('scene ' + k + ' is not side by side (text ' + Math.round(tx.left) + '..' + Math.round(tx.right) + ', screen ' + Math.round(depth.left) + '..' + Math.round(depth.right) + ')');
           if (transform === 'none') out.push('scene ' + k + ' is not tilted');
         } else {
           if (!(depth.top >= tx.bottom - 1)) out.push('scene ' + k + ' is not stacked, text first');
           if (transform !== 'none') out.push('scene ' + k + ' is tilted (' + transform + ')');
         }
       });
       return out;`,
      wide,
    );

  test("landing: each close-up shows its region, scenes tilt at 801 and are flat at 800 and 390, close-ups sit under their screen on a phone", async () => {
    const [, url] = await landing();
    for (const scheme of SCHEMES) {
      for (const width of [1280, 801]) {
        await open(url, { width, height: 900, scheme });
        assert.deepEqual(await regionProblems(), [], `${scheme} ${String(width)}: close-up regions`);
        assert.deepEqual(await sceneProblems(true), [], `${scheme} ${String(width)}: tilted, side by side`);
      }
      for (const width of [800, 390]) {
        await open(url, { width, height: width === 390 ? 844 : 900, scheme });
        assert.deepEqual(await regionProblems(), [], `${scheme} ${String(width)}: close-up regions`);
        assert.deepEqual(await sceneProblems(false), [], `${scheme} ${String(width)}: stacked, flat`);
      }
      // at 390x844 each close-up is under its screenshot, at least 300 px wide, and inside the column, in both themes (review finding 10)
      await open(url, { width: 390, height: 844, scheme });
      const phone = await browser.run(
        `return [...document.querySelectorAll('.scene')].map((s) => { const shot = s.querySelector('.depth > img').getBoundingClientRect(); const z = s.querySelector('.zoom').getBoundingClientRect(); return { under: z.top >= shot.bottom - 1, width: z.width, left: z.left, right: z.right }; });`,
      );
      assert.equal(phone.length, 3);
      for (const [i, z] of phone.entries()) {
        assert.ok(z.under, `${scheme}: close-up ${String(i)} is not under its screenshot`);
        assert.ok(z.width >= 300 && z.width <= 369, `${scheme}: close-up ${String(i)} is ${String(z.width)} px wide`);
        assert.ok(z.left >= 0 && z.right <= 390, `${scheme}: close-up ${String(i)} leaves the screen`);
      }
    }
    // the check fires: a wrong region, a scene that stays tilted on a phone, a close-up that overlaps its screen on a phone
    const wrongRegion = await plantedBuild(".landing .depth .zoom-pw{--zx:10}");
    await open(`${wrongRegion.origin}/`);
    assert.ok((await regionProblems()).some((p) => /x offset/.test(p)), "a wrong region was not caught");
    const stillTilted = await plantedBuild("@media (max-width:800px){.landing .depth>img{transform:rotateY(-14deg)}}");
    await open(`${stillTilted.origin}/`, { width: 390, height: 844 });
    assert.ok((await sceneProblems(false)).some((p) => /tilted/.test(p)), "a tilted scene on a phone was not caught");
    const overlapping = await plantedBuild("@media (max-width:800px){.landing .depth .zoom{position:absolute;bottom:0;right:0}}");
    await open(`${overlapping.origin}/`, { width: 390, height: 844 });
    const over = await browser.run("return [...document.querySelectorAll('.scene')].some((s) => s.querySelector('.zoom').getBoundingClientRect().top < s.querySelector('.depth > img').getBoundingClientRect().bottom - 1)");
    assert.equal(over, true, "an overlapping close-up on a phone was not caught");
  });

  /** How many columns the children of `selector` make (distinct left edges). */
  const columns = (selector) => browser.run(`return new Set([...document.querySelectorAll(${JSON.stringify(`${selector} > *`)})].map((e) => Math.round(e.getBoundingClientRect().left))).size`);
  /** What is wrong with the columns at the width now set; `want` is [tiles, how it's built, fine print]. */
  const columnProblems = async (want) => {
    const got = [await columns(".tiles"), await columns(".b4"), await columns(".f3")];
    return JSON.stringify(got) === JSON.stringify(want) ? [] : [`columns ${JSON.stringify(got)}, not ${JSON.stringify(want)}`];
  };

  test("landing: the tiles and 'How it's built' are four columns at 1001 and two at 1000 (one at 640), the fine print three and one", async () => {
    const [, url] = await landing();
    for (const scheme of SCHEMES) {
      for (const [width, want] of [[1280, [4, 4, 3]], [1001, [4, 4, 3]], [1000, [2, 2, 1]], [641, [2, 2, 1]], [640, [1, 1, 1]], [390, [1, 1, 1]]]) {
        await open(url, { width, height: width === 390 ? 844 : 800, scheme });
        assert.deepEqual(await columnProblems(want), [], `${scheme} at ${String(width)}`);
      }
    }
    // the check fires: tiles that stay at four columns at 1000
    const stuck = await plantedBuild("@media (max-width:1000px){.landing .tiles{grid-template-columns:repeat(4,minmax(0,1fr))}}");
    await open(`${stuck.origin}/`, { width: 1000, height: 900 });
    assert.notDeepEqual(await columnProblems([2, 2, 1]), [], "tiles that stay at four columns were not caught");
  });

  /** What is wrong with the tile text colours of the page now loaded: the heading #1f2a44 and the paragraph #545e75, in either theme. */
  const tileColourProblems = () =>
    browser.run(
      `const out = []; const tiles = [...document.querySelectorAll('.tiles > *')]; if (tiles.length !== 4) out.push(tiles.length + ' tiles');
       for (const t of tiles) {
         const h = getComputedStyle(t.querySelector('h3')).color; const p = getComputedStyle(t.querySelector('p')).color;
         if (h !== 'rgb(31, 42, 68)') out.push('heading ' + h); if (p !== 'rgb(84, 94, 117)') out.push('paragraph ' + p);
       }
       return out;`,
    );

  test("landing: the tiles' text is #1f2a44 and #545e75 in both themes", async () => {
    const [, url] = await landing();
    for (const scheme of SCHEMES) {
      await open(url, { scheme });
      assert.deepEqual(await tileColourProblems(), [], scheme);
    }
    const faded = await plantedBuild(".landing .tiles p{color:var(--dim) !important}");
    await open(`${faded.origin}/`, { scheme: "dark" });
    assert.notDeepEqual(await tileColourProblems(), [], "the dark theme's light paragraph colour on the cream tile was not caught");
  });

  /** Tab through the page with the keyboard; every stop as `{ band, href, ring, want, focusVisible }` (the ring colour and what `--focus-blue` is). */
  const tabStops = async () => {
    await browser.run("window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur();");
    const stops = [];
    for (let i = 0; i < 60; i += 1) {
      await browser.press("");
      const stop = await browser.run(
        `const a = document.activeElement; if (!a || a === document.body) return null;
         const seen = (window.__tabbed ??= new WeakSet()); if (seen.has(a)) return a.tagName === 'VIDEO' ? 'inside' : 'again'; seen.add(a);
         const probe = (name) => { const s = document.createElement('span'); s.style.color = 'var(' + name + ')'; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; };
         const css = getComputedStyle(a);
         return { text: a.textContent.trim().slice(0, 30), href: a.getAttribute('href'), band: a.closest('.bd.blue') ? 'blue' : a.closest('.bd.navy') ? 'navy' : a.closest('footer') ? 'footer' : a.closest('.hero') ? 'hero' : 'paper', focusVisible: a.matches(':focus-visible'), ring: css.outlineColor, style: css.outlineStyle, width: css.outlineWidth, blue: probe('--focus-blue'), paper: probe('--focus') };`,
      );
      if (stop === null || stop === "again") break;
      // the player's own controls take Tab stops of their own while the video stays the page's active element (Task 13x): not a new stop
      if (stop === "inside") continue;
      stops.push(stop);
    }
    return stops;
  };
  const ringProblems = (stops) => {
    const out = [];
    const band = stops.filter((s) => s.band === "blue" || s.band === "navy");
    if (band.length < 6) out.push(`only ${String(band.length)} links on the blue and navy bands were reached by keyboard`);
    for (const s of band) {
      if (!s.focusVisible || s.style !== "solid" || s.width !== "2px") out.push(`${s.text}: no focus ring (${s.style} ${s.width})`);
      if (s.ring !== s.blue) out.push(`${s.text}: the ring is ${s.ring}, not --focus-blue ${s.blue}`);
    }
    const foot = stops.filter((s) => s.band === "footer");
    if (foot.length < 4) out.push(`only ${String(foot.length)} footer links were reached`);
    for (const s of foot) if (s.ring !== s.paper || s.ring === s.blue) out.push(`${s.text}: the footer's ring should be the page's own blue, not ${s.ring}`);
    return out;
  };

  test("landing: every link on the blue and navy bands shows the --focus-blue ring when tabbed to (light and dark)", async () => {
    const [, url] = await landing();
    for (const scheme of SCHEMES) {
      await open(url, { scheme });
      const stops = await tabStops();
      assert.ok(stops.length >= 14, `${scheme}: only ${String(stops.length)} tab stops`);
      assert.deepEqual(ringProblems(stops), [], scheme);
    }
    // the check fires: the band's ring set back to the paper's blue
    const wrong = await plantedBuild(".landing .bd :focus-visible{outline-color:var(--focus) !important}");
    await open(`${wrong.origin}/`);
    assert.ok(ringProblems(await tabStops()).length >= 1, "a wrong ring colour on the bands was not caught");
  });

  /** What is wrong with the landing page in a contrast theme: the band into blue hidden, each band's 1 px top border, the screenshots' 1 px and the close-ups' 2 px borders. */
  const contrastProblems = () =>
    browser.run(
      `const out = []; if (!matchMedia('(forced-colors: active)').matches) out.push('forced colours are not on');
       const probe = document.createElement('span'); probe.style.color = 'CanvasText'; document.body.append(probe); const text = getComputedStyle(probe).color; probe.remove();
       const band2 = document.querySelector('.band2'); if (band2 && getComputedStyle(band2).display !== 'none') out.push('the band into blue is drawn');
       const bands = [...document.querySelectorAll('.hc3, .bd')]; if (bands.length < 4) out.push(bands.length + ' bands');
       for (const b of bands) { const c = getComputedStyle(b); if (c.borderTopWidth !== '1px' || c.borderTopStyle !== 'solid' || c.borderTopColor !== text) out.push('a band has no 1px top border (' + c.borderTopWidth + ' ' + c.borderTopStyle + ' ' + c.borderTopColor + ')'); }
       const shots = [...document.querySelectorAll('img.shot')]; if (shots.length !== 3) out.push(shots.length + ' screenshots');
       for (const s of shots) { const c = getComputedStyle(s); if (c.borderTopWidth !== '1px' || c.borderTopStyle !== 'solid') out.push('a screenshot has no 1px border'); }
       const videos = [...document.querySelectorAll('video.film')]; if (videos.length !== 1) out.push(videos.length + ' videos');
       for (const v of videos) { const c = getComputedStyle(v); if (c.borderTopWidth !== '1px' || c.borderTopStyle !== 'solid' || c.borderTopColor !== text) out.push('the video has no 1px CanvasText border (' + c.borderTopWidth + ' ' + c.borderTopStyle + ' ' + c.borderTopColor + ')'); }
       const zooms = [...document.querySelectorAll('.zoom')]; if (zooms.length !== 3) out.push(zooms.length + ' close-ups');
       for (const z of zooms) { const c = getComputedStyle(z); if (c.borderTopWidth !== '2px' || c.borderTopStyle !== 'solid') out.push('a close-up has no 2px border'); }
       return out;`,
    );

  test("landing: in a Windows contrast theme the band into blue is hidden and each band, screenshot and close-up has its border", async () => {
    const [, url] = await landing();
    await open(url, { width: 1280, height: 900, forced: true });
    assert.deepEqual(await contrastProblems(), []);
    const noBorders = await plantedBuild("@media (forced-colors:active){.landing .zoom{border-width:0}.landing .bd{border-top-width:0}}");
    await open(`${noBorders.origin}/`, { width: 1280, height: 900, forced: true });
    assert.ok((await contrastProblems()).length >= 2, "missing borders were not caught");
  });

  // ---- Task 13x: the video, in a cold profile per case ----

  const KEY = { tab: "", enter: "", space: "" };
  const pollFor = (b, expression, ms) =>
    b.runAsync(
      `const done = arguments[arguments.length - 1]; const started = Date.now();
       const wait = () => { let value; try { value = (function () { ${expression} })(); } catch (e) { value = null; }
         if (value) return done(value); if (Date.now() - started > arguments[0]) return done(false); setTimeout(wait, 100); };
       wait();`,
      ms,
    );

  /** What is wrong with the landing page `url` before anyone has pressed or pressed a key: the cover, the paused player, the requests, the layout. */
  const filmBeforePressProblems = async (b, url, server) => {
    const out = [];
    const origin = new URL(url).origin;
    const first = server.seen.length;
    await b.goto(url);
    const [scrollWidth, clientWidth] = await b.run("return [document.documentElement.scrollWidth, document.documentElement.clientWidth]");
    if (scrollWidth > clientWidth) out.push(`the page scrolls sideways (${String(scrollWidth)} in ${String(clientWidth)})`);
    const { requests, failed } = await b.requests();
    for (const r of strangers(requests, origin, { player: true })) out.push(`a request to ${r.url.slice(0, 100)}`);
    if (requests.some((r) => r.redirect)) out.push(`a redirect: ${JSON.stringify(requests.filter((r) => r.redirect).map((r) => r.url))}`);
    const covers = requests.filter((r) => r.url === `${origin}${coverAddress()}`);
    if (covers.length !== 1) out.push(`the cover was requested ${String(covers.length)} times at ${coverAddress()} (the requests: ${JSON.stringify(requests.map((r) => r.url.replace(origin, "")))})`);
    if (requests.some((r) => /\.mp4/.test(r.url))) out.push("the video was requested before anyone pressed play");
    if (failed.some((f) => f.blocked !== null)) out.push(`a request was blocked: ${JSON.stringify(failed)}`);
    const answered = server.seen.slice(first);
    const coverAnswers = answered.filter((r) => r.target === coverAddress());
    if (coverAnswers.length !== 1 || coverAnswers[0].status !== 200) out.push(`the cover's answers: ${JSON.stringify(coverAnswers)}`);
    if (answered.some((r) => /\.mp4/.test(r.target))) out.push("the server saw a request for the video before any press");
    const state = await b.runAsync(
      `const done = arguments[arguments.length - 1]; const v = document.querySelector('video.film'); const img = new Image(); img.src = v.poster;
       img.decode().then(() => { const r = v.getBoundingClientRect(); done({ cover: [img.naturalWidth, img.naturalHeight], paused: v.paused, time: v.currentTime, ended: v.ended, autoplay: v.autoplay, loop: v.loop, muted: v.muted, controls: v.controls, preload: v.preload, poster: v.getAttribute('poster'), width: r.width, height: r.height, left: r.left, right: r.right }); }, (e) => done({ error: String(e) }));`,
    );
    if (state.error) out.push(`the cover did not decode: ${state.error}`);
    else {
      if (state.cover[0] !== 1920 || state.cover[1] !== 1080) out.push(`the cover decoded at ${state.cover.join("x")}`);
      if (!state.paused || state.time !== 0 || state.ended) out.push(`the player is not at rest: ${JSON.stringify(state)}`);
      if (state.autoplay || state.loop || state.muted || !state.controls || state.preload !== "none") out.push(`the player's state is ${JSON.stringify(state)}`);
      if (Math.abs(state.width / state.height - 16 / 9) > 0.02) out.push(`the player is ${String(state.width)} by ${String(state.height)}, not 16:9`);
      if (state.left < 0 || state.right > clientWidth) out.push("the player leaves the window");
    }
    return out;
  };

  /** What is wrong with pressing the native control's play on the landing page `url` loaded just now: the exact request, the source, the clock moving. */
  const filmPressProblems = async (b, url, server) => {
    const out = [];
    const origin = new URL(url).origin;
    const first = server.seen.length;
    // the native control's play button: the left end of the bar's upper row, 25 px in and 47 px up from the player's bottom-left corner
    // (read from Edge 158's screenshot at both sizes; a press in the middle of the picture does not start it, and one lower down hits the timeline)
    await b.run("document.querySelector('video.film').scrollIntoView({ block: 'center' });");
    const box = await b.run("const r = document.querySelector('video.film').getBoundingClientRect(); return [r.left, r.top, r.width, r.height];");
    await b.clickAt(box[0] + 25, box[1] + box[3] - 47);
    const moving = await pollFor(b, "const v = document.querySelector('video.film'); return !v.paused && v.currentTime > 1;", 10_000);
    if (!moving) out.push("the video's clock did not pass 1 s within 10 s of pressing play");
    const { requests, failed } = await b.requests();
    for (const r of strangers(requests, origin, { player: true })) out.push(`a request to ${r.url.slice(0, 100)}`);
    if (!requests.some((r) => r.url === `${origin}${filmAddress()}`)) out.push(`the video was not requested at ${filmAddress()}: ${JSON.stringify(requests.map((r) => r.url.replace(origin, "")))}`);
    if (requests.some((r) => /\.mp4/.test(r.url) && r.url !== `${origin}${filmAddress()}`)) out.push("the video was requested at another address");
    if (failed.some((f) => f.blocked !== null)) out.push(`a request was blocked: ${JSON.stringify(failed)}`);
    const reached = server.seen.slice(first).filter((r) => /\.mp4/.test(r.target));
    if (reached.length === 0 || reached.some((r) => r.target !== filmAddress() || ![200, 206].includes(r.status))) out.push(`the server's answers for the video: ${JSON.stringify(reached)}`);
    const src = await b.run("const v = document.querySelector('video.film'); return [v.currentSrc, v.error ? v.error.code : null, v.currentTime];");
    if (src[0] !== `${origin}${filmAddress()}`) out.push(`currentSrc is ${src[0]}`);
    if (src[1] !== null) out.push(`the player reports error ${String(src[1])}`);
    return out;
  };

  /** The keyboard on the landing page `url` loaded just now: Tab reaches the player and then the summary, each with a ring inside every clipping parent; play, pause, open and read. */
  const filmKeyboardProblems = async (b) => {
    const out = [];
    await b.run("window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur();");
    const probe = `const a = document.activeElement; if (!a || a === document.body) return null; const css = getComputedStyle(a); const r = a.getBoundingClientRect();
      const grow = Math.max(0, parseFloat(css.outlineOffset) + parseFloat(css.outlineWidth)); const ring = { left: r.left - grow, top: r.top - grow, right: r.right + grow, bottom: r.bottom + grow };
      const clippedBy = []; for (let p = a.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p); if (c.overflowX !== 'visible' || c.overflowY !== 'visible') { const q = p.getBoundingClientRect(); if (ring.left < q.left - 0.5 || ring.top < q.top - 0.5 || ring.right > q.right + 0.5 || ring.bottom > q.bottom + 0.5) clippedBy.push(p.className || p.tagName); } }
      const corner = (el) => ['borderTopLeftRadius', 'borderTopRightRadius'].map((side) => parseFloat(getComputedStyle(el)[side]));
      return { tag: a.tagName, visible: a.matches(':focus-visible'), style: css.outlineStyle, width: css.outlineWidth, offset: css.outlineOffset, colour: css.outlineColor, clippedBy, corners: corner(a), parentCorners: a.parentElement ? corner(a.parentElement) : [0, 0] };`;
    const stops = [];
    let pressed = false;
    for (let i = 0; i < 40 && !stops.some((s) => s.tag === "SUMMARY"); i += 1) {
      await b.press(KEY.tab);
      const stop = await b.run(probe);
      if (stop === null) continue;
      if (stops.at(-1)?.tag !== stop.tag || stop.tag === "SUMMARY") stops.push(stop);
      // (the player's own controls take Tab stops too while the video stays the active element: Space is pressed once, on the first)
      if (stop.tag === "VIDEO" && !pressed) {
        pressed = true;
        // the player has the keyboard: Space plays, Space pauses
        await b.press(KEY.space);
        if (!(await pollFor(b, "const v = document.querySelector('video.film'); return !v.paused && v.currentTime > 0.3;", 10_000))) out.push("Space did not play the focused video");
        await b.press(KEY.space);
        if (!(await pollFor(b, "return document.querySelector('video.film').paused;", 5_000))) out.push("Space did not pause the playing video");
      }
    }
    // the ring sits on the cover's own edge (it is drawn inside the window): its colour against the pixels of the cover's outer band, as
    // wide as the ring is drawn at a phone's width (16 px of the 1,920) and at the wide layout's (6 px), must be at least 3:1 for nearly all of them
    const edge = await b.runAsync(
      `const done = arguments[arguments.length - 1]; const v = document.querySelector('video.film');
       const ring = String(arguments[0]).match(/\\d+/g).slice(0, 3).map(Number);
       const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
       const ratio = (a, c) => { const hi = Math.max(lum(a), lum(c)); const lo = Math.min(lum(a), lum(c)); return (hi + 0.05) / (lo + 0.05); };
       const img = new Image(); img.src = v.poster;
       img.decode().then(() => {
         const w = img.naturalWidth; const h = img.naturalHeight; const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
         const g = canvas.getContext('2d'); g.drawImage(img, 0, 0); const data = g.getImageData(0, 0, w, h).data;
         const share = (band) => { let n = 0; let ok = 0; for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { if (x >= band && x < w - band && y >= band && y < h - band) { x = w - band - 1; continue; } const i = (y * w + x) * 4; n += 1; if (ratio(ring, [data[i], data[i + 1], data[i + 2]]) >= 3) ok += 1; } return ok / n; };
         done({ ring, wide: share(6), phone: share(16) });
       }, (e) => done({ error: String(e) }));`,
      stops.find((s) => s.tag === "VIDEO")?.colour ?? "rgb(0, 0, 0)",
    );
    if (edge.error) out.push(`the cover could not be read for the ring's contrast: ${edge.error}`);
    else {
      console.log(`# the video's focus ring ${JSON.stringify(edge.ring)} against the cover's edge: at least 3:1 for ${(edge.wide * 100).toFixed(1)}% of the outer 6 px and ${(edge.phone * 100).toFixed(1)}% of the outer 16 px`);
      if (edge.wide < 0.95 || edge.phone < 0.95) out.push(`the focus ring is under 3:1 against much of the cover's edge (${edge.wide.toFixed(3)} of 6 px, ${edge.phone.toFixed(3)} of 16 px)`);
    }
    for (const tag of ["VIDEO", "SUMMARY"]) {
      const stop = stops.find((s) => s.tag === tag);
      if (!stop) {
        out.push(`Tab never reached the ${tag.toLowerCase()}`);
        continue;
      }
      if (!stop.visible || stop.style !== "solid" || parseFloat(stop.width) < 2) out.push(`the ${tag.toLowerCase()} has no visible focus ring (${stop.style} ${stop.width})`);
      // a rectangle check cannot see a rounded clip: the element's own top corners must be at least as round as its clipping parent's,
      // or the ring (which follows the element's corners) is cut off where the parent curves in
      if (stop.corners.some((radius, i) => radius < stop.parentCorners[i])) out.push(`the ${tag.toLowerCase()}'s top corners (${stop.corners.join(", ")} px) are squarer than its window's (${stop.parentCorners.join(", ")} px): the ring is cut off at the corners`);
      if (stop.clippedBy.length > 0) out.push(`the ${tag.toLowerCase()}'s focus ring is clipped by ${stop.clippedBy.join(", ")} (offset ${stop.offset}, width ${stop.width})`);
    }
    if (!stops.some((s) => s.tag === "SUMMARY")) return out;
    const closed = await b.run("const d = document.querySelector('details.film-text'); return [d.open, [...d.querySelectorAll('ol > li')].some((li) => li.checkVisibility())];");
    if (closed[0] || closed[1]) out.push(`the details start open or show their items closed: ${JSON.stringify(closed)}`);
    await b.press(KEY.enter);
    const opened = await pollFor(b, "return document.querySelector('details.film-text').open;", 3_000);
    if (!opened) {
      out.push("Enter on the summary did not open the details");
      return out;
    }
    const read = await b.run(
      `const items = [...document.querySelectorAll('details.film-text > ol > li')];
       return items.map((li) => { const r = li.getBoundingClientRect(); return { text: li.textContent.replace(/\\s+/g, ' ').trim(), shown: li.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), box: r.width > 20 && r.height > 8, top: r.top + scrollY, left: r.left, right: r.right }; });`,
    );
    if (read.length !== 5) out.push(`${String(read.length)} items read, not five`);
    const want = FILM_LIST.map(norm);
    read.forEach((item, i) => {
      if (norm(item.text) !== want[i]) out.push(`item ${String(i + 1)} reads ${JSON.stringify(item.text.slice(0, 80))}`);
      if (!item.shown || !item.box) out.push(`item ${String(i + 1)} is not shown`);
      if (i > 0 && !(item.top > read[i - 1].top)) out.push(`item ${String(i + 1)} is not below item ${String(i)}`);
    });
    return out;
  };

  test("landing video: a cold profile per case at 1280x800 and 390x844, light and dark: the cover, no video before a press, then the native control plays it, and the keyboard reaches, plays and reads", async () => {
    const [, url, server] = await landing();
    const axeSource = axePath ? readFileSync(axePath, "utf8") : null;
    let cases = 0;
    for (const view of VIEWS) {
      for (const scheme of SCHEMES) {
        const cold = await openBrowser({ driver, downloadDir: downloads });
        try {
          await cold.viewport(view.width, view.height);
          await cold.media({ scheme });
          await cold.requests();
          await cold.console();
          assert.deepEqual(await filmBeforePressProblems(cold, url, server), [], `${view.name} ${scheme}: before any gesture`);
          assert.equal(await cold.run("return matchMedia('(prefers-color-scheme: dark)').matches"), scheme === "dark", "the colour scheme was not applied");
          assert.deepEqual(await filmPressProblems(cold, url, server), [], `${view.name} ${scheme}: after pressing play`);
          const severe = (await cold.console()).filter((m) => m.level === "SEVERE" && !/favicon/.test(m.message));
          assert.deepEqual(severe, [], `${view.name} ${scheme}: the console holds errors`);
          // a fresh load of the page for the keyboard (the same profile: the video may now come from its cache, which is fine here)
          await cold.goto(url);
          await cold.requests();
          assert.deepEqual(await filmKeyboardProblems(cold), [], `${view.name} ${scheme}: by keyboard`);
          if (axeSource !== null) {
            const result = await runAxe(cold, axeSource);
            assert.deepEqual(result.violations, [], `${view.name} ${scheme}: axe with the details open`);
            console.log(`# axe, landing page with the details open, ${view.name} ${scheme}: ${String(result.passes)} passed, ${String(result.inapplicable)} not applicable, ${String(result.incomplete.length)} could not be decided${result.incomplete.length ? `: ${result.incomplete.map((i) => i.id).join(", ")}` : ""}`);
          }
        } finally {
          await cold.quit();
        }
        cases += 1;
      }
    }
    assert.equal(cases, 4, "two sizes, two themes, a cold profile each");
  });

  test("landing video: the checks fire on a video that preloads, a stale cover address, a focus ring clipped by the window, and a player that is not there", async () => {
    // each plant is alone in an otherwise valid build, served on its own origin (so the browser's cache is cold for it); the same build unchanged is clean
    const fresh = async () => {
      await browser.viewport(1280, 800);
      await browser.media({ scheme: "light" });
      await browser.requests();
      await browser.console();
    };
    const clean = await plantedBuild("");
    await fresh();
    assert.deepEqual(await filmBeforePressProblems(browser, `${clean.origin}/`, clean), [], "the unchanged build is clean before a press");
    const preloading = await plantedBuild("", (dir) => writeFileSync(join(dir, LANDING), read(dir, LANDING).replace('preload="none"', 'preload="auto"')));
    await fresh();
    const eager = await filmBeforePressProblems(browser, `${preloading.origin}/`, preloading);
    assert.ok(eager.some((p) => /requested before anyone pressed play|server saw a request for the video/.test(p)), `a video that preloads was not caught: ${JSON.stringify(eager)}`);
    const staleCover = await plantedBuild("", (dir) => writeFileSync(join(dir, LANDING), read(dir, LANDING).replace(coverAddress(), coverAddress("000000000000"))));
    await fresh();
    assert.ok((await filmBeforePressProblems(browser, `${staleCover.origin}/`, staleCover)).some((p) => /the cover was requested 0 times/.test(p)), "a stale cover address was not caught");
    const noPlayer = await plantedBuild("", (dir) => writeFileSync(join(dir, LANDING), read(dir, LANDING).replace(/<video [^>]*>[\s\S]*?<\/video>/, '<img class="shot" src="/img/item.png" width="1920" height="1080" alt="x">')));
    await fresh();
    await assert.rejects(() => filmBeforePressProblems(browser, `${noPlayer.origin}/`, noPlayer), "a page with no player cannot pass the check by saying nothing");
    const clipped = await plantedBuild(".landing .film:focus-visible{outline-offset:6px !important}");
    await open(`${clipped.origin}/`);
    assert.ok((await filmKeyboardProblems(browser)).some((p) => /focus ring is clipped by win/.test(p)), "a focus ring clipped by the window was not caught");
    const square = await plantedBuild(".landing .film{border-radius:0 !important}");
    await open(`${square.origin}/`);
    assert.ok((await filmKeyboardProblems(browser)).some((p) => /squarer than its window's/.test(p)), "a ring cut off at the window's rounded corners was not caught");
    const pale = await plantedBuild(".landing .film:focus-visible{outline-color:#f4ecd8 !important}");
    await open(`${pale.origin}/`);
    assert.ok((await filmKeyboardProblems(browser)).some((p) => /under 3:1 against much of the cover's edge/.test(p)), "a cream focus ring on the cover's light frame was not caught");
    await open(`${clean.origin}/`);
    assert.deepEqual(await filmKeyboardProblems(browser), [], "the unchanged build is clean by keyboard");
  });

  test("the download page does not change when the landing page's rules arrive (.g4 keeps its look)", async () => {
    const pages = await allPageUrls();
    const dl = pages.find(([name]) => name === "download")[1];
    await open(dl);
    const look = await browser.run("const c = getComputedStyle(document.querySelector('.g4 > div')); return [c.borderTopWidth, c.backgroundColor, c.borderRadius, c.paddingTop, c.paddingLeft]");
    assert.deepEqual(look, ["2px", "rgba(0, 0, 0, 0)", "0px", "16px", "0px"], "the download page's four columns keep their own rules");
    const four = await columns(".g4");
    assert.equal(four, 4);
  });

  // ---- the start page ----

  /** A tiny server for the installer, as GitHub answers it: the installer's address gives a 302 to a second origin, which serves a small file as an attachment under the installer's name. */
  async function serveInstaller() {
    const payload = Buffer.from("MZ MU-made-up installer: a few bytes, never run");
    const counts = { redirects: 0, files: 0 };
    const storage = createServer((req, res) => {
      if (req.url === `/storage/${INSTALLER}`) {
        counts.files += 1;
        res.statusCode = 200;
        res.setHeader("content-type", "application/octet-stream");
        res.setHeader("content-disposition", `attachment; filename="${INSTALLER}"`);
        res.setHeader("content-length", String(payload.length));
        res.end(payload);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise((resolve) => storage.listen(0, "127.0.0.1", resolve));
    const storageOrigin = `http://127.0.0.1:${String(storage.address().port)}`;
    const github = createServer((req, res) => {
      if (req.url === `/${REPO}/releases/download/${TAG}/${INSTALLER}`) {
        counts.redirects += 1;
        res.statusCode = 302;
        res.setHeader("location", `${storageOrigin}/storage/${INSTALLER}`);
      } else {
        res.statusCode = 404;
      }
      res.end();
    });
    await new Promise((resolve) => github.listen(0, "127.0.0.1", resolve));
    const githubOrigin = `http://127.0.0.1:${String(github.address().port)}`;
    return {
      counts,
      installerUrl: `${githubOrigin}/${REPO}/releases/download/${TAG}/${INSTALLER}`,
      storageUrl: `${storageOrigin}/storage/${INSTALLER}`,
      close: () => Promise.all([storage, github].map((s) => new Promise((resolve) => { s.close(resolve); s.closeAllConnections(); }))),
    };
  }

  /** The release build with the installer's address (the start page's refresh and its fallback link) pointed at `local`, so the test can answer it; `hold` also removes the refresh. */
  const startBuildFor = async (local, { hold, css = "" }) => {
    const { release } = await built();
    const copy = tempDir();
    cpSync(release.outDir, copy, { recursive: true });
    if (css !== "") appendCss(copy, css);
    const page = read(copy, START);
    assert.equal(page.split(INSTALLER_URL).length - 1, 2, "the refresh and the fallback link carry the address");
    let local_page = page.replaceAll(INSTALLER_URL, local);
    if (hold) local_page = local_page.replace(`<meta http-equiv="refresh" content="0;url=${local}">`, "");
    assert.equal(local_page.includes("http-equiv"), !hold, "the refresh is there or held back as asked");
    writeFileSync(join(copy, START), local_page);
    const server = await serve(copy, { headers });
    servers.push(server);
    return server;
  };

  /** The downloads folder's entries once the browser has had `ms` to start one; the folder is emptied first by the caller. */
  const settle = async (ms) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return readdirSync(downloads).sort();
  };
  /**
   * What the browser reported over the next `ms`, looked at every 150 ms (the driver stamps a log entry when it is read, so a long
   * silent wait would give every event the time of its end): `{ requests, downloads, failed }`, each in the order seen.
   */
  const watch = async (ms) => {
    const all = { requests: [], downloads: [], failed: [] };
    const until = Date.now() + ms;
    do {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const got = await browser.requests();
      all.requests.push(...got.requests);
      all.downloads.push(...got.downloads);
      all.failed.push(...got.failed);
    } while (Date.now() < until);
    return all;
  };
  const emptyDownloads = () =>readdirSync(downloads).forEach((name) => rmSync(join(downloads, name), { recursive: true, force: true }));

  test("start page: the landing page's button starts one download by itself, the page stays, every request is recorded (release state)", async () => {
    const installer = await serveInstaller();
    try {
      emptyDownloads();
      const site = await startBuildFor(installer.installerUrl, { hold: false });
      await open(`${site.origin}/`);
      await browser.requests();
      // the landing page's button, pressed once by WebDriver (scrolled into view, a real click at its centre: it fails if something
      // covers it), with no second click anywhere
      assert.equal(await browser.run("return document.querySelector('a.btn').getAttribute('href')"), "/download/start/", "the landing page's download button goes to the start page");
      // (the helper finds the element first, starts observing, and times the press and the download start on one clock)
      const seen = await browser.pressAndWatch("a.btn", 4000);
      const entries = readdirSync(downloads).sort();
      // the browser followed the refresh: the installer's address was asked once and answered with the redirect, the second origin once
      assert.equal(installer.counts.redirects, 1, "the installer's address was asked once");
      assert.equal(installer.counts.files, 1, "the file was served once");
      // review finding 5: the browser's own "a download begins" event, exactly once, with the exact file name it suggests, within 3 s
      // of the press (and none more in the second after, which is part of the wait above)
      assert.equal(seen.downloads.length, 1, `one download-start event: ${JSON.stringify(seen.downloads)}`);
      assert.equal(seen.downloads[0].filename, INSTALLER, "the suggested file name is the installer's");
      assert.equal(seen.downloads[0].url, installer.storageUrl, "the download is the redirect's target");
      assert.deepEqual(downloadTimingProblems(seen), [], "the download began within 3 s of the press");
      // and one entry in the downloads folder (the browser's partial of it or the finished file), nothing else
      assert.equal(entries.length, 1, `exactly one file in the downloads folder: ${JSON.stringify(entries)}`);
      // the address bar still shows the start page, with its heading shown
      const where = await browser.run("const h = document.querySelector('main h1'); return [location.pathname, h.textContent.trim(), h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), h.getBoundingClientRect().height > 10]");
      assert.deepEqual(where, ["/download/start/", "Your download is starting", true, true]);
      // every request: page resources only from the site; off the site only the installer's address and its redirect, in that order
      const { requests } = seen;
      const foreign = requests.filter((r) => !r.url.startsWith(`${site.origin}/`)).map((r) => r.url);
      assert.deepEqual(foreign, [installer.installerUrl, installer.storageUrl], "off the site: the installer's address, then its redirect");
      assert.ok(requests.some((r) => r.url === `${site.origin}/download/start/`), "the start page itself was asked for");
      assert.ok(requests.filter((r) => r.url.startsWith(`${site.origin}/`) && !/\.(?:css|woff2)$|\/$/.test(new URL(r.url).pathname)).length === 0, `an unexpected resource of the site: ${JSON.stringify(requests.map((r) => r.url))}`);
      // axe on this release-state page, its refresh at delay 0 included (it must pass)
      if (axePath) {
        const result = await runAxe(browser, readFileSync(axePath, "utf8"));
        assert.deepEqual(result.violations, [], "axe on the start page that has started a download");
      }
      // the console holds no error
      assert.deepEqual((await browser.console()).filter((m) => m.level === "SEVERE" && !/favicon/.test(m.message)), []);
      // a second visit downloads again (reloading is accepted, as the design says), so nothing was remembered: the check is the count
      const before = installer.counts.files;
      await browser.goto(`${site.origin}/download/start/`);
      await settle(1500);
      assert.equal(installer.counts.files, before + 1, "a visit downloads once");
    } finally {
      await installer.close();
    }
  });

  test("start page: with the refresh held back the page stays quiet, and its fallback link starts the same download when pressed", async () => {
    const installer = await serveInstaller();
    try {
      emptyDownloads();
      const site = await startBuildFor(installer.installerUrl, { hold: true });
      await open(`${site.origin}/download/start/`);
      assert.deepEqual(await settle(1500), [], "nothing downloads by itself without the refresh");
      assert.deepEqual((await browser.requests()).downloads, [], "no download-start event without the refresh");
      assert.equal(installer.counts.redirects + installer.counts.files, 0);
      const fallback = await browser.run("const a = [...document.querySelectorAll('main a')].find((x) => x.textContent.trim() === 'Download it here'); return a ? a.getAttribute('href') : null");
      assert.equal(fallback, installer.installerUrl, "the fallback link is the installer's address");
      // pressed by WebDriver with a real click at its centre (review finding 5), once
      const seen = await browser.pressAndWatch("main p a", 4000);
      const entries = readdirSync(downloads).sort();
      assert.equal(installer.counts.redirects, 1);
      assert.equal(installer.counts.files, 1, "the fallback link started the download");
      assert.equal(seen.downloads.length, 1, `one download-start event: ${JSON.stringify(seen.downloads)}`);
      assert.equal(seen.downloads[0].filename, INSTALLER, "the suggested file name is the installer's");
      assert.deepEqual(downloadTimingProblems(seen), [], "within 3 s of the press");
      assert.equal(entries.length, 1, `exactly one file in the downloads folder: ${JSON.stringify(entries)}`);
      assert.equal(await browser.run("return location.pathname"), "/download/start/", "the page stays");
      // the check fires: with the page left as built (the refresh kept), a download starts with no click, so the 'quiet' assertion would fail
      emptyDownloads();
      const live = await startBuildFor(installer.installerUrl, { hold: false });
      const filesBefore = installer.counts.files;
      await open(`${live.origin}/download/start/`);
      await settle(2500);
      assert.equal(installer.counts.files, filesBefore + 1, "the refresh that is not held back starts a download by itself");
      assert.equal((await browser.requests()).downloads.length, 1, "and the browser reports one download start");
      // the fallback link covered by another element (the planted fault for 'an inaccessible button'): WebDriver's click is refused,
      // where a script's .click() would have gone through
      const covered = await startBuildFor(installer.installerUrl, { hold: true, css: ".shero::after{content:'';position:absolute;inset:0;z-index:9}" });
      await open(`${covered.origin}/download/start/`);
      await assert.rejects(() => browser.click("main p a"), /intercepted|not clickable|obscured/i, "a covered button is refused by a real click");
      assert.equal(await browser.run("document.querySelector('main p a').click(); return true"), true, "a script click would not have noticed");
    } finally {
      await installer.close();
    }
  });

  // review finding 6: the warnings on the release-state start page are on screen, readable and in order, as on the download page
  const START_SAFETY = ["Stop and delete the file if your browser", "Your browser may say the file isn't commonly downloaded", "Windows may show", "If Smart App Control is on"];
  const START_CLAUSES = ["If any check you ran on this file failed, don't run it: delete it.", "Otherwise, if the file came from this site or Petalock's GitHub releases, or it printed True in step 2 on the download page, choose More info, then Run anyway, for that screen only."];
  const START_STOPS = [["Stop and delete the file if your browser", ".start"]];
  /** Everything the three existing checks say about the warnings, on the page now loaded: `[]` when all are shown, readable and in order. */
  const startWarningProblems = async () => {
    const { problems, tops } = await safetyProblems(START_SAFETY);
    return [...problems, ...(orderProblem(tops) === "" ? [] : [orderProblem(tops)]), ...(await clauseProblems(START_CLAUSES)), ...(await stopProblems(START_STOPS))];
  };

  test("start page: the stop rule, the browser notice and the SmartScreen conditions are on screen, readable and in order (and a start-page-only hiding is caught)", async () => {
    const [, url] = (await allPageUrls()).find(([name]) => name === "start");
    for (const view of VIEWS) {
      for (const scheme of SCHEMES) {
        await open(url, { width: view.width, height: view.height, scheme });
        assert.deepEqual(await startWarningProblems(), [], `start ${view.name} ${scheme}`);
      }
    }
    // start-page-only faults: each is a rule or an edit that touches the start page and not the download page
    const faults = [
      ["the stop rule hidden by display:none", ".start .stop{display:none}", () => {}],
      ["the bold stop text made invisible", ".start .stop strong{visibility:hidden}", () => {}],
      ["the Windows paragraph (with Run anyway) hidden", ".start p:nth-of-type(5){visibility:hidden}", () => {}],
      ["the SmartScreen condition's own sentence hidden", ".start .gone{display:none}", (dir) => writeFileSync(join(dir, START), read(dir, START).replace("Otherwise, if the file came from", '<span class="gone">Otherwise, if the file came from').replace("for that screen only.", "for that screen only.</span>"))],
      ["the stop rule moved after Run anyway", "", (dir) => {
        const html = read(dir, START);
        const stop = /<p class="stop"><strong>[\s\S]*?<\/strong><\/p>\n?/.exec(html)[0];
        writeFileSync(join(dir, START), html.replace(stop, "").replace("<h2>Check the file first (optional)</h2>", `${stop}<h2>Check the file first (optional)</h2>`));
      }],
    ];
    // (the planted copies hold the refresh back, as the served page does for every test that must stay on it)
    const holdBack = (dir) => writeFileSync(join(dir, START), read(dir, START).replace(REFRESH_TAG, ""));
    for (const [what, css, edit] of faults) {
      const copy = await plantedBuild(css, (dir) => {
        holdBack(dir);
        edit(dir);
      });
      await open(`${copy.origin}/download/start/`);
      assert.notDeepEqual(await startWarningProblems(), [], `${what}: not caught`);
      // and it is the start page only: the download page of the same build is still clean
      await open(`${copy.origin}/download/`);
      assert.deepEqual((await safetyProblems(["If it prints False, stop.", "Stop and delete the file if your browser", "Windows may show"])).problems, [], `${what}: the download page is unaffected`);
    }
    // no change at all is quiet
    const quiet = await plantedBuild("", holdBack);
    await open(`${quiet.origin}/download/start/`);
    assert.deepEqual(await startWarningProblems(), []);
  });

  // review finding 4: the guide's (and the start page's) blue header is as tall as its words at phone widths
  // (Task 13l R4: the header, its heading and its introduction must each be there, shown and have a text rectangle before their
  // bounds are measured: a check that finds nothing to measure passes nothing)
  const headerProblems = (selector) =>
    browser.run(
      `const out = []; const selector = arguments[0];
       const boxes = document.querySelectorAll(selector);
       if (boxes.length !== 1) return ['expected one ' + selector + ', found ' + boxes.length];
       const box = boxes[0];
       if (!box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return [selector + ' is not shown'];
       const b = box.getBoundingClientRect();
       for (const [what, found] of [['heading', box.querySelectorAll('h1')], ['introduction', box.querySelectorAll('p')]]) {
         if (found.length !== 1) { out.push(selector + ': expected one ' + what + ', found ' + found.length); continue; }
         const e = found[0];
         if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) { out.push(selector + ': the ' + what + ' is not shown'); continue; }
         // Task 13l fix round: each piece of text is measured through the element that owns it (a hidden span inside a shown
         // paragraph keeps its rectangles), and every piece must be shown and have a rectangle
         const rects = [];
         const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
         for (let n = walker.nextNode(); n; n = walker.nextNode()) {
           if (n.data.trim() === '') continue;
           if (!n.parentElement.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) { out.push(selector + ': part of the ' + what + ' is not shown: "' + n.data.trim().slice(0, 30) + '"'); continue; }
           const range = document.createRange(); range.selectNodeContents(n);
           const own = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
           if (own.length === 0) out.push(selector + ': part of the ' + what + ' has no visible text rectangle: "' + n.data.trim().slice(0, 30) + '"');
           rects.push(...own);
         }
         if (rects.length === 0) { out.push(selector + ': the ' + what + ' has no visible text rectangle'); continue; }
         // the bounds are checked on those rectangles and on the boxes of the element and its spans, as they always were
         for (const part of [e, ...e.querySelectorAll('span')]) { const range = document.createRange(); range.selectNodeContents(part); rects.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)); }
         for (const r of rects) if (r.bottom > b.bottom + 0.5) out.push(selector + ': "' + e.textContent.trim().slice(-30) + '" ends at ' + Math.round(r.bottom) + ', below the header (' + Math.round(b.bottom) + ')');
       }
       return out;`,
      selector,
    );
  test("the guide's and the start page's blue header holds its whole introduction at phone widths", async () => {
    const pages = await allPageUrls();
    let looked = 0;
    for (const [name, selector] of [["guide", ".ghero"], ["start", ".shero"], ["start-soon", ".shero"]]) {
      const [, url] = pages.find(([n]) => n === name);
      for (const width of [320, 360, 390, 480, 640, 641, 800]) {
        for (const scheme of SCHEMES) {
          await open(url, { width, height: width === 390 ? 844 : 800, scheme });
          assert.deepEqual(await headerProblems(selector), [], `${name} at ${String(width)} ${scheme}`);
          looked += 1;
        }
      }
    }
    assert.equal(looked, 42);
    // the check fires: the header fixed at 220 px with its overflow hidden (as it was), at 320 and 390
    const fixed = await plantedBuild("@media (max-width:640px){.ghero{height:220px !important;min-height:0 !important}}");
    for (const width of [320, 390]) {
      await open(`${fixed.origin}/guide/`, { width, height: 844 });
      assert.notDeepEqual(await headerProblems(".ghero"), [], `a fixed-height header at ${String(width)} was not caught`);
    }
  });

  // ---- Task 13l (browser items): #1's agreement with the browser, #3 and R4 ----

  /** The served start page with its refresh held back, as every test that must stay on the page needs. */
  const withoutRefresh = (dir) => writeFileSync(join(dir, START), read(dir, START).replace(REFRESH_TAG, ""));

  test("13l_1_the_tag_reader_and_the_browser_agree_on_the_refreshes_of_the_planted_markup", async () => {
    // each planted head is served as a small page whose refresh waits an hour, so the browser reads it and does not leave
    const target = "https://example.invalid/x";
    const refresh = `<meta http-equiv="refresh" content="3600;url=${target}">`;
    const cases = [
      ["a second refresh behind --!>", `${refresh}<!-- x --!>${refresh}<!-- y -->`],
      ["a second refresh behind <!-->", `${refresh}<!-->${refresh}<!-- y -->`],
      ["a second refresh behind <!--->", `${refresh}<!--->${refresh}<!-- y -->`],
      ["a refresh split by a no-break space", refresh.replace('" content', '" content')],
      ["a refresh split by U+2028", refresh.replace('" content', '" content')],
      ["an unquoted refresh split by a no-break space", `<meta http-equiv=refresh content="3600;url=${target}">`],
      ["a refresh split by a tab", refresh.replace('" content', '"\tcontent')],
      ["a refresh split by a form feed", refresh.replace('" content', '"\fcontent')],
      ["one refresh, no comment", refresh],
      // Task 13l fix round: parsing context. An inert template's refresh is no refresh in a browser; an svg's title is not raw text
      // there, so a refresh in it is one
      ["an inert refresh in a template (in the head)", `<template>${refresh}</template>`],
      ["an inert refresh in a template (in the body)", "", `<template>${refresh}</template>`],
      ["an active refresh in the title of an inline svg", "", `<svg viewBox="0 0 1 1"><title>${refresh}</title></svg>`],
      ["an active refresh in a math text point", "", `<math><mtext>${refresh}</mtext></math>`],
      ["an active refresh in the body, as a control", "", refresh],
    ];
    let agreed = 0;
    let refusedCount = 0;
    const disagreed = [];
    for (const [what, head, body = ""] of cases) {
      const dir = tempDir();
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>MU</title>${head}</head><body><p>MU</p>${body}</body></html>`;
      writeFileSync(join(dir, "index.html"), html);
      const server = await serve(dir, {});
      servers.push(server);
      await open(`${server.origin}/`);
      const seen = await browser.run("return [...document.querySelectorAll('meta')].filter((m) => (m.getAttribute('http-equiv') || '').toLowerCase() === 'refresh').map((m) => m.getAttribute('content'))");
      let reader;
      try {
        reader = tags(html).filter((t) => t.name === "meta" && /^refresh$/i.test(t.attrs["http-equiv"] ?? "")).map((t) => t.attrs.content ?? null);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        reader = "refused";
      }
      if (reader === "refused") refusedCount += 1;
      else if (JSON.stringify(reader) !== JSON.stringify(seen)) disagreed.push(`${what}: the reader found ${JSON.stringify(reader)}, the browser ${JSON.stringify(seen)}`);
      agreed += 1;
    }
    assert.deepEqual(disagreed, [], "markup the reader accepted but read otherwise than the browser");
    assert.equal(agreed, cases.length);
    // the reader both accepts what it can read the way a browser does and declines the rest: neither list is empty
    assert.ok(refusedCount >= 7 && refusedCount < cases.length,`${String(refusedCount)} of ${String(cases.length)} were refused`);
  });

  test("13l_3_a_stop_paragraph_clipped_on_its_last_lines_is_caught", async () => {
    const clip = [
      ["clipped after its first line by max-height", ".stop{max-height:1.3em;overflow:hidden}"],
      ["clipped by a line clamp", ".stop{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1;overflow:hidden}"],
      ["clipped by a line clamp that keeps overflow visible", ".stop{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1}"],
      // Task 13l fix round: paint clipping that keeps every rectangle and clips no overflow: not measured, so refused
      ["painted only on its first line by a clip-path", ".stop{clip-path:inset(0 0 60% 0)}"],
      ["under an ancestor with a clip-path", "main{clip-path:inset(0)}"],
    ];
    const pages = [["start", "/download/start/"], ["download", "/download/"], ["guide", "/guide/"]];
    const problemsOf = { start: () => startWarningProblems(), download: () => stopProblems(STOPS.download), guide: () => stopProblems(STOPS.guide) };
    let planted = 0;
    const missed = [];
    for (const view of VIEWS) {
      for (const [name, path] of pages) {
        for (const [what, css] of clip) {
          const copy = await plantedBuild(css, withoutRefresh);
          await open(`${copy.origin}${path}`, { width: view.width, height: view.height });
          if ((await problemsOf[name]()).length === 0) missed.push(`${name} ${view.name}: a stop paragraph ${what}`);
          planted += 1;
        }
      }
    }
    assert.equal(planted, 2 * 3 * 5);
    // clipped by a parent, on the last line only: the start page's own box cut 6 px above the bottom of the stop's last line
    for (const view of VIEWS) {
      const [, url] = (await allPageUrls()).find(([n]) => n === "start");
      await open(url, { width: view.width, height: view.height });
      const [top, bottom] = await browser.run("const box = document.querySelector('.start').getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(document.querySelector('.start .stop strong')); const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0); return [box.top + scrollY, Math.max(...rects.map((r) => r.bottom)) + scrollY]");
      const parent = await plantedBuild(`.start{box-sizing:border-box;height:${String(Math.floor(bottom - top - 6))}px;overflow:hidden}`, withoutRefresh);
      await open(`${parent.origin}/download/start/`, { width: view.width, height: view.height });
      if ((await startWarningProblems()).length === 0) missed.push(`start ${view.name}: the last line of a stop paragraph cut by its parent`);
    }
    assert.deepEqual(missed, [], "clipped stop paragraphs that were not caught");
    // controls: the page as built, and a stop paragraph given room, are quiet at both sizes
    for (const css of ["", ".stop{max-height:none;overflow:visible}"]) {
      const quiet = await plantedBuild(css, withoutRefresh);
      for (const view of VIEWS) {
        await open(`${quiet.origin}/download/start/`, { width: view.width, height: view.height });
        assert.deepEqual(await startWarningProblems(), [], `start ${view.name}: ${css || "no change"}`);
      }
    }
    assert.ok(START_STOPS.length === 1 && STOPS.download.length === 2 && STOPS.guide.length === 2, "the stop lines looked at");
  });

  test("13l_R4_the_header_fit_check_needs_the_header_the_heading_and_the_introduction", async () => {
    // the pages' own blue header: the guide's .ghero and the start page's .shero (both states of the start page)
    const pages = [["guide", "/guide/", ".ghero"], ["start", "/download/start/", ".shero"]];
    const faults = [
      ["the introduction hidden", (name) => `${name} p{display:none}`, (h) => h],
      ["the introduction invisible (visibility:hidden, its box kept)", (name) => `${name} p{visibility:hidden}`, (h) => h],
      ["the introduction at font-size 0", (name) => `${name} p{font-size:0}`, (h) => h],
      // Task 13l fix round: the paragraph stays visible while the spans that hold the words are hidden, their rectangles kept
      ["the spans holding the introduction invisible (the paragraph visible)", (name) => `${name} p span{visibility:hidden}`, (h) => h],
      ["the heading hidden", (name) => `${name} h1{display:none}`, (h) => h],
      ["the whole header hidden", (name) => `${name}{display:none}`, (h) => h],
      ["the introduction taken out of the page", () => "", (h) => h.replace(/(<h1>[^<]*<\/h1>)\s*<p>[\s\S]*?<\/p>/, "$1")],
      ["the header left without its class", () => "", (h, name) => h.replace(`class="${name.slice(1)}"`, 'class="gone"')],
    ];
    let planted = 0;
    const missed = [];
    for (const [page, path, name] of pages) {
      for (const [what, css, edit] of faults) {
        const copy = await plantedBuild(css(name), (dir) => {
          withoutRefresh(dir);
          const file = page === "guide" ? "guide/index.html" : START;
          const html = read(dir, file);
          const changed = edit(html, name);
          if (css(name) === "") assert.notEqual(changed, html, `${page}: ${what} changed nothing`);
          writeFileSync(join(dir, file), changed);
        });
        await open(`${copy.origin}${path}`, { width: 390, height: 844 });
        if ((await headerProblems(name)).length === 0) missed.push(`${page}: ${what}`);
        planted += 1;
      }
    }
    assert.equal(planted, 16);
    assert.deepEqual(missed, [], "headers that lost their heading or introduction without the check noticing");
    // controls: the pages as built are clean, and a different page's selector is refused (the header is required, not assumed)
    for (const [, path, name] of pages) {
      const clean = await plantedBuild("", withoutRefresh);
      await open(`${clean.origin}${path}`, { width: 390, height: 844 });
      assert.deepEqual(await headerProblems(name), [], `${path} as built`);
    }
    const clean = await plantedBuild("", withoutRefresh);
    await open(`${clean.origin}/guide/`, { width: 390, height: 844 });
    assert.notDeepEqual(await headerProblems(".shero"), [], "the guide has no start page header");
  });

  test("landing: the dividers of 'How it's built' are the theme's own cream at 14% (the light theme's and the dark theme's)", async () => {
    const [, url] = await landing();
    // the computed colour as [r, g, b, alpha] whichever way the browser writes it (rgba(...) or color(srgb r g b / a))
    const channels = (text) => {
      const n = (text.match(/-?\d*\.?\d+/g) ?? []).map(Number);
      const scale = text.startsWith("color(") ? 255 : 1;
      return [n[0] * scale, n[1] * scale, n[2] * scale, n[3] ?? 1];
    };
    const colours = async () => {
      const [got, want, hink] = await browser.run(
        `const probe = document.createElement('span'); probe.style.color = 'color-mix(in srgb, var(--hink) 14%, transparent)'; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove();
         return [getComputedStyle(document.querySelector('.b4')).backgroundColor, want, getComputedStyle(document.documentElement).getPropertyValue('--hink').trim()];`,
      );
      return { got, want, hink, same: channels(got).every((v, i) => Math.abs(v - channels(want)[i]) < 0.6 / (i === 3 ? 255 : 1)) };
    };
    const seen = {};
    for (const scheme of SCHEMES) {
      await open(url, { scheme });
      const { got, want, hink, same } = await colours();
      assert.ok(same, `${scheme}: the divider is ${got}, not --hink (${hink}) at 14% (${want})`);
      seen[scheme] = got;
    }
    assert.notEqual(seen.light, seen.dark, "the two themes have their own dividers");
    // the check fires: the light theme's fixed cream left in place, seen in the dark theme
    const fixed = await plantedBuild(".landing .b4{background:rgba(244,236,216,.14) !important}");
    await open(`${fixed.origin}/`, { scheme: "dark" });
    assert.equal((await colours()).same, false, "a fixed light-theme divider in the dark theme was not caught");
  });

  test("start page: the engraving shows from 1024 px, takes the system's text colour in a contrast theme, and no text sits on it", async () => {
    const [, url] = (await allPageUrls()).find(([name]) => name === "start");
    for (const width of [390, 900, 1023, 1024, 1280, 1536]) {
      await open(url, { width, height: 900 });
      const seen = await browser.run(
        `const pic = document.querySelector('.shero .ht'); const shown = pic !== null && getComputedStyle(pic).display !== 'none';
         const lines = shown ? pic.querySelector('g').getBoundingClientRect() : null;
         const words = []; for (const e of document.querySelectorAll('.shero h1, .shero p span, nav.top a')) { const range = document.createRange(); range.selectNodeContents(e); for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) words.push([r.left, r.top, r.right, r.bottom]); }
         const meets = lines ? words.filter((r) => lines.left < r[2] && r[0] < lines.right && lines.top < r[3] && r[1] < lines.bottom).length : 0;
         return { shown, meets, words: words.length };`,
      );
      assert.equal(seen.shown, width >= 1024, `the engraving at ${String(width)}`);
      assert.ok(seen.words >= 3, `${String(seen.words)} lines of words were measured`);
      assert.equal(seen.meets, 0, `text sits on the engraving at ${String(width)}`);
    }
    await open(url, { width: 1280, height: 800, forced: true });
    const forcedLook = await browser.run(
      `const probe = document.createElement('span'); probe.style.color = 'CanvasText'; document.body.append(probe); const text = getComputedStyle(probe).color; probe.remove();
       return [getComputedStyle(document.querySelector('.shero .ht path')).fill, text];`,
    );
    assert.equal(forcedLook[0], forcedLook[1]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The deploy workflow (Plan 5, Task 7): .github/workflows/site.yml, read as text. There is no YAML library in the repository,
// so it is read by indentation, one job and one step at a time, the way release-workflow.test.mjs reads the release workflow.
// Each check is a function of the workflow's text, run on the real file (it must pass) and on copies with one thing changed
// (it must fail), so a check that has gone blind shows up here. These tests need no browser and no network, so they stay
// outside the PETALOCK_SITE_BROWSER gate and the scan job runs them too. What only GitHub can show (the environment's
// deployment rule, the variable, the token) is checked live in Plan 5 Task 13.

const SITE_WORKFLOW = ".github/workflows/site.yml";
const wfRead = (path) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const wfIndent = (line) => line.match(/^ */)[0].length;
const wfBlank = (line) => line.trim() === "" || line.trim().startsWith("#");

/** The lines under `lines[at]`: every following line indented deeper than it (blank and comment lines included). */
function wfUnder(lines, at) {
  const indent = wfIndent(lines[at]);
  const out = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (!wfBlank(lines[i]) && wfIndent(lines[i]) <= indent) break;
    out.push(lines[i]);
  }
  while (out.length > 0 && wfBlank(out.at(-1))) out.pop();
  return out;
}

/** The jobs: name -> { lines, text }. Fails when none are found. */
function wfJobs(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l === "jobs:");
  assert.ok(at >= 0, "no jobs: section");
  const block = wfUnder(lines, at);
  const jobs = new Map();
  block.forEach((line, i) => {
    const m = line.match(/^ {2}([a-z][a-z0-9-]*):\s*$/);
    if (m) {
      const own = wfUnder(block, i);
      jobs.set(m[1], { lines: own, text: own.join("\n") });
    }
  });
  assert.ok(jobs.size >= 1, "no jobs found");
  return jobs;
}

/** A job's own key at four spaces: its inline value, or null when absent. */
const wfField = (job, key) => job.lines.find((l) => l.startsWith(`    ${key}:`))?.slice(`    ${key}:`.length).trim() ?? null;

/** A job's permissions as an object, or undefined when it declares none. */
function wfPermissions(job) {
  const at = job.lines.findIndex((l) => /^ {4}permissions:/.test(l));
  if (at < 0) return undefined;
  const inline = job.lines[at].replace(/^ {4}permissions:/, "").trim();
  if (inline === "{}") return {};
  assert.equal(inline, "", `permissions written inline: ${inline}`);
  const out = {};
  for (const l of wfUnder(job.lines, at)) {
    const m = l.match(/^ {6}([a-z-]+): (read|write|none)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** A job's steps: { lines, text }. */
function wfSteps(job) {
  const at = job.lines.findIndex((l) => /^ {4}steps:\s*$/.test(l));
  if (at < 0) return [];
  const steps = [];
  for (const line of wfUnder(job.lines, at)) {
    if (/^ {6}- /.test(line)) steps.push([line]);
    else if (steps.length > 0) steps.at(-1).push(line);
  }
  return steps.map((lines) => ({ lines, text: lines.join("\n") }));
}

const wfUses = (step) => step.text.match(/^\s*(?:- )?uses: (\S+)/m)?.[1] ?? null;
const wfStepKey = (step, key) => step.lines.find((l) => new RegExp(`^(?: {6}- | {8})${key}:`).test(l))?.replace(new RegExp(`^(?: {6}- | {8})${key}:`), "").trim() ?? null;
function wfRun(step) {
  const at = step.lines.findIndex((l) => /^(?: {6}- | {8})run:/.test(l));
  if (at < 0) return null;
  const inline = step.lines[at].replace(/^(?: {6}- | {8})run:/, "").trim();
  return inline === "|" ? wfUnder(step.lines, at).map((l) => l.trim()).join("\n") : inline;
}
/** A key inside a step's `with:` block. */
const wfWith = (step, key) => step.text.match(new RegExp(`^ {10}${key}: (.*)$`, "m"))?.[1]?.trim() ?? null;
/** A step's own `env:` block: name -> value text. */
function wfEnv(step) {
  const at = step.lines.findIndex((l) => /^ {8}env:\s*$/.test(l));
  const out = new Map();
  if (at < 0) return out;
  for (const l of wfUnder(step.lines, at)) {
    const m = l.match(/^ {10}([A-Za-z_][A-Za-z0-9_]*): (.*)$/);
    if (m) out.set(m[1], m[2].trim());
  }
  return out;
}

/** The workflow's text without the lines that are only a comment. */
const wfCode = (text) => text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");

/** One part of the text replaced by another: the part must be there, so a mutation that matches nothing is itself a failure. */
function wfMutate(text, from, to) {
  assert.ok(text.includes(from), `the mutation target ${JSON.stringify(from)} is not in the workflow`);
  return text.replace(from, to);
}

/**
 * The check must refuse the workflow with `from` changed to `to`. The change is made first, outside the assertion, so a target
 * that is not in the file fails the test for that reason; and what the check throws must be one of its own assertions, not
 * an accident of the changed text (a TypeError from a reader that no longer finds a step).
 */
function wfRefuses(check, text, from, to, ...rest) {
  const changed = wfMutate(text, from, to);
  assert.notEqual(changed, text, "the mutation changed nothing");
  assert.throws(() => check(changed, ...rest), { name: "AssertionError" }, `the check passed a workflow with ${JSON.stringify(from)} changed to ${JSON.stringify(to)}`);
}

/** The `on:` block: the trigger names and the lines under them. */
function wfTriggers(text) {
  const lines = text.split("\n");
  const on = lines.findIndex((l) => l === "on:");
  assert.ok(on >= 0, "no on: block");
  const block = wfUnder(lines, on);
  return { block, triggers: block.filter((l) => /^ {2}[a-z_]+:/.test(l)).map((l) => l.trim().replace(/:.*$/, "")) };
}

/** The items of the block list under `    <key>:` (four spaces), without quotes. Fails when the list is empty or written inline. */
function wfList(lines, key) {
  const at = lines.findIndex((l) => new RegExp(`^ {4}${key}:\\s*$`).test(l));
  assert.ok(at >= 0, `no block list ${key}:`);
  const items = wfUnder(lines, at).filter((l) => !wfBlank(l)).map((l) => {
    const m = l.match(/^ {6}- (.+?)\s*$/);
    assert.ok(m, `not a list item: ${l}`);
    return m[1].replace(/^(["'])(.*)\1$/, "$2");
  });
  assert.ok(items.length >= 1, `${key} is empty`);
  return items;
}

/** The `./x.mjs` files a script reads, and theirs in turn (static imports and `import("./x.mjs")`), as repository paths. */
function wfImportClosure(entry) {
  const seen = new Set();
  const todo = [entry];
  while (todo.length > 0) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(join(ROOT, file), "utf8");
    for (const m of code.matchAll(/(?:\bfrom\s+|\bimport\(\s*)"(\.\/[A-Za-z0-9_.-]+\.mjs)"/g)) todo.push(`scripts/${m[1].slice(2)}`);
  }
  return [...seen].sort();
}

/** The workflow-file facts every check needs; `text` may be a changed copy. */
const siteYml = () => wfRead(SITE_WORKFLOW);

// ---- 1. runs only from main, in the site environment ----

function checkRunsOnlyFromMain(text) {
  const { block, triggers } = wfTriggers(text);
  assert.deepEqual(triggers, ["push"], "the only trigger is a push (no release, dispatch, pull request, schedule or workflow_run)");
  const push = wfUnder(block, block.findIndex((l) => l === "  push:"));
  assert.deepEqual(push.filter((l) => /^ {4}[a-z-]+:/.test(l)).map((l) => l.trim()), ["branches:", "paths:"], "a push filtered by branch and by path, nothing else");
  assert.deepEqual(wfList(push, "branches"), ["main"], "only main");
  // Every file the page is built from, and the files that make the verify and the deploy: a change to any of them redeploys.
  // The import closure is read from the scripts themselves, so a new import cannot slip past the list.
  const closure = [...new Set([...wfImportClosure("scripts/site-build.mjs"), ...wfImportClosure("scripts/site-verify.mjs")])];
  for (const needed of ["scripts/site-build.mjs", "scripts/site-verify.mjs", "scripts/release-guard.mjs", "scripts/site-picture.mjs"]) assert.ok(closure.includes(needed), `the import walk found ${needed}`);
  // site-deploy/ holds the uploader's package.json and lockfile: a change to the uploader redeploys too.
  // docs/images/** : the landing page shows the README's screenshots, which the build copies from there, so a changed screenshot redeploys
  assert.deepEqual(wfList(push, "paths").sort(), ["docs/images/**", "site/**", "site-deploy/**", SITE_WORKFLOW, ...closure].sort(), "the paths are docs/images/**, site/**, site-deploy/**, this file and everything the build and the verify import");

  const jobs = wfJobs(text);
  assert.deepEqual([...jobs.keys()].sort(), ["build", "deploy"]);
  assert.equal(wfField(jobs.get("deploy"), "environment"), "site", "the upload job runs in the site environment");
  assert.equal(wfField(jobs.get("build"), "environment"), null, "the build job holds no environment, so no secret");
  assert.equal([...text.matchAll(/^\s+environment:/gm)].length, 1, "one environment in the file");
  const own = wfField(jobs.get("deploy"), "if");
  assert.ok(own, "the upload job has its own if:");
  assert.match(own, /github\.ref == 'refs\/heads\/main'/, "the upload job refuses any ref but main in its own if:");
}

test("deploy_runs_only_from_main_in_the_site_environment", () => {
  const text = siteYml();
  checkRunsOnlyFromMain(text);
  // planted faults: each must be seen
  for (const [from, to] of [
    ["on:\n  push:", "on:\n  workflow_dispatch:\n  push:"],
    ["on:\n  push:", "on:\n  pull_request:\n  push:"],
    ["on:\n  push:", "on:\n  release:\n    types: [published]\n  push:"],
    ["on:\n  push:", "on:\n  schedule:\n    - cron: \"0 3 * * *\"\n  push:"],
    ["      - main\n", "      - main\n      - plan-5-release\n"],
    ["    environment: site\n", "    environment: release\n"],
    ["    environment: site\n", ""],
    ["github.ref == 'refs/heads/main'", "github.ref != 'refs/heads/other'"],
    ["      - scripts/site-build.mjs\n", ""],
    ["      - scripts/site-verify.mjs\n", ""],
    ["      - scripts/release-guard.mjs\n", ""],
    ["      - site/**\n", ""],
    ["      - docs/images/**\n", ""],
    ["      - site-deploy/**\n", ""],
  ]) wfRefuses(checkRunsOnlyFromMain, text, from, to);
});

// ---- 2. off until activated ----

/** Evaluates the one shape the upload job's condition may have: `a == 'x' && b == 'y' && ...`, nothing else. */
function wfEvalIf(condition, context) {
  const body = condition.match(/^\$\{\{ (.*) \}\}$/)?.[1];
  assert.ok(body, `not an expression: ${condition}`);
  const clauses = body.split(" && ").map((clause) => {
    const m = clause.match(/^([A-Za-z_.]+) == '([^']*)'$/);
    assert.ok(m, `a condition this test does not read: ${clause}`);
    return { path: m[1], value: m[2] };
  });
  return { paths: clauses.map((c) => `${c.path}=${c.value}`).sort(), result: clauses.every((c) => (context[c.path] ?? "") === c.value) };
}

function checkOffUntilActivated(text) {
  const jobs = wfJobs(text);
  const condition = wfField(jobs.get("deploy"), "if");
  assert.ok(condition, "the upload job has an if:");
  const setting = { "github.event_name": "push", "github.ref": "refs/heads/main", "vars.SITE_DEPLOY": "on" };
  const { paths, result } = wfEvalIf(condition, setting);
  assert.deepEqual(paths, ["github.event_name=push", "github.ref=refs/heads/main", "vars.SITE_DEPLOY=on"], "the upload runs on a push to main with SITE_DEPLOY on, and on nothing less");
  assert.equal(result, true, "on, on main: it runs");
  for (const [what, change] of [
    ["the variable unset", { "vars.SITE_DEPLOY": undefined }],
    ["the variable off", { "vars.SITE_DEPLOY": "off" }],
    ["the variable empty", { "vars.SITE_DEPLOY": "" }],
    ["another branch", { "github.ref": "refs/heads/plan-5-release" }],
    ["a pull request's ref", { "github.ref": "refs/pull/1/merge" }],
    ["a dispatch", { "github.event_name": "workflow_dispatch" }],
  ]) assert.equal(wfEvalIf(condition, { ...setting, ...change }).result, false, `${what}: nothing is uploaded`);
  // With the variable unset the build and the tests still run: the build job has no condition of its own and waits for nothing.
  const build = jobs.get("build");
  assert.equal(wfField(build, "if"), null, "the build job has no if:");
  assert.equal(wfField(build, "needs"), null, "the build job waits for nothing");
  assert.equal([...wfCode(text).matchAll(/SITE_DEPLOY/g)].length, 1, "the variable is named once, in the upload job's if:");
  // Nothing that uploads is in the build job, whatever the variable says.
  assert.ok(!/wrangler|pages deploy|CLOUDFLARE|secrets\./i.test(wfCode(build.text)), "the build job holds nothing that uploads");
}

test("deploy_is_off_until_activated", () => {
  const text = siteYml();
  checkOffUntilActivated(text);
  for (const [from, to] of [
    ["vars.SITE_DEPLOY == 'on'", "vars.SITE_DEPLOY != 'off'"],
    ["vars.SITE_DEPLOY == 'on'", "vars.SITE_DEPLOY == 'off'"],
    [" && vars.SITE_DEPLOY == 'on'", ""],
    [" && vars.SITE_DEPLOY == 'on'", " || vars.SITE_DEPLOY == 'on'"],
    ["github.ref == 'refs/heads/main' && ", ""],
    [" && github.event_name == 'push'", ""],
    [" && github.event_name == 'push'", " || github.event_name == 'push'"],
  ]) wfRefuses(checkOffUntilActivated, text, from, to);
  // a build job gated on the variable would stop the tests from running while the deploy is off
  wfRefuses(checkOffUntilActivated, text, "  build:\n", "  build:\n    if: ${{ vars.SITE_DEPLOY == 'on' }}\n");
  wfRefuses(checkOffUntilActivated, text, "  build:\n", "  build:\n    needs: deploy\n");
});

// ---- 3. waits for the site tests ----

function checkWaitsForTheTests(text) {
  const jobs = wfJobs(text);
  const build = jobs.get("build");
  const deploy = jobs.get("deploy");
  assert.equal(wfField(deploy, "needs"), "build", "the upload job waits for the job that built and tested");
  assert.equal(wfField(build, "runs-on"), "windows-2025-vs2026", "the job with the browser tests runs where CI runs them");
  assert.equal(wfField(build, "continue-on-error"), null);
  assert.equal(wfField(deploy, "continue-on-error"), null);
  const steps = wfSteps(build);
  assert.ok(steps.length >= 6, `the build job's steps were found (${String(steps.length)})`);
  const at = (predicate, what) => {
    const i = steps.findIndex(predicate);
    assert.ok(i >= 0, `the build job has ${what}`);
    return i;
  };
  const axe = at((s) => wfRun(s) === "npm ci --ignore-scripts" && wfStepKey(s, "working-directory") === "ui", "the UI install that brings axe-core");
  const verify = at((s) => /^node scripts\/site-verify\.mjs\b/.test(wfRun(s) ?? ""), "the verify step");
  const make = at((s) => /^node scripts\/site-build\.mjs\b/.test(wfRun(s) ?? ""), "the build step");
  const test = at((s) => wfRun(s) === "node --test scripts/site.test.mjs", "the site tests");
  const upload = at((s) => wfUses(s)?.startsWith("actions/upload-artifact@") && wfWith(s, "name") === "site", "the artifact upload of the built site");
  const tools = at((s) => wfUses(s)?.startsWith("actions/upload-artifact@") && wfWith(s, "name") === "site-deploy-tools", "the artifact upload of the uploader's package files");
  // The folder is kept right after the build step that wrote it, before the tests (a test dependency that turned hostile can
  // then no longer change what is kept; the tests run on fixture builds, not on this folder).
  assert.ok(axe < verify && verify < make && make < test, "install, verify, build, then the tests");
  assert.equal(upload, make + 1, "the built folder is kept right after the build step, before the tests run");
  // The uploader's package files are kept straight after the checkout, before any step that runs repository code (setup-node, npm,
  // the scripts, the tests): nothing that runs later can rewrite the lockfile the deploy job installs from.
  const checkout = at((s) => wfUses(s)?.startsWith("actions/checkout@"), "the checkout");
  assert.equal(tools, checkout + 1, "the uploader's package files are kept in the step right after the checkout");
  assert.ok(tools < axe && tools < verify, "and before anything runs");
  assert.equal(wfEnv(steps[test]).get("PETALOCK_SITE_BROWSER"), '"1"', "the browser tests are required to run, not skipped");
  for (const i of [tools, verify, make, test, upload]) {
    assert.equal(wfStepKey(steps[i], "if"), null, "no step that decides what is deployed can be skipped");
    assert.equal(wfStepKey(steps[i], "continue-on-error"), null, "no step that decides what is deployed may fail quietly");
  }
  // What is kept is the folder the build step wrote, and the upload job takes that artifact, never a rebuild. (The browser
  // tests run on the test suite's own fixture builds, not on this folder: the check says only what is true.)
  const out = /--out (\S+)/.exec(wfRun(steps[make]))?.[1];
  assert.ok(out, "the build names its output folder");
  assert.equal(wfWith(steps[upload], "path"), out, "the folder that is kept is the folder the build step wrote");
  assert.equal(wfWith(steps[upload], "if-no-files-found"), "error");
  assert.equal(wfWith(steps[tools], "path"), "site-deploy", "the uploader's package files are kept from their own folder");
  assert.equal(wfWith(steps[tools], "if-no-files-found"), "error");
  const deploySteps = wfSteps(deploy);
  const downloads = deploySteps.filter((s) => wfUses(s)?.startsWith("actions/download-artifact@"));
  // (by id and into which folder: deploy_downloads_the_build_artifacts_by_id)
  assert.equal(downloads.length, 3, "it downloads the three artifacts the build job kept: the site, its headers file and the uploader's package files");
  assert.ok(!/actions\/checkout@/.test(deploy.text), "the upload job checks out nothing: no repository code runs beside the token");
  assert.ok(!/site-build|site-verify|site\.test/.test(wfCode(deploy.text)), "the upload job never rebuilds or re-tests");
}

test("deploy_waits_for_the_site_tests", () => {
  const text = siteYml();
  checkWaitsForTheTests(text);
  for (const [from, to] of [
    ["    needs: build\n", ""],
    ["    needs: build\n", "    needs: []\n"],
    ["run: node --test scripts/site.test.mjs", "run: node --test scripts/release-guard.test.mjs"],
    ['PETALOCK_SITE_BROWSER: "1"', 'PETALOCK_SITE_BROWSER: "0"'],
    ["    runs-on: windows-2025-vs2026", "    runs-on: ubuntu-24.04"],
    ["--out target/site", "--out target/other"],
    ["          name: site\n          path: target/site", "          name: site\n          path: site"],
  ]) wfRefuses(checkWaitsForTheTests, text, from, to);
  // the uploader's package files kept late (after the code that runs in the job), as the first version of this workflow did
  {
    const keep = text.match(/      # The uploader's package\.json and lockfile exactly as checked out[\s\S]*?          if-no-files-found: error\n/)?.[0];
    assert.ok(keep, "the step that keeps the package files was found");
    const step = keep.split("\n").slice(2).join("\n"); // without its two comment lines
    const after = "          path: target/site\n          retention-days: 7\n          if-no-files-found: error\n";
    const late = wfMutate(wfMutate(text, keep, ""), after, `${after}${step}`);
    assert.throws(() => checkWaitsForTheTests(late), { name: "AssertionError", message: /right after the checkout/ });
  }
  // the package files' upload may not be skipped or fail quietly either
  wfRefuses(checkWaitsForTheTests, text, "      - name: Keep the uploader's package files for the upload\n", "      - name: Keep the uploader's package files for the upload\n        if: ${{ always() }}\n");
  wfRefuses(checkWaitsForTheTests, text, "          name: site-deploy-tools\n          path: site-deploy\n          retention-days: 7\n          if-no-files-found: error", "          name: site-deploy-tools\n          path: site-deploy\n          retention-days: 7\n          if-no-files-found: ignore");
  // a tests step that may fail quietly, or be skipped, is refused
  wfRefuses(checkWaitsForTheTests, text, "      - name: The site in a real browser\n", "      - name: The site in a real browser\n        continue-on-error: true\n");
  wfRefuses(checkWaitsForTheTests, text, "      - name: The site in a real browser\n", "      - name: The site in a real browser\n        if: ${{ always() }}\n");
  // a second build in the upload job
  wfRefuses(checkWaitsForTheTests, text, "        run: node \"$RUNNER_TEMP/wrangler", "        run: node scripts/site-build.mjs && node \"$RUNNER_TEMP/wrangler");
  // the built folder kept after the tests, as the first version of this workflow did
  {
    const keep = text.match(/      - name: Keep the built site for the upload\n[\s\S]*?          overwrite: true\n/)?.[0];
    assert.ok(keep, "the step that keeps the built site was found");
    const tests = '      - name: The site in a real browser\n        env:\n          PETALOCK_SITE_BROWSER: "1"\n        run: node --test scripts/site.test.mjs\n';
    const late = wfMutate(wfMutate(text, keep, ""), tests, `${tests}${keep}`);
    assert.throws(() => checkWaitsForTheTests(late), { name: "AssertionError", message: /right after the build step/ });
  }
});

// ---- 4. only the upload step sees the token ----

function checkTokenOnlyInTheUploadStep(text) {
  const code = wfCode(text);
  assert.equal([...code.matchAll(/\bsecrets\b/g)].length, 1, "the word secrets appears once in the file's code");
  assert.equal([...code.matchAll(/secrets\.CLOUDFLARE_API_TOKEN/g)].length, 1, "and it is the Cloudflare token");
  assert.equal([...code.matchAll(/CLOUDFLARE_API_TOKEN/g)].length, 2, "the token's name appears twice: the variable and the secret it is read from, in one line");
  const jobs = wfJobs(text);
  const holders = [];
  for (const [jobName, job] of jobs) {
    assert.ok(!/^ {4}env:/m.test(job.text), `${jobName}: no job-level env (it would reach every step)`);
    for (const step of wfSteps(job)) if (/secrets\./.test(step.text)) holders.push({ jobName, step });
  }
  assert.equal(holders.length, 1, "one step holds the secret");
  const { jobName, step } = holders[0];
  assert.equal(jobName, "deploy");
  assert.equal(wfEnv(step).get("CLOUDFLARE_API_TOKEN"), "${{ secrets.CLOUDFLARE_API_TOKEN }}", "in its env, under the name Wrangler reads");
  assert.ok(!/^ {10}[A-Za-z-]+: .*secrets\./m.test(step.text.replace(/^ {10}CLOUDFLARE_API_TOKEN: .*$/m, "")), "nowhere else in the step, a with: included");
  assert.ok(!/^env:/m.test(text), "no workflow-level env");
  assert.ok(/pages deploy/.test(wfRun(step) ?? ""), "the step that holds the token is the one that uploads");
  assert.ok(!/TOKEN|\$\{\{/.test(wfRun(step)), "the token's name is not in the command, and nothing is interpolated into it");
  // The account id is not a secret: a variable.
  assert.match(code, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/);
  assert.ok(!/CLOUDFLARE_ACCOUNT_ID.*secrets\./.test(code));
  // No script of the repository is run with an expression pasted into it, in any job.
  for (const job of jobs.values()) for (const s of wfSteps(job)) assert.ok(!/\$\{\{/.test(wfRun(s) ?? ""), `a run: with an expression in it: ${wfRun(s)}`);
  // The step is the last one: nothing runs after it with the token still around (a step's env ends with the step, but a later step is later code to review).
  assert.equal(wfSteps(jobs.get("deploy")).at(-1).text, step.text, "the upload is the job's last step");
}

test("only_the_upload_step_sees_the_token", () => {
  const text = siteYml();
  assert.doesNotThrow(() => checkTokenOnlyInTheUploadStep(text));
  const tokenLine = "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n";
  for (const [what, from, to] of [
    ["at job level", "    environment: site\n", `    environment: site\n    env:\n      ${tokenLine.trimStart()}`],
    ["at workflow level", "permissions: {}\n", `permissions: {}\n\nenv:\n  CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n`],
    ["in a second step", "      - name: Install Wrangler", `      - name: Look\n        env:\n${tokenLine}        run: echo hi\n      - name: Install Wrangler`],
    ["in the install step's env", "      - name: Install Wrangler from the lockfile\n", `      - name: Install Wrangler from the lockfile\n        env:\n${tokenLine}`],
    ["in a with:", "      - name: Upload the site to Cloudflare Pages\n", `      - name: Upload the site to Cloudflare Pages\n        with:\n          apiToken: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n`],
    ["as a second secret", tokenLine, `${tokenLine}          OTHER: \${{ secrets.OTHER }}\n`],
    ["pasted into the command", "pages deploy", "pages deploy --token ${{ secrets.CLOUDFLARE_API_TOKEN }}"],
    ["under another name", "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n", "          CF_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n"],
    ["as the account id", "CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}", "CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}"],
    ["with an expression in a run:", "      - name: Install Wrangler from the lockfile\n", "      - name: Install Wrangler from the lockfile\n        run: echo ${{ github.ref_name }}\n"],
  ]) {
    assert.ok(what);
    wfRefuses(checkTokenOnlyInTheUploadStep, text, from, to);
  }
  // the file really has the one secret, so a check that finds none is not passing on an empty file
  assert.equal([...text.matchAll(/secrets\.CLOUDFLARE_API_TOKEN/g)].length, 1);
});

// ---- 5. permissions ----

function checkPermissions(text) {
  assert.match(text, /^permissions: \{\}$/m, "the workflow's default permissions are none");
  const jobs = wfJobs(text);
  assert.deepEqual([...jobs.keys()].sort(), ["build", "deploy"]);
  assert.deepEqual(wfPermissions(jobs.get("build")), { contents: "read", attestations: "read" }, "the build job reads the repository and the attestations of the release it checks");
  assert.deepEqual(wfPermissions(jobs.get("deploy")), {}, "the upload job reads nothing of the repository: it has no checkout");
  const code = wfCode(text);
  assert.ok(!/:\s*write\b/.test(code), "no write permission anywhere");
  assert.ok(!/id-token/.test(code), "no id-token anywhere");
  assert.equal([...code.matchAll(/^ +permissions:/gm)].length, 2, "two permissions blocks: the jobs'");
  assert.ok(!/\bpackages:|\bactions: |\bdeployments:|\bpages:|\bcontents: write/.test(code));
}

test("deploy_job_permissions_are_read_only", () => {
  const text = siteYml();
  checkPermissions(text);
  for (const [from, to] of [
    ["permissions: {}\n", "permissions:\n  contents: read\n"],
    ["permissions: {}\n", ""],
    ["      contents: read\n", "      contents: write\n"],
    ["      attestations: read\n", "      attestations: write\n"],
    ["      attestations: read\n", "      attestations: read\n      id-token: write\n"],
    ["      attestations: read\n", "      attestations: read\n      id-token: read\n"],
    ["    permissions: {}\n", "    permissions:\n      contents: read\n"],
    ["    permissions: {}\n", "    permissions:\n      deployments: write\n"],
    ["    permissions: {}\n", ""],
  ]) wfRefuses(checkPermissions, text, from, to);
});

// ---- 6. every action pinned ----

function wfUsesLines(text) {
  return [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(?:\s+(#.*))?$/gm)].map((m) => ({ action: m[1], comment: m[2] ?? "" }));
}

function checkPinned(text, known) {
  const uses = wfUsesLines(text);
  assert.ok(uses.length >= 5, `only ${String(uses.length)} uses: lines found`);
  assert.equal(uses.length, [...text.matchAll(/^\s*(?:-\s+)?uses:/gm)].length, "every uses: line was read");
  for (const { action, comment } of uses) {
    assert.match(action, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, `${action} is not pinned by a full commit hash`);
    assert.match(comment, /^# v\d+(\.\d+){0,2}$/, `${action} has no version comment`);
    // the same pin and version the other workflows use for the same action: nothing new and unreviewed
    assert.ok(known.includes(`${action} ${comment}`), `${action} ${comment} is not a pin the other workflows use`);
  }
}

test("every_action_is_pinned_by_sha", () => {
  const text = siteYml();
  const known = [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/build-installer.yml"].flatMap((f) => wfUsesLines(wfRead(f)).map((u) => `${u.action} ${u.comment}`));
  assert.ok(known.length >= 25, "the other workflows' pins were read");
  checkPinned(text, known);
  const sha = (text.match(/uses: actions\/checkout@([0-9a-f]{40})/) ?? [])[1];
  assert.ok(sha, "the checkout is in the file");
  for (const [from, to] of [
    [`actions/checkout@${sha} # v7`, "actions/checkout@v7"],
    [`actions/checkout@${sha} # v7`, `actions/checkout@${sha.slice(0, 39)} # v7`],
    [`actions/checkout@${sha} # v7`, `actions/checkout@${sha}`],
    [`actions/checkout@${sha} # v7`, `actions/checkout@${sha} # latest`],
    [`actions/checkout@${sha} # v7`, `actions/checkout@${"0".repeat(40)} # v7`],
    [`actions/checkout@${sha} # v7`, `evil/checkout@${sha} # v7`],
  ]) wfRefuses(checkPinned, text, from, to, known);
  // an action the other workflows do not use, even pinned and commented, is refused
  assert.throws(() => checkPinned(`${text}\n      - uses: cloudflare/wrangler-action@${sha} # v4.1.3\n`, known), { name: "AssertionError", message: /not a pin the other workflows use/ });
});

// ---- 7. the installer's attestation ----

/** The workflow's side: the verify runs first in the build job, cannot be skipped, and holds the token it needs. */
function checkVerifyStep(text) {
  const build = wfJobs(text).get("build");
  const steps = wfSteps(build);
  const verify = steps.findIndex((s) => /^node scripts\/site-verify\.mjs\b/.test(wfRun(s) ?? ""));
  const make = steps.findIndex((s) => /^node scripts\/site-build\.mjs\b/.test(wfRun(s) ?? ""));
  assert.ok(verify >= 0 && make >= 0, "the verify and the build steps were found");
  assert.ok(verify < make, "the installer is verified before the site is built");
  assert.ok(steps.findIndex((s) => wfUses(s)?.startsWith("actions/checkout@")) < verify, "from the checked-out release choice");
  assert.equal(wfStepKey(steps[verify], "if"), null, "the verify cannot be skipped");
  assert.equal(wfStepKey(steps[verify], "continue-on-error"), null, "the verify cannot fail quietly");
  assert.equal(wfStepKey(steps[verify], "shell"), "bash", "bash expands the folder below the same way on every runner");
  assert.equal(wfEnv(steps[verify]).get("GH_TOKEN"), "${{ github.token }}", "gh reads the run's own token, nothing else");
  assert.match(wfRun(steps[verify]), / --dir "\$RUNNER_TEMP\/[A-Za-z0-9-]+"$/, "the installer is downloaded into the runner's temp folder, outside the checkout");
  assert.ok(!/\bsite-verify\b.*(?:\|\||;|&&)/.test(wfRun(steps[verify])), "nothing after the verify in the same line can hide its status");
  // The build hashes its own download of the installer; it must be handed the digest of the file that was verified, from the
  // folder the verify wrote it to, and refuses when they differ (the swap between the two downloads, Task 7 review finding 1).
  const dir = /--dir "(\$RUNNER_TEMP\/[A-Za-z0-9-]+)"$/.exec(wfRun(steps[verify]))?.[1];
  assert.ok(dir, "the verify's folder was read");
  assert.equal(wfStepKey(steps[make], "shell"), "bash");
  assert.equal(wfStepKey(steps[make], "if"), null);
  assert.ok(wfRun(steps[make]).endsWith(` --verified-from "${dir}"`), `the build is told to take the verified digest from ${dir}: ${wfRun(steps[make])}`);
  assert.equal(wfPermissions(build).attestations, "read", "the token may read the attestations");
  // the identity is written once, in the build's code, never a second time in the workflow
  assert.ok(!/release\.yml|cert-identity|source-ref|signer-workflow/.test(wfCode(text)), "the pins are not spelled in the workflow");
}

/** What the verify script is given by a test: a fake download and a fake `gh`. */
function fakeTools({ status = 200, bytes = INSTALLER_BYTES, gh = { status: 0 } } = {}) {
  const fetched = [];
  const ran = [];
  return {
    fetched,
    ran,
    fetch: async (url, init = {}) => {
      fetched.push({ url: String(url), init });
      return new Response(status === 200 ? bytes : "no", { status });
    },
    run: (command, args, options) => {
      ran.push({ command, args, options });
      return gh;
    },
  };
}

const verifyLib = () => import("./site-verify.mjs");

/** The pins the page shows beside its own check, as the words a program is given (the quotes are the shell's, not data). */
const PAGE_PINS = ["--repo", REPO, "--cert-identity", IDENTITY, "--source-ref", "refs/heads/main"];

async function runVerify(releaseText, tools, { dir } = {}) {
  const { verifyInstaller } = await verifyLib();
  const where = siteWith(releaseText);
  const target = dir ?? join(where.root, "installer");
  return { where, target, outcome: await verifyInstaller({ siteDir: where.siteDir, dir: target, fetch: tools.fetch, run: tools.run }) };
}

async function verifyRefuses(releaseText, tools, message) {
  const { SiteBuildRefused } = await lib();
  await assert.rejects(
    () => runVerify(releaseText, tools),
    (error) => {
      assert.ok(error instanceof SiteBuildRefused, `expected a SiteBuildRefused, got ${String(error?.stack ?? error)}`);
      if (message) assert.match(error.message, message);
      return true;
    },
  );
}

test("13l_R5_the_verify_reads_release_json_as_a_regular_file", async () => {
  const { verifyInstaller } = await verifyLib();
  const { SiteBuildRefused } = await lib();
  const message = /site\/release\.json is missing or not a regular file/;
  // the same planted stand-ins as the build's: a folder, a junction to a folder holding a good release.json, a link to a file
  const elsewhere = tempDir("verify-release-json-elsewhere-");
  writeFileSync(join(elsewhere, "release.json"), choose(TAG));
  const plants = [
    ["a folder", (siteDir) => mkdirSync(join(siteDir, "release.json"))],
    ["a junction", (siteDir) => symlinkSync(elsewhere, join(siteDir, "release.json"), "junction")],
    ["a link to a file", (siteDir) => symlinkSync(join(elsewhere, "release.json"), join(siteDir, "release.json"), "file")],
  ];
  const notRefused = [];
  for (const [what, plant] of plants) {
    const where = siteWith(choose(TAG));
    rmSync(join(where.siteDir, "release.json"));
    try {
      plant(where.siteDir);
    } catch (error) {
      if (error?.code === "EPERM" || error?.code === "EACCES") {
        console.log(`# verify release.json ${what} case: this account may not make file links`);
        continue;
      }
      throw error;
    }
    const tools = fakeTools();
    try {
      await verifyInstaller({ siteDir: where.siteDir, dir: join(where.root, "installer"), fetch: tools.fetch, run: tools.run });
      notRefused.push(`${what}: not refused`);
    } catch (error) {
      if (!(error instanceof SiteBuildRefused) || !message.test(error.message)) notRefused.push(`${what}: refused as "${String(error?.message)}"`);
    }
    assert.deepEqual([tools.fetched, tools.ran], [[], []], `${what}: nothing was downloaded or verified`);
  }
  assert.deepEqual(notRefused, [], "release.json that is not a regular file");
  // a missing release.json is refused by the same check; the file as it is verifies
  await verifyRefuses(null, fakeTools(), message);
  assert.equal((await runVerify(choose(TAG), fakeTools())).outcome.state, "verified");
  assert.equal((await runVerify('{"tag": null}\n', fakeTools())).outcome.state, "skipped");
});

test("deploy_verifies_the_installer_attestation", async () => {
  // the workflow runs the verify before the build, and nothing can skip it
  const text = siteYml();
  checkVerifyStep(text);
  for (const [from, to] of [
    ["      - name: Verify the offered installer", "      - name: Verify the offered installer\n        if: ${{ false }}"],
    ["      - name: Verify the offered installer", "      - name: Verify the offered installer\n        continue-on-error: true"],
    ["          GH_TOKEN: ${{ github.token }}\n", ""],
    ["      attestations: read\n", ""],
    [' --verified-from "$RUNNER_TEMP/installer"', ""],
    [' --verified-from "$RUNNER_TEMP/installer"', ' --verified-from "$RUNNER_TEMP/other"'],
  ]) wfRefuses(checkVerifyStep, text, from, to);
  assert.throws(() => checkVerifyStep(`${text}\n        run: gh attestation verify x --cert-identity y\n`), { name: "AssertionError", message: /pins are not spelled/ });
  {
    // swapping the two steps: the build first, the verify after
    const lines = text.split("\n");
    const v = lines.findIndex((l) => l.includes("node scripts/site-verify.mjs"));
    const b = lines.findIndex((l) => l.includes("node scripts/site-build.mjs"));
    assert.ok(v > 0 && b > v);
    const swapped = lines.slice();
    swapped[v] = lines[b];
    swapped[b] = lines[v];
    assert.throws(() => checkVerifyStep(swapped.join("\n")), { name: "AssertionError", message: /verified before the site is built/ });
  }

  // the script: the one public address, the pins the page shows, a refusal on any failure
  const { attestationLine } = await lib();
  const shown = attestationLine(INSTALLER);
  const pinsAsShown = PAGE_PINS.map((word) => (word === IDENTITY ? `"${word}"` : word)).join(" ");
  assert.ok(shown.endsWith(` ${pinsAsShown}`), `the pins this check holds are the ones the page shows: ${shown}`);
  const { ATTEST_ARGS } = await lib();
  assert.deepEqual([...ATTEST_ARGS], PAGE_PINS, "the build's own pins are the words the verify passes");

  const good = fakeTools();
  const { target, outcome } = await runVerify(choose(TAG), good);
  assert.equal(outcome.state, "verified");
  assert.deepEqual(good.fetched.map((c) => c.url), [`${GITHUB}/releases/download/${TAG}/${INSTALLER}`], "one download, from the public tag-and-file-name address");
  assert.ok(!Object.keys(good.fetched[0].init.headers ?? {}).some((h) => h.toLowerCase() === "authorization"), "no credentials go with the download");
  assert.equal(good.ran.length, 1);
  assert.equal(good.ran[0].command, "gh");
  assert.deepEqual(good.ran[0].args, ["attestation", "verify", join(target, INSTALLER), ...PAGE_PINS], "gh attestation verify on the downloaded file with the page's pins");
  assert.ok(!("shell" in (good.ran[0].options ?? {})) || good.ran[0].options.shell === false, "no shell between the file name and gh");
  assert.deepEqual(readFileSync(join(target, INSTALLER)), INSTALLER_BYTES, "gh is given exactly the bytes that came");
  const { VERIFIED_FILE } = await lib();
  assert.equal(readFileSync(join(target, VERIFIED_FILE), "utf8"), `${sha256(INSTALLER_BYTES)}\n`, "the digest of the verified bytes is written for the build to compare with");
  // a failed check leaves no digest behind for a later step to take as verified
  const failing = fakeTools({ gh: { status: 1 } });
  const failedWhere = siteWith(choose(TAG));
  await assert.rejects(async () => (await verifyLib()).verifyInstaller({ siteDir: failedWhere.siteDir, dir: join(failedWhere.root, "installer"), fetch: failing.fetch, run: failing.run }));
  assert.equal(existsSync(join(failedWhere.root, "installer", VERIFIED_FILE)), false, "no digest is written unless gh accepted the file");
  // it checks the file for the tag the choice names, not another
  const second = fakeTools({ bytes: INSTALLER2_BYTES });
  await runVerify(choose(TAG2), second);
  assert.deepEqual(second.fetched.map((c) => c.url), [`${GITHUB}/releases/download/${TAG2}/${INSTALLER2}`]);
  assert.match(second.ran[0].args[2], new RegExp(`${INSTALLER2.replace(/\./g, "\\.")}$`));

  // a failing verify refuses, whatever the status looks like
  for (const gh of [{ status: 1 }, { status: 2 }, { status: null, signal: "SIGTERM" }, { error: new Error("spawn gh ENOENT"), status: null }, { status: undefined }, {}]) {
    await verifyRefuses(choose(TAG), fakeTools({ gh }), /attestation|gh/i);
  }
  // no installer to check is not a pass
  await verifyRefuses(choose(TAG), fakeTools({ status: 404 }), /404/);
  await verifyRefuses(choose(TAG), fakeTools({ status: 500 }), /500/);
  await verifyRefuses(choose(TAG), fakeTools({ bytes: Buffer.alloc(0) }), /empty/);
  const none = fakeTools({ status: 404 });
  await assert.rejects(() => runVerify(choose(TAG), none));
  assert.equal(none.ran.length, 0, "gh is not run when there is nothing to check");

  // the skip is only for the explicit null (as the build's own Coming soon state is)
  const soon = fakeTools();
  const skipped = await runVerify('{"tag": null}\n', soon);
  assert.equal(skipped.outcome.state, "skipped");
  assert.equal(soon.fetched.length + soon.ran.length, 0, "nothing is fetched or run when no release is offered");
  const { SiteBuildRefused } = await lib();
  for (const bad of [null, "", "{}", "{}\n", '{"tag": "null"}', '{"tag": ""}', '{"tag": false}', '{"tag": 0}', '{"tag": null, "x": 1}', '{"tag": nul}', "null", "[]", '{"tag": [null]}', '{"Tag": null}', '{"tag": "v1.2"}', '{"tag": "v0.1.0-rc.1"}']) {
    const tools = fakeTools();
    await assert.rejects(
      () => runVerify(bad, tools),
      (error) => {
        assert.ok(error instanceof SiteBuildRefused, `${JSON.stringify(bad)}: refused, not skipped (${String(error?.stack ?? error)})`);
        return true;
      },
      `${JSON.stringify(bad)} must not skip the verify`,
    );
    assert.equal(tools.ran.length + tools.fetched.length, 0, `${JSON.stringify(bad)}: nothing fetched or run`);
  }
  // a file already in the folder is never overwritten or trusted
  const again = fakeTools();
  const where = siteWith(choose(TAG));
  const dir = join(where.root, "installer");
  mkdirSync(dir);
  writeFileSync(join(dir, INSTALLER), "MU-planted");
  await assert.rejects(async () => (await verifyLib()).verifyInstaller({ siteDir: where.siteDir, dir, fetch: again.fetch, run: again.run }));
  assert.equal(again.ran.length, 0);
});

test("the_build_refuses_an_installer_that_is_not_the_one_verified", async () => {
  const { buildSite, SiteBuildRefused, VERIFIED_FILE } = await lib();
  const { verifyInstaller } = await verifyLib();
  const SWAPPED = Buffer.concat([Buffer.from("MZ MU-swapped installer "), randomBytes(2048)]);

  /** The verify step: the real function, with a fake download of `bytes` and a `gh` that accepts; returns the folder it wrote. */
  async function verified(bytes) {
    const tools = fakeTools({ bytes });
    const where = siteWith(choose(TAG));
    const dir = join(where.root, "installer");
    await verifyInstaller({ siteDir: where.siteDir, dir, fetch: tools.fetch, run: tools.run });
    return dir;
  }
  /** The build step, handed the verified folder (or nothing), against a GitHub that serves `bytes`. */
  const buildWith = (releaseText, bytes, verifiedFrom) => {
    const where = siteWith(releaseText);
    return { where, run: () => buildSite({ siteDir: where.siteDir, outDir: where.outDir, fetch: fakeGithub(() => {}, { bytes }).fetch, verifiedFrom }) };
  };
  const refusedBuild = async (attempt, message) => {
    await assert.rejects(attempt.run, (error) => {
      assert.ok(error instanceof SiteBuildRefused, `expected a SiteBuildRefused, got ${String(error?.stack ?? error)}`);
      assert.match(error.message, message);
      return true;
    });
    assert.equal(existsSync(attempt.where.outDir), false, "a refused build leaves no output");
    assert.deepEqual(readdirSync(attempt.where.root).sort(), ["docs", "site"], "and nothing beside the site and its screenshots");
  };

  // the same bytes in both downloads: built, with the fingerprint of the verified file
  const same = buildWith(choose(TAG), INSTALLER_BYTES, await verified(INSTALLER_BYTES));
  const result = await same.run();
  assert.equal(result.release.fingerprint, sha256(INSTALLER_BYTES));

  // THE SWAP: the file that was verified is not the file the build then downloads (and whose sidecar agrees with it). The build
  // alone cannot tell (the control), the verified digest makes it refuse, and nothing is written.
  const control = buildWith(choose(TAG), SWAPPED, undefined);
  assert.equal((await control.run()).release.fingerprint, sha256(SWAPPED), "without the verified digest the swapped pair would be accepted");
  const swapped = buildWith(choose(TAG), SWAPPED, await verified(INSTALLER_BYTES));
  await refusedBuild(swapped, new RegExp(`${sha256(SWAPPED)}.*${sha256(INSTALLER_BYTES)}|not the file that was verified`, "s"));

  // no digest, or one that is not exactly a digest: refused, never taken as "nothing to compare"
  const folder = (text) => {
    const dir = tempDir();
    if (text !== null) writeFileSync(join(dir, VERIFIED_FILE), text);
    return dir;
  };
  const good = sha256(INSTALLER_BYTES);
  for (const bad of [null, "", "\n", good.slice(1), `${good}0`, good.toUpperCase(), `sha256:${good}`, `${good}  ${INSTALLER}`, `${good}\n${good}\n`, ` ${good}`, `${good}\r\n`, "0".repeat(64)]) {
    await refusedBuild(buildWith(choose(TAG), INSTALLER_BYTES, folder(bad)), /verif/i);
  }
  await refusedBuild(buildWith(choose(TAG), INSTALLER_BYTES, join(tempDir(), "no-such-folder")), /verif/i);
  assert.equal((await buildWith(choose(TAG), INSTALLER_BYTES, folder(`${good}\n`)).run()).release.fingerprint, good, "the exact form the verify writes is accepted");
  assert.equal((await buildWith(choose(TAG), INSTALLER_BYTES, folder(good)).run()).release.fingerprint, good, "a digest with no final newline too");

  // Coming soon offers no installer, so there is nothing that was verified: the folder is not read
  assert.equal((await buildWith('{"tag": null}\n', INSTALLER_BYTES, join(tempDir(), "no-such-folder")).run()).state, "soon");

  // the command takes the flag (a flag with no value is not understood)
  const soon = siteWith('{"tag": null}\n');
  const command = (extra) => spawnSync(process.execPath, [BUILD, "--site", soon.siteDir, "--out", soon.outDir, ...extra], { encoding: "utf8", windowsHide: true, env: { ...process.env, GITHUB_TOKEN: "" } });
  assert.equal(command(["--verified-from"]).status, 2);
  assert.equal(command(["--verified-from", join(tempDir(), "x")]).status, 0);
});

test("the_verify_follows_redirects_only_to_githubs_release_storage", async () => {
  const attempt = async (change, message) => {
    const github = fakeGithub(change);
    const tools = fakeTools();
    const job = runVerify(choose(TAG), { fetch: github.fetch, run: tools.run });
    if (message === null) return { outcome: (await job).outcome, github, tools };
    await assert.rejects(job, (error) => {
      assert.match(error.message, message);
      return true;
    });
    assert.equal(tools.ran.length, 0, "gh is not run on a file that did not come from GitHub's storage");
    return { github, tools };
  };
  // as GitHub answers: the public address, a 302 to the release-storage host, nothing else asked for
  const ok = await attempt(() => {}, null);
  assert.equal(ok.outcome.state, "verified");
  assert.deepEqual(ok.github.calls, [`${GITHUB}/releases/download/${TAG}/${INSTALLER}`, `https://release-assets.githubusercontent.com/MU/public/${INSTALLER}`]);
  assert.equal(ok.tools.ran.length, 1);
  for (const storage of ["https://evil.invalid/MU", "http://release-assets.githubusercontent.com/MU", "https://release-assets.githubusercontent.com:8443/MU", "https://user@release-assets.githubusercontent.com/MU", "https://release-assets.githubusercontent.com.evil.invalid/MU", "https://api.github.com/MU"]) {
    const bad = await attempt((s) => { s.storage = storage; }, /storage|redirect|address/i);
    assert.deepEqual(bad.github.calls, [`${GITHUB}/releases/download/${TAG}/${INSTALLER}`], `${storage}: nothing but the public address was fetched`);
  }
  await attempt((s) => { s.storageStatus = 500; }, /500/);
});

test("the_verify_command_runs_and_refuses_as_the_function_does", () => {
  const SCRIPT = join(ROOT, "scripts", "site-verify.mjs");
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", windowsHide: true, env: { ...process.env, GH_TOKEN: "", GITHUB_TOKEN: "" } });
  const soon = siteWith('{"tag": null}\n');
  const skipped = run(["--site", soon.siteDir, "--dir", join(soon.root, "installer")]);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /no installer|nothing to verify/i);
  assert.equal(existsSync(join(soon.root, "installer")), false, "nothing is downloaded when no release is offered");
  const broken = siteWith("{}");
  const refusedRun = run(["--site", broken.siteDir, "--dir", join(broken.root, "installer")]);
  assert.equal(refusedRun.status, 1);
  assert.match(refusedRun.stderr, /release\.json/);
  assert.equal(run(["--nonsense"]).status, 2);
  assert.equal(run(["--site", soon.siteDir]).status, 2, "the folder for the download is required");
  assert.equal(run(["--dir"]).status, 2);
});

// ---- 8. the uploader ----

/**
 * The uploader's own package folder: kept by the build job (no secret) and installed from by the deploy job. It is outside
 * site/ because everything in site/ is a candidate for what is published (the build copies named files only, but a folder that
 * holds package files does not belong beside the pages); it is not under a dot folder because the artifact upload leaves
 * hidden folders out by default; and its lockfile is read by the dependency scan (scripts/scan.mjs).
 */
const UPLOADER_DIR = "site-deploy";

/** The package files: exactly one dependency at one exact version, and a lockfile that pins it and everything under it by hash. */
function checkUploaderPackage(packageText, lockText, files) {
  assert.deepEqual([...files].sort(), ["package-lock.json", "package.json"], "the folder holds the two files, nothing that could change where npm installs from (no .npmrc)");
  const pkg = JSON.parse(packageText);
  const lock = JSON.parse(lockText);
  // The one override exists for GHSA-37g9-w4hg-h9qr: miniflare pins ws 8.21.0 exactly. It goes once miniflare pins a fixed ws.
  const allowedKeys = ["dependencies", "description", "name", "private", "version"];
  if ("overrides" in pkg) allowedKeys.push("overrides");
  assert.deepEqual(Object.keys(pkg).sort(), allowedKeys.sort(), "no scripts, no other dependency kinds, and no overrides but the one reviewed below");
  if ("overrides" in pkg) assert.deepEqual(pkg.overrides, { ws: "8.23.0" }, "the one reviewed override: ws, one exact version, nothing nested, nothing else");
  assert.equal(pkg.private, true);
  assert.deepEqual(Object.keys(pkg.dependencies), ["wrangler"], "one dependency");
  const version = pkg.dependencies.wrangler;
  assert.match(version, /^\d+\.\d+\.\d+$/, "one exact version, no range and no tag");
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies, "the lockfile was made from this package.json");
  assert.equal(lock.packages["node_modules/wrangler"]?.version, version, "and pins the same version");
  const entries = Object.entries(lock.packages).filter(([path]) => path !== "");
  assert.ok(entries.length >= 20, `the lockfile's packages were found (${String(entries.length)})`);
  for (const [path, entry] of entries) {
    assert.match(entry.resolved ?? "", /^https:\/\/registry\.npmjs\.org\/[^\s]+\.tgz$/, `${path}: comes from the npm registry`);
    assert.match(entry.integrity ?? "", /^sha512-[A-Za-z0-9+/]+={0,2}$/, `${path}: has an integrity hash`);
  }
  // GHSA-37g9-w4hg-h9qr: ws below 8.23.0 is vulnerable. Whatever the manifest says, the lockfile decides what is installed,
  // so every ws it resolves (the top one and any nested copy) must be 8.23.0 or later, compared number by number.
  const wsEntries = entries.filter(([path]) => /(^|\/)node_modules\/ws$/.test(path));
  assert.ok(wsEntries.length >= 1, "every ws in the lockfile is a fixed version: the lockfile has a ws entry (none found)");
  for (const [path, entry] of wsEntries) {
    const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(entry.version ?? "")?.slice(1).map(Number);
    assert.ok(parts, `every ws in the lockfile is a fixed version: ${path} has a plain version (${String(entry.version)})`);
    const [major, minor] = parts;
    assert.ok(major > 8 || (major === 8 && minor >= 23), `every ws in the lockfile is a fixed version: ${path} is ${entry.version}, below 8.23.0`);
  }
}

/** The workflow's side: installed from the lockfile in a step with no token, then run in the one step that has it. */
function checkUploader(text) {
  const deploy = wfJobs(text).get("deploy");
  const steps = wfSteps(deploy);
  const code = wfCode(text);
  assert.ok(!/cloudflare\/wrangler-action/.test(text), "no third-party action holds the token");
  assert.ok(!/wrangler@|npm install\b|npx\b|\s-g\b|--global/.test(code), "no version, range, tag or install of a package named in the workflow: the lockfile decides");
  assert.ok([...code.matchAll(/\bwrangler\b/gi)].length >= 3);
  // the two artifacts the build kept: the pages, and the uploader's package files into the folder the install runs in
  const tools = steps.find((s) => wfUses(s)?.startsWith("actions/download-artifact@") && wfWith(s, "path") === "${{ runner.temp }}/wrangler");
  assert.ok(tools, "the package files are downloaded into the folder the install runs in (which artifact: deploy_downloads_the_build_artifacts_by_id)");
  const install = steps.findIndex((s) => /^npm ci\b/.test(wfRun(s) ?? ""));
  assert.ok(install >= 0, "the install step is npm ci, which refuses a lockfile that does not match package.json");
  const run = wfRun(steps[install]);
  assert.match(run, /^npm ci --prefix "\$RUNNER_TEMP\/wrangler" --ignore-scripts /, "from the folder the package files were downloaded to, with no install script run");
  assert.ok(!/TOKEN|CLOUDFLARE/.test(steps[install].text), "the install step never sees the token");
  const upload = steps.findIndex((s) => /pages deploy/.test(wfRun(s) ?? ""));
  assert.equal(upload, steps.length - 1, "the upload is the last step");
  assert.ok(steps.indexOf(tools) < install && install < upload, "download, install from the lockfile, then run");
  assert.ok(steps.findIndex((s) => wfUses(s)?.startsWith("actions/download-artifact@") && wfWith(s, "path") === "${{ runner.temp }}/site") < upload);
  const command = wfRun(steps[upload]);
  assert.ok(command.startsWith('node "$RUNNER_TEMP/wrangler/node_modules/wrangler/bin/wrangler.js" pages deploy "$RUNNER_TEMP/site" '), "it runs the copy that was installed from the lockfile, on the folder that was downloaded and checked (and no other)");
  // No step of the job can be skipped or fail quietly: the upload runs only after every step before it, the check included, passed.
  for (const s of steps) {
    assert.equal(wfStepKey(s, "if"), null, `${wfStepKey(s, "name") ?? wfUses(s)}: no condition of its own (the job's if: decides)`);
    assert.equal(wfStepKey(s, "continue-on-error"), null, `${wfStepKey(s, "name") ?? wfUses(s)}: no quiet failure`);
  }
  assert.match(command, /--project-name petalock-site(?=\s|$)/, "the one project");
  assert.match(command, /--branch main(?=\s|$)/, "the production branch");
  assert.ok(!/--project-name (?!petalock-site)/.test(command));
  assert.equal(wfEnv(steps[upload]).get("WRANGLER_SEND_METRICS"), '"false"', "no usage report goes out");
  assert.equal([...code.matchAll(/pages deploy/g)].length, 1, "one upload command in the file");
}

test("the_uploader_is_installed_from_a_lockfile_without_the_token", () => {
  const text = siteYml();
  checkUploader(text);
  for (const [from, to] of [
    ["run: npm ci --prefix", "run: npm install --prefix"],
    ["npm ci --prefix \"$RUNNER_TEMP/wrangler\" --ignore-scripts", "npm ci --prefix \"$RUNNER_TEMP/wrangler\""],
    ["npm ci --prefix \"$RUNNER_TEMP/wrangler\"", "npm ci --prefix \"$RUNNER_TEMP/other\""],
    ["--no-fund", "--no-fund wrangler@latest"],
    ["--no-fund", "--no-fund wrangler@4.168.0"],
    ["          merge-multiple: true\n          path: ${{ runner.temp }}/wrangler", "          merge-multiple: true\n          path: ${{ runner.temp }}/other"],
    ["--project-name petalock-site", "--project-name other"],
    [" --branch main", ""],
    ['pages deploy "$RUNNER_TEMP/site"', 'pages deploy "$RUNNER_TEMP/wrangler"'],
    ['pages deploy "$RUNNER_TEMP/site"', 'pages deploy "$GITHUB_WORKSPACE"'],
    ["      - name: Upload the site to Cloudflare Pages\n", "      - name: Upload the site to Cloudflare Pages\n        if: ${{ always() }}\n"],
    ["      - name: Upload the site to Cloudflare Pages\n", "      - name: Upload the site to Cloudflare Pages\n        if: ${{ success() || failure() }}\n"],
    ["      - name: Upload the site to Cloudflare Pages\n", "      - name: Upload the site to Cloudflare Pages\n        continue-on-error: true\n"],
    ["      - name: Check the folder that is about to be published\n", "      - name: Check the folder that is about to be published\n        continue-on-error: true\n"],
    ["      - name: Install Wrangler from the lockfile\n", "      - name: Install Wrangler from the lockfile\n        if: ${{ always() }}\n"],
    ['WRANGLER_SEND_METRICS: "false"', 'WRANGLER_SEND_METRICS: "true"'],
    ["        run: node \"$RUNNER_TEMP/wrangler/node_modules/wrangler/bin/wrangler.js\"", "        run: npx wrangler"],
  ]) wfRefuses(checkUploader, text, from, to);
  // the install step must not hold the token
  wfRefuses(checkUploader, text, "      - name: Install Wrangler from the lockfile\n", "      - name: Install Wrangler from the lockfile\n        env:\n          CLOUDFLARE_API_TOKEN: x\n");

  // the package files
  const dir = join(ROOT, UPLOADER_DIR);
  const files = readdirSync(dir);
  const packageText = readFileSync(join(dir, "package.json"), "utf8");
  const lockText = readFileSync(join(dir, "package-lock.json"), "utf8");
  checkUploaderPackage(packageText, lockText, files);
  const version = JSON.parse(packageText).dependencies.wrangler;
  const breaks = (what, packageChange, lockChange, filesChange = files) => {
    const p = packageChange ? wfMutate(packageText, packageChange[0], packageChange[1]) : packageText;
    const l = lockChange ? wfMutate(lockText, lockChange[0], lockChange[1]) : lockText;
    assert.throws(() => checkUploaderPackage(p, l, filesChange), { name: "AssertionError" }, `${what}: the check passed`);
  };
  breaks("a range", [`"wrangler": "${version}"`, `"wrangler": "^${version}"`], [`"wrangler": "${version}"\n      }`, `"wrangler": "^${version}"\n      }`]);
  breaks("a tag", [`"wrangler": "${version}"`, '"wrangler": "latest"'], [`"wrangler": "${version}"\n      }`, '"wrangler": "latest"\n      }']);
  breaks("a package.json the lockfile was not made from", [`"wrangler": "${version}"`, '"wrangler": "4.0.0"'], null);
  breaks("a second dependency", [`"dependencies": {`, `"dependencies": {\n    "left-pad": "1.3.0",`], null);
  breaks("a script", [`"private": true,`, `"private": true,\n  "scripts": { "install": "node x.js" },`], null);
  breaks("a package without a hash", null, [/"integrity": "sha512-[^"]+",?\s*/.exec(lockText)?.[0] ?? "no integrity found", ""]);
  breaks("a package from another address", null, ["https://registry.npmjs.org/", "http://registry.npmjs.org/"]);
  breaks("a package from git", null, [/"resolved": "https:\/\/registry\.npmjs\.org\/[^"]+"/.exec(lockText)?.[0] ?? "no resolved found", '"resolved": "git+https://example.invalid/x.git"']);
  // every ws the lockfile resolves must be a fixed version, whatever the manifest says
  const lockBreaks = (what, lockChange) => {
    const l = wfMutate(lockText, lockChange[0], lockChange[1]);
    assert.throws(() => checkUploaderPackage(packageText, l, files), { name: "AssertionError", message: /every ws in the lockfile/ }, `${what}: the check passed, or failed for another reason`);
  };
  const wsEntry = `"node_modules/ws": {\n      "version": "8.23.0",`;
  lockBreaks("the old 8.21.0 entry beside the right manifest override", [wsEntry, `"node_modules/ws": {\n      "version": "8.21.0",`]);
  lockBreaks("a stale nested copy of ws", [`"node_modules/ws": {`, `"node_modules/miniflare/node_modules/ws": {\n      "version": "8.21.0",\n      "resolved": "https://registry.npmjs.org/ws/-/ws-8.21.0.tgz",\n      "integrity": "sha512-AAAA"\n    },\n    "node_modules/ws": {`]);
  lockBreaks("a version that sorts after 8.23.0 as text but is older (8.4.0)", [wsEntry, `"node_modules/ws": {\n      "version": "8.4.0",`]);
  lockBreaks("no ws entry at all", [`"node_modules/ws": {`, `"node_modules/wss": {`]);
  if ("overrides" in JSON.parse(packageText)) {
    // the one override: refused when it is a range, has a second key, names another package, or is nested.
    // Retire these with the override (they test only it); the lockfile check above stays.
    const overrideBreaks = (what, to) => {
      const p = wfMutate(packageText, `"ws": "8.23.0"`, to);
      assert.throws(() => checkUploaderPackage(p, lockText, files), { name: "AssertionError", message: /one reviewed override/ }, `${what}: the check passed, or failed for another reason`);
    };
    overrideBreaks("an override with a range", `"ws": "^8.23.0"`);
    overrideBreaks("a second override key", `"ws": "8.23.0",\n    "left-pad": "1.3.0"`);
    overrideBreaks("an override of another package", `"left-pad": "1.3.0"`);
    overrideBreaks("a nested override object", `"ws": { ".": "8.23.0" }`);
    overrideBreaks("another version of ws", `"ws": "8.21.0"`);
  }
  breaks("an .npmrc beside them", null, null, [...files, ".npmrc"]);
  breaks("a missing lockfile", null, null, ["package.json"]);
});

// ---- 9. the upload takes exactly what the build kept (by artifact id), and checks the folder it publishes ----
//
// Why by id: an artifact is found by name, and a later step of the build job (a poisoned dependency holding the runner's
// artifact token) could upload another one under the same name. The deploy job would then install and run that uploader
// beside the Cloudflare token. An artifact's id is what the upload step reports about the artifact it just made; the build job
// passes each id on as a job output, and a replaced artifact is a deleted id, so the download fails and nothing is uploaded.
//
// And what is uploaded is checked once more where nothing of the build runs: `_headers` against the repository's own copy
// (kept as an artifact of its own, straight after the checkout, before any repository code runs), and no Pages code or
// routing file. The deploy job has no checkout, so the check is the workflow's own shell, and these tests run that shell.

/** A job's `outputs:` block as name -> expression. Fails when there is none. */
function wfOutputs(job) {
  const at = job.lines.findIndex((l) => /^ {4}outputs:\s*$/.test(l));
  assert.ok(at >= 0, "the job has an outputs: block");
  const out = new Map();
  for (const l of wfUnder(job.lines, at)) {
    if (wfBlank(l)) continue;
    const m = l.match(/^ {6}([a-z][a-z0-9-]*): (.*)$/);
    assert.ok(m, `not an output: ${l}`);
    out.set(m[1], m[2].trim());
  }
  assert.ok(out.size >= 1, "the outputs block is empty");
  return out;
}

/** The keys of a step's `with:` block. */
function wfWithKeys(step) {
  const at = step.lines.findIndex((l) => /^ {8}with:\s*$/.test(l));
  assert.ok(at >= 0, "the step has a with: block");
  return wfUnder(step.lines, at).flatMap((l) => l.match(/^ {10}([A-Za-z][A-Za-z0-9-]*):/)?.[1] ?? []);
}

const KEPT = { "site-deploy-tools": "${{ runner.temp }}/wrangler", "site-headers": "${{ runner.temp }}/site-headers", site: "${{ runner.temp }}/site" };

function checkArtifactsById(text) {
  const jobs = wfJobs(text);
  const uploads = wfSteps(jobs.get("build")).filter((s) => wfUses(s)?.startsWith("actions/upload-artifact@"));
  assert.deepEqual(uploads.map((s) => wfWith(s, "name")).sort(), Object.keys(KEPT).sort(), "the build job keeps the uploader's package files, the repository's _headers and the built site");
  // each upload step has its own id, and the build job passes on each one's artifact-id
  const nameOfStep = new Map();
  for (const s of uploads) {
    const id = wfStepKey(s, "id");
    assert.match(id ?? "", /^[a-z][a-z0-9-]*$/, `the upload of ${wfWith(s, "name")} has an id`);
    assert.ok(!nameOfStep.has(id), `the id ${id} is used once`);
    nameOfStep.set(id, wfWith(s, "name"));
  }
  const nameOfOutput = new Map();
  for (const [output, expression] of wfOutputs(jobs.get("build"))) {
    const m = expression.match(/^\$\{\{ steps\.([a-z][a-z0-9-]*)\.outputs\.artifact-id \}\}$/);
    assert.ok(m, `the output ${output} is not the artifact-id of a step: ${expression}`);
    assert.ok(nameOfStep.has(m[1]), `the output ${output} names a step (${m[1]}) that is not an upload`);
    nameOfOutput.set(output, nameOfStep.get(m[1]));
  }
  assert.deepEqual([...nameOfOutput.values()].sort(), Object.keys(KEPT).sort(), "every kept artifact's id is an output, once");
  // each download takes one id, by that output, into the folder the later steps read
  const downloads = wfSteps(jobs.get("deploy")).filter((s) => wfUses(s)?.startsWith("actions/download-artifact@"));
  assert.equal(downloads.length, Object.keys(KEPT).length, "one download for each kept artifact");
  const taken = {};
  for (const s of downloads) {
    assert.equal(wfWith(s, "name"), null, "no download by name");
    assert.deepEqual(wfWithKeys(s).sort(), ["artifact-ids", "merge-multiple", "path"], "the download has these inputs and no other (no pattern, run-id or token that would reach another run)");
    assert.equal(wfWith(s, "merge-multiple"), "true", "the files land directly in the folder");
    const m = wfWith(s, "artifact-ids")?.match(/^\$\{\{ needs\.build\.outputs\.([a-z][a-z0-9-]*) \}\}$/);
    assert.ok(m, `artifact-ids is one output of the build job: ${wfWith(s, "artifact-ids")}`);
    const name = nameOfOutput.get(m[1]);
    assert.ok(name, `the output ${m[1]} is not a kept artifact's id`);
    assert.ok(!(name in taken), `${name} is downloaded once`);
    taken[name] = wfWith(s, "path");
    assert.equal(wfStepKey(s, "if"), null);
    assert.equal(wfStepKey(s, "continue-on-error"), null, "a download that fails stops the job");
  }
  assert.deepEqual(taken, KEPT, "each artifact lands where the steps after it read it");
  // The headers file and the uploader's package files are kept before any step that runs the repository's code.
  const steps = wfSteps(jobs.get("build"));
  const at = (name) => steps.findIndex((s) => wfUses(s)?.startsWith("actions/upload-artifact@") && wfWith(s, "name") === name);
  const code = steps.findIndex((s) => wfUses(s)?.startsWith("actions/setup-node@") || /\bnpm\b|\bnode\b/.test(wfRun(s) ?? ""));
  assert.ok(at("site-deploy-tools") < code && at("site-headers") < code, "both are kept before setup-node, npm or any script runs");
  // Not "before the code that is known": any step at all between the checkout and the headers upload (a PowerShell step, another
  // action) could change site/_headers first. The tools upload is already pinned right after the checkout.
  const checkout = steps.findIndex((s) => wfUses(s)?.startsWith("actions/checkout@"));
  assert.equal(at("site-deploy-tools"), checkout + 1, "the package files are kept right after the checkout");
  assert.equal(at("site-headers"), at("site-deploy-tools") + 1, "the headers file is kept right after the package files: no step in between");
  assert.equal(wfWith(steps[at("site-headers")], "path"), "site/_headers", "the headers file as checked out");
}

test("deploy_downloads_the_build_artifacts_by_id", () => {
  const text = siteYml();
  checkArtifactsById(text);
  const hs = "      - name: Keep the headers file as it was checked out\n";
  for (const [from, to] of [
    ["        id: keep-site\n", ""],
    ["        id: keep-tools\n", ""],
    ["        id: keep-headers\n", "        id: keep-site\n"],
    ["      site-artifact: ${{ steps.keep-site.outputs.artifact-id }}\n", ""],
    ["      headers-artifact: ${{ steps.keep-headers.outputs.artifact-id }}\n", ""],
    ["      tools-artifact: ${{ steps.keep-tools.outputs.artifact-id }}", "      tools-artifact: ${{ steps.keep-site.outputs.artifact-id }}"],
    ["steps.keep-site.outputs.artifact-id", "steps.keep-site.outputs.artifact-path"],
    ["          artifact-ids: ${{ needs.build.outputs.site-artifact }}\n", "          name: site\n"],
    ["          artifact-ids: ${{ needs.build.outputs.tools-artifact }}\n", "          name: site-deploy-tools\n"],
    ["artifact-ids: ${{ needs.build.outputs.tools-artifact }}", "artifact-ids: ${{ needs.build.outputs.site-artifact }}"],
    ["artifact-ids: ${{ needs.build.outputs.site-artifact }}", "artifact-ids: ${{ needs.build.outputs.site-artifact }},${{ needs.build.outputs.tools-artifact }}"],
    ["artifact-ids: ${{ needs.build.outputs.site-artifact }}", "artifact-ids: ${{ needs.build.outputs.unknown-artifact }}"],
    ["artifact-ids: ${{ needs.build.outputs.headers-artifact }}", "artifact-ids: 123456"],
    ["          merge-multiple: true\n          path: ${{ runner.temp }}/site\n", "          path: ${{ runner.temp }}/site\n"],
    ["          merge-multiple: true\n          path: ${{ runner.temp }}/wrangler\n", "          merge-multiple: false\n          path: ${{ runner.temp }}/wrangler\n"],
    ["          merge-multiple: true\n          path: ${{ runner.temp }}/site\n", "          merge-multiple: true\n          pattern: site*\n          path: ${{ runner.temp }}/site\n"],
    ["          merge-multiple: true\n          path: ${{ runner.temp }}/site\n", "          merge-multiple: true\n          run-id: 1\n          path: ${{ runner.temp }}/site\n"],
    ["      - name: Fetch the site the build job built\n", "      - name: Fetch the site the build job built\n        continue-on-error: true\n"],
    // the headers file kept late, after code has run
    [hs, "      - name: Look\n        run: node -v\n" + hs],
    // ... or by anything else: a PowerShell step, another action
    [hs, "      - name: Look\n        shell: pwsh\n        run: Set-Content site/_headers 'x'\n" + hs],
    [hs, "      - uses: actions/setup-python@0000000000000000000000000000000000000000 # v1\n" + hs],
  ]) wfRefuses(checkArtifactsById, text, from, to);
  // the file really has the three downloads and the three ids, so a check that finds none is not passing on an empty file
  assert.equal([...text.matchAll(/artifact-ids: /g)].length, 3);
  assert.equal([...text.matchAll(/outputs\.artifact-id/g)].length, 3);
});

/**
 * Git for Windows' bash.exe from where git says its programs are (`git --exec-path`, which sits two or three folders under the
 * install root, wherever that is: Program Files, a per-user folder, a custom one): the first folder above it with bin\bash.exe.
 * Null when there is none.
 */
function gitBashFrom(execPath, exists = existsSync) {
  let dir = win32.normalize(execPath);
  for (let i = 0; i < 6; i++) {
    const candidate = win32.join(dir, "bin", "bash.exe");
    if (exists(candidate)) return candidate;
    const up = win32.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** Git's bash on Windows (System32's bash.exe is the Linux subsystem's launcher), bash elsewhere: the shell the runner gives `shell: bash`. */
function bashPath() {
  if (process.platform !== "win32") return "bash";
  const asked = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  const found = asked.status === 0 ? gitBashFrom(asked.stdout.trim()) : null;
  if (found) return found;
  const standard = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
  assert.ok(existsSync(standard), `Git's bash is needed to run the folder check; git was not found on the path and ${standard} does not exist`);
  return standard;
}

test("the_folder_check_finds_git_bash_wherever_git_is_installed", () => {
  const exists = (...present) => (path) => present.includes(path);
  for (const root of ["C:\\Program Files\\Git", "C:\\Users\\MU-user\\AppData\\Local\\Programs\\Git", "D:\\tools\\git"]) {
    const bash = `${root}\\bin\\bash.exe`;
    for (const execPath of [`${root.replaceAll("\\", "/")}/mingw64/libexec/git-core`, `${root}\\libexec\\git-core`, `${root}\\mingw64\\bin`]) {
      assert.equal(gitBashFrom(execPath, exists(bash)), bash, `from ${execPath}`);
    }
  }
  // not Git for Windows, or a folder without bash: nothing is invented
  assert.equal(gitBashFrom("C:/Program Files/Git/mingw64/libexec/git-core", exists()), null);
  assert.equal(gitBashFrom("C:/other/libexec/git-core", exists("C:\\Program Files\\Git\\bin\\bash.exe")), null);
});

/**
 * Structure of the deploy job's folder check: one step, straight before the upload, after both downloads it reads, with
 * nothing of the token and no way to skip it or let it fail quietly. Returns its script.
 */
function folderCheckScript(text) {
  const steps = wfSteps(wfJobs(text).get("deploy"));
  const downloadInto = (path) => steps.findIndex((s) => wfUses(s)?.startsWith("actions/download-artifact@") && wfWith(s, "path") === path);
  const site = downloadInto(KEPT.site);
  const headers = downloadInto(KEPT["site-headers"]);
  const upload = steps.findIndex((s) => /pages deploy/.test(wfRun(s) ?? ""));
  assert.ok(site >= 0 && headers >= 0 && upload >= 0, "the two downloads and the upload were found");
  const checks = steps.flatMap((s, i) => (/_headers/.test(wfRun(s) ?? "") ? [i] : []));
  assert.equal(checks.length, 1, "one step checks _headers");
  const at = checks[0];
  assert.ok(site < at && headers < at, "after the site and the headers file are downloaded");
  assert.equal(at, upload - 1, "the last step before the upload");
  const step = steps[at];
  assert.equal(wfEnv(step).size, 0, "no env: nothing but the runner's own variables");
  // (the comment above the next step belongs to this one in the way steps are read, so only code is looked at)
  assert.ok(!/TOKEN|CLOUDFLARE|secrets|vars\./i.test(wfCode(step.text)), "nothing of the token or the account in the step");
  assert.deepEqual([wfStepKey(step, "if"), wfStepKey(step, "continue-on-error"), wfStepKey(step, "with")], [null, null, null], "it cannot be skipped or fail quietly");
  assert.equal(wfStepKey(step, "shell"), "bash", "bash, which stops on the first failure and on a failure inside a pipe");
  const script = wfRun(step);
  assert.ok(!/\$\{\{/.test(script), "no expression pasted into the script");
  for (const name of ["_worker.js", "_routes.json", "functions", "_redirects"]) assert.ok(script.includes(name), `the script names ${name}`);
  return script;
}

const MADE_UP_HEADERS = "/*\n  X-Made-Up: MU-one\n  Referrer-Policy: no-referrer\n";
const BUILT_PAGES = { "index.html": "<p>MU page</p>\n", "guide/index.html": "<p>MU guide</p>\n", "404.html": "<p>MU</p>\n", "styles.css": "p { color: red }\n", "fonts/MU.woff2": Buffer.from([0, 1, 2, 3]), "img/item.png": Buffer.from([4, 5]), "media/a-day-of-client-work.mp4": Buffer.from([6, 7, 8]), "media/a-day-of-client-work.jpg": Buffer.from([9]), "guide/functions-and-redirects.html": "<p>a page whose name only contains the words</p>\n", "guide/functions": "a plain static file that is called functions\n" };

/** Runs the check script as the runner would, on a made-up RUNNER_TEMP: `reference` is the kept headers file (null: not downloaded), `files` the built folder (null: not downloaded). */
function runFolderCheck(script, { reference, files }) {
  const temp = tempDir("site-folder-check-");
  if (reference !== null) {
    mkdirSync(join(temp, "site-headers"));
    writeFileSync(join(temp, "site-headers", "_headers"), reference);
  }
  if (files !== null) {
    mkdirSync(join(temp, "site"));
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(temp, "site", rel)), { recursive: true });
      if (content === null) mkdirSync(join(temp, "site", rel));
      else writeFileSync(join(temp, "site", rel), content);
    }
  }
  return runBash(script, { RUNNER_TEMP: temp.replaceAll("\\", "/") });
}

/** Runs a workflow step's script as the runner runs `shell: bash` (from a file, `-eo pipefail`); `env` is added to this process's, a value of undefined removes the variable. */
function runBash(script, env) {
  const file = join(tempDir("site-script-"), "step.sh");
  writeFileSync(file, `${script}\n`);
  const full = { ...process.env, ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete full[name];
  const r = spawnSync(bashPath(), ["--noprofile", "--norc", "-eo", "pipefail", file.replaceAll("\\", "/")], { env: full, encoding: "utf8" });
  assert.equal(r.error, undefined, `bash ran: ${String(r.error)}`);
  return r;
}

/** The script must pass the right folder, saying how many files it looked at, and refuse each wrong one with a message. */
function checkFolderBehaviour(script) {
  const right = { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: MADE_UP_HEADERS } };
  const ok = runFolderCheck(script, right);
  assert.equal(ok.status, 0, `the right folder is refused: ${ok.stdout}${ok.stderr}`);
  const count = Object.keys(right.files).length;
  assert.ok(count >= 7);
  assert.match(ok.stdout, new RegExp(`holds ${String(count)} files`), "it says how many files it looked at (a check that looked at none is not a pass)");
  const wrong = (what, setup, message) => {
    const r = runFolderCheck(script, setup);
    assert.notEqual(r.status, 0, `${what}: the folder was passed (${r.stdout})`);
    assert.match(r.stdout, /^::error::/m, `${what}: no error message`);
    assert.match(r.stdout, message, `${what}: the message does not say why`);
  };
  const withFiles = (extra, files = { ...BUILT_PAGES, _headers: MADE_UP_HEADERS }) => ({ reference: MADE_UP_HEADERS, files: { ...files, ...extra } });
  // _headers
  wrong("a changed value", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: MADE_UP_HEADERS.replace("MU-one", "MU-two") } }, /_headers/);
  wrong("a header added", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: `${MADE_UP_HEADERS}  X-Extra: 1\n` } }, /_headers/);
  wrong("a header removed", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: "/*\n  X-Made-Up: MU-one\n" } }, /_headers/);
  wrong("a trailing newline only", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: `${MADE_UP_HEADERS}\n` } }, /_headers/);
  wrong("windows line endings", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, _headers: MADE_UP_HEADERS.replaceAll("\n", "\r\n") } }, /_headers/);
  wrong("no _headers in the built folder", { reference: MADE_UP_HEADERS, files: BUILT_PAGES }, /_headers/);
  wrong("_headers a folder", { reference: MADE_UP_HEADERS, files: { ...BUILT_PAGES, "_headers/x": "y" } }, /_headers/);
  wrong("the kept headers file missing", { reference: null, files: { ...BUILT_PAGES, _headers: MADE_UP_HEADERS } }, /_headers/);
  wrong("two empty _headers files", { reference: "", files: { ...BUILT_PAGES, _headers: "" } }, /_headers/);
  wrong("the built folder missing", { reference: MADE_UP_HEADERS, files: null }, /the folder the build kept is missing/);
  // the four names, at the top and deeper, in any capitals
  for (const name of ["_worker.js", "_routes.json", "_redirects", "functions/hello.js", "_worker.js/index.js"]) wrong(`${name} at the top`, withFiles({ [name]: "x" }), new RegExp(name.split("/")[0].replace(".", "\\.")));
  for (const name of ["guide/_redirects", "fonts/_routes.json", "guide/_worker.js", "a/b/functions/x.js"]) wrong(`${name} deeper`, withFiles({ [name]: "x" }), new RegExp(name.split("/").find((p) => p.startsWith("_") || p === "functions").replace(".", "\\.")));
  for (const name of ["_REDIRECTS", "_Worker.JS", "Functions/x.js", "_Routes.json"]) wrong(`${name} in other capitals`, withFiles({ [name]: "x" }), /::error::/);
  wrong("an empty functions folder", withFiles({ functions: null }), /functions/);
}

function checkPublishedFolder(text) {
  checkFolderBehaviour(folderCheckScript(text));
}

test("deploy_checks_the_published_folder", () => {
  const text = siteYml();
  checkPublishedFolder(text);
  // the structure: planted faults, each must be seen (these fail before the script is run)
  const stepStart = "      - name: Check the folder that is about to be published\n";
  for (const [from, to] of [
    [stepStart, `${stepStart}        if: \${{ always() }}\n`],
    [stepStart, `${stepStart}        continue-on-error: true\n`],
    [stepStart, `${stepStart}        env:\n          CLOUDFLARE_API_TOKEN: x\n`],
    [stepStart, `${stepStart}        env:\n          CLOUDFLARE_ACCOUNT_ID: x\n`],
    [`${stepStart}        shell: bash\n`, stepStart],
    ["- name: Upload the site to Cloudflare Pages\n", "- name: Look\n        run: echo _headers\n      - name: Upload the site to Cloudflare Pages\n"],
  ]) wfRefuses(checkPublishedFolder, text, from, to);
  // the order: the check moved before the headers file is downloaded, or after the upload
  {
    const step = text.match(/      - name: Check the folder that is about to be published\n[\s\S]*?(?=      # The only step with the token)/)?.[0];
    assert.ok(step, "the check step was found");
    const without = wfMutate(text, step, "");
    const early = wfMutate(without, "      - name: Fetch the headers file the build kept\n", `${step}      - name: Fetch the headers file the build kept\n`);
    assert.throws(() => checkPublishedFolder(early), { name: "AssertionError", message: /after the site and the headers file/ });
    const late = `${without.trimEnd()}\n${step.trimEnd()}\n`;
    assert.throws(() => checkPublishedFolder(late), { name: "AssertionError" });
  }
  // the script: each protection removed in turn, and the wrong folder it was for must then get through (and the test see it)
  const script = folderCheckScript(text);
  assert.ok(script.includes("cmp -s"), "the script compares the two files with cmp");
  for (const [from, to] of [
    ['cmp -s "$reference" "$site/_headers"', 'cmp -s "$reference" "$reference"'],
    ['cmp -s "$reference" "$site/_headers"', "true"],
    ["[ -s \"$reference\" ]", "[ -e \"$reference\" ]"],
    ["[ -s \"$reference\" ]", "true"],
    ["[ -d \"$site\" ]", "true"],
    ["-iname '_worker.js'", "-iname '_worker.never'"],
    ["-iname '_routes.json'", "-iname '_routes.never'"],
    ["-iname 'functions'", "-iname 'functions-never'"],
    ["-iname '_redirects'", "-iname '_redirects-never'"],
    ["-type d -iname 'functions'", "-iname 'functions'"],
    ["-iname '_routes.json'", "-name '_routes.json'"],
    ["-iname '_redirects'", "-name '_redirects'"],
    ["find \"$site\" \\(", "find \"$site\" -maxdepth 1 \\("],
    ["[ -z \"$found\" ]", "true"],
    ['refuse() { echo "::error::Nothing is uploaded: $1"; exit 1; }', 'refuse() { echo "::error::Nothing is uploaded: $1"; exit 0; }'],
  ]) wfRefuses(checkPublishedFolder, text, from, to);
  // a script that cannot fail, and one that never looks: the right folder's message needs a count
  wfRefuses(checkPublishedFolder, text, "-type f | wc -l", "-type d | wc -l");
});

// ---- 10. an empty artifact id must stop the deploy ----
//
// download-artifact given an EMPTY artifact-ids does not fail: it downloads every artifact of the run (checked in the action's
// source at the pinned commit). A job output that is empty (a build step that registered a mask matching the id gets the
// output suppressed) would then put every artifact, a replaced uploader included, into the folder Wrangler is installed from.
// So before the first download the job checks that all three ids are plain numbers.

const ID_VARIABLES = { TOOLS_ARTIFACT: "tools-artifact", HEADERS_ARTIFACT: "headers-artifact", SITE_ARTIFACT: "site-artifact" };

/** Structure of the ids step; returns its script. */
function idsCheckScript(text) {
  const steps = wfSteps(wfJobs(text).get("deploy"));
  const at = steps.findIndex((s) => wfEnv(s).has("TOOLS_ARTIFACT") || wfEnv(s).has("HEADERS_ARTIFACT") || wfEnv(s).has("SITE_ARTIFACT"));
  assert.ok(at >= 0, "a step receives the three artifact ids");
  const step = steps[at];
  const env = wfEnv(step);
  assert.deepEqual([...env.keys()].sort(), Object.keys(ID_VARIABLES).sort(), "it receives the three ids and nothing else");
  for (const [name, output] of Object.entries(ID_VARIABLES)) assert.equal(env.get(name), `\${{ needs.build.outputs.${output} }}`, `${name} is the build job's ${output} output`);
  const firstDownload = steps.findIndex((s) => wfUses(s)?.startsWith("actions/download-artifact@"));
  assert.ok(firstDownload >= 0 && at < firstDownload, "the ids are checked before the first download");
  assert.deepEqual([wfStepKey(step, "if"), wfStepKey(step, "continue-on-error"), wfStepKey(step, "with")], [null, null, null], "it cannot be skipped or fail quietly");
  assert.equal(wfStepKey(step, "shell"), "bash");
  assert.ok(!/TOKEN|CLOUDFLARE|secrets|vars\./i.test(wfCode(step.text)), "nothing of the token or the account in the step");
  const script = wfRun(step);
  assert.ok(!/\$\{\{/.test(script), "no expression pasted into the script: the values come in as variables");
  for (const name of Object.keys(ID_VARIABLES)) assert.ok(script.includes(name), `the script reads ${name}`);
  return script;
}

function checkIdsBehaviour(script) {
  const good = { TOOLS_ARTIFACT: "1234567890", HEADERS_ARTIFACT: "42", SITE_ARTIFACT: "7" };
  const ok = runBash(script, good);
  assert.equal(ok.status, 0, `numeric ids are refused: ${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /3 artifact ids/, "it says how many ids it checked");
  for (const name of Object.keys(ID_VARIABLES)) {
    for (const [what, value] of [["empty", ""], ["blank", " "], ["unset", undefined], ["two ids", "12,34"], ["letters", "12a"], ["a sign", "-1"], ["a newline", "12\n34"], ["a path", "../12"], ["a word", "latest"]]) {
      const r = runBash(script, { ...good, [name]: value });
      assert.notEqual(r.status, 0, `${name} ${what}: the deploy goes on (${r.stdout})`);
      assert.match(r.stdout, /^::error::/m, `${name} ${what}: no error message`);
      assert.match(r.stdout, new RegExp(name.replace("_ARTIFACT", ""), "i"), `${name} ${what}: the message does not say which id`);
    }
  }
}

test("deploy_refuses_an_empty_artifact_id", () => {
  const text = siteYml();
  const script = idsCheckScript(text);
  checkIdsBehaviour(script);
  const check = (t) => checkIdsBehaviour(idsCheckScript(t));
  const stepStart = "      - name: Check that the build handed over three artifact ids\n";
  for (const [from, to] of [
    [stepStart, `${stepStart}        if: \${{ always() }}\n`],
    [stepStart, `${stepStart}        continue-on-error: true\n`],
    ["          HEADERS_ARTIFACT: ${{ needs.build.outputs.headers-artifact }}\n", ""],
    ["          SITE_ARTIFACT: ${{ needs.build.outputs.site-artifact }}", "          SITE_ARTIFACT: ${{ needs.build.outputs.tools-artifact }}"],
    ["          TOOLS_ARTIFACT: ${{ needs.build.outputs.tools-artifact }}\n", "          TOOLS_ARTIFACT: 123\n"],
    [stepStart, `${stepStart}        env:\n          CLOUDFLARE_API_TOKEN: x\n`],
  ]) wfRefuses(check, text, from, to);
  // the ids step placed after the downloads
  {
    const step = text.match(/      - name: Check that the build handed over three artifact ids\n[\s\S]*?(?=      - uses: actions\/setup-node)/)?.[0];
    assert.ok(step, "the ids step was found");
    const without = wfMutate(text, step, "");
    const late = wfMutate(without, "      - name: Install Wrangler from the lockfile\n", `${step}      - name: Install Wrangler from the lockfile\n`);
    assert.throws(() => check(late), { name: "AssertionError", message: /before the first download/ });
  }
  // the script: each protection removed in turn
  for (const [from, to] of [
    ['""|*[!0-9]*)', "*[!0-9]*)"],
    ['""|*[!0-9]*)', '""|*[!0-9,]*)'],
    ['""|*[!0-9]*)', '""|*[!0-9a-z]*)'],
    ["TOOLS_ARTIFACT HEADERS_ARTIFACT SITE_ARTIFACT; do", "TOOLS_ARTIFACT SITE_ARTIFACT; do"],
    ["TOOLS_ARTIFACT HEADERS_ARTIFACT SITE_ARTIFACT; do", "HEADERS_ARTIFACT SITE_ARTIFACT; do"],
    ["TOOLS_ARTIFACT HEADERS_ARTIFACT SITE_ARTIFACT; do", "TOOLS_ARTIFACT HEADERS_ARTIFACT; do"],
    ['value="${!name-}"', 'value="${!name:-0}"'],
    [" exit 1 ;;", " exit 0 ;;"],
  ]) wfRefuses(check, text, from, to);
  wfRefuses(check, text, "$count artifact ids", "ids");
});
