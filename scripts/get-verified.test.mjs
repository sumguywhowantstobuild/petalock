// Plan 5, Task 13n: the scan job's tool downloads try again when GitHub's download fails ("Error 618 jwt:expired" twice on
// 2026-12-01, before any scan ran), and every copy is still checked against its pinned SHA-256 before anything uses it.
// `scripts/get-verified.ps1` is run here against a local server that fails on purpose. PowerShell 7 is used where it is
// installed (as on the CI runner), Windows PowerShell 5.1 otherwise; with neither, the test fails, since the scan job
// always has one.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "get-verified.ps1");
const BODY = Buffer.from("MU-tool-bytes-for-the-download-test");
const SHA = createHash("sha256").update(BODY).digest("hex");

/** PowerShell 7 if it runs, else Windows PowerShell; undefined when neither does. Found once. */
const PROBE = ["-NoProfile", "-NonInteractive", "-Command", "exit 0"];
const POWERSHELL =
  spawnSync("pwsh", PROBE, { stdio: "ignore" }).status === 0
    ? "pwsh"
    : spawnSync("powershell.exe", PROBE, { stdio: "ignore" }).status === 0
      ? "powershell.exe"
      : undefined;

let server;
let base;
const hits = new Map();
let folder;

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "get-verified-"));
  server = createServer((req, res) => {
    const n = (hits.get(req.url) ?? 0) + 1;
    hits.set(req.url, n);
    // fails twice, as GitHub's storage did, then serves the file
    if (req.url === "/flaky" && n <= 2) {
      res.writeHead(403, { "content-type": "text/plain" }).end("Error 618 jwt:expired");
      return;
    }
    if (req.url === "/down") {
      res.writeHead(503).end("down");
      return;
    }
    // promises the whole file, sends half of it, then drops the connection: a download cut off part way
    if (req.url === "/cut") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(BODY.length) });
      res.write(BODY.subarray(0, BODY.length / 2), () => res.socket.destroy());
      return;
    }
    res.writeHead(200, { "content-type": "application/octet-stream" }).end(BODY);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${String(server.address().port)}`;
});

after(() => {
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

/** Runs the script; resolves with its exit code and output. Async, so the server above keeps answering meanwhile. */
function run(url, sha, path, tries = 3) {
  assert.ok(POWERSHELL, "no PowerShell to run the script with");
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Url", url, "-Sha256", sha, "-Path", path, "-Tries", String(tries), "-DelaySeconds", "0"]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("a_download_that_fails_twice_then_works_is_kept", async () => {
  const path = join(folder, "flaky.bin");
  const { code, out } = await run(`${base}/flaky`, SHA, path);
  assert.equal(code, 0, out);
  assert.equal(hits.get("/flaky"), 3, "two failures, then the third try");
  assert.deepEqual(readFileSync(path), BODY);
  assert.match(out, /try 1 of 3 failed/);
});

test("a_download_that_always_fails_stops_after_its_tries_and_names_the_address", async () => {
  const path = join(folder, "down.bin");
  const { code, out } = await run(`${base}/down`, SHA, path);
  assert.notEqual(code, 0);
  assert.equal(hits.get("/down"), 3, "exactly three tries");
  assert.match(out, /download failed after 3 tries/);
  assert.ok(out.includes(`${base}/down`), out);
  assert.equal(existsSync(path), false, "nothing left behind");
});

test("a_download_cut_off_part_way_leaves_no_partial_file", async () => {
  const path = join(folder, "cut.bin");
  const { code, out } = await run(`${base}/cut`, SHA, path, 2);
  assert.notEqual(code, 0, out);
  // PowerShell 7 (the CI step's) reports the cut as a failed download, so it is tried again and the half file from each
  // try is deleted by the failure branch; this is the case that proves that clean-up. Windows PowerShell 5.1 keeps the
  // half file as if whole (seen 2026-12-01), and the fingerprint then refuses and deletes it.
  if (POWERSHELL === "pwsh") {
    assert.equal(hits.get("/cut"), 2, "cut off on both tries");
    assert.match(out, /download failed after 2 tries/);
  } else {
    assert.equal(hits.get("/cut"), 1, "5.1 kept the half file, so the fingerprint refused it at once");
    assert.match(out, /SHA-256 mismatch/);
  }
  assert.equal(existsSync(path), false, "the partial file was deleted");
});

test("a_wrong_fingerprint_fails_at_once_and_leaves_no_file", async () => {
  const path = join(folder, "wrong.bin");
  const { code, out } = await run(`${base}/wrong`, "0".repeat(64), path);
  assert.notEqual(code, 0);
  assert.equal(hits.get("/wrong"), 1, "a mismatch is not retried");
  assert.match(out, /SHA-256 mismatch/);
  assert.equal(existsSync(path), false, "the unverified copy was deleted");
});

test("a_right_fingerprint_in_capitals_is_accepted", async () => {
  // the workflow pins lowercase hashes and Get-FileHash prints capitals; the comparison ignores case
  const path = join(folder, "caps.bin");
  const { code, out } = await run(`${base}/caps`, SHA.toUpperCase(), path);
  assert.equal(code, 0, out);
  assert.deepEqual(readFileSync(path), BODY);
});

test("the_scan_step_downloads_only_through_the_script", () => {
  const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  const start = ci.indexOf("- name: Install gitleaks and osv-scanner (SHA-256 checked)");
  assert.ok(start > 0, "the scan's download step is there");
  const end = ci.indexOf("- name:", start + 10);
  const step = ci.slice(start, end);
  assert.equal(step.match(/scripts\/get-verified\.ps1/g)?.length, 2, "both tools go through the script");
  assert.equal(/Invoke-WebRequest|Invoke-RestMethod|curl|wget/i.test(step), false, "no download of its own");
  // the same pinned releases and hashes as before, each hash on its own address's call
  const calls = step.split("\n").filter((line) => line.includes("scripts/get-verified.ps1"));
  const pairs = [
    ["https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_windows_x64.zip", "d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e"],
    ["https://github.com/google/osv-scanner/releases/download/v2.7.0/osv-scanner_windows_amd64.exe", "9964ed64ec9a387391eb4cc006ad5c531154821aef29b793e02c448de4686438"],
  ];
  for (const [url, sha] of pairs) {
    assert.equal(calls.filter((line) => line.includes(`-Url '${url}'`) && line.includes(`-Sha256 '${sha}'`)).length, 1, `${url} with its hash`);
  }
});
