// CI speed plan, Task 2: the CI gate (scripts/ci-gate.mjs), the one check a merge will need. It reads every other job's
// result and fails unless each expected job is there and succeeded.
//
// Every comparison here counts what it found and fails on zero, and the verdict is shown to fire on nothing at all (an
// empty answer) and on garbage, not only on one bad job: a gate that compared only the jobs it was given would pass both.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXPECTED, verdict } from "./ci-gate.mjs";

const SCRIPT = fileURLToPath(new URL("./ci-gate.mjs", import.meta.url));

/** What `toJSON(needs)` gives when every job succeeded: an object keyed by job id, each with a result and outputs. */
const allGreen = () => Object.fromEntries(EXPECTED.map((id) => [id, { result: "success", outputs: {} }]));

test("the expected job ids are the ones ci.yml's jobs have", () => {
  assert.ok(EXPECTED.length >= 6, `only ${EXPECTED.length} expected job ids`);
  assert.equal(new Set(EXPECTED).size, EXPECTED.length, "an id is listed twice");
  for (const id of ["rust", "ui", "scan", "site", "e2e", "installer"]) assert.ok(EXPECTED.includes(id), `${id} is expected`);
  assert.ok(!EXPECTED.includes("gate"), "the gate does not wait for itself");
});

test("gate_fails_unless_every_job_succeeded", () => {
  const green = verdict(allGreen());
  assert.deepEqual(green, { ok: true, bad: [] });

  // each result but `success`, on each job in turn: it fails, and names that job and nothing else
  let tried = 0;
  for (const id of EXPECTED) {
    for (const result of ["failure", "cancelled", "skipped", "", "SUCCESS", "success ", "neutral"]) {
      const needs = allGreen();
      needs[id] = { result, outputs: {} };
      const got = verdict(needs);
      assert.equal(got.ok, false, `${id} ${JSON.stringify(result)} passed`);
      assert.equal(got.bad.length, 1, `${id} ${JSON.stringify(result)}: ${got.bad.join(" | ")}`);
      assert.ok(got.bad[0].startsWith(`${id}:`), `${got.bad[0]} does not name ${id}`);
      tried += 1;
    }
  }
  assert.equal(tried, EXPECTED.length * 7);

  // a job with no result, a result that is not text, an entry that is not an object
  for (const entry of [{}, { result: null }, { result: 1 }, { result: true }, { result: ["success"] }, null, "success", 7, []]) {
    const needs = allGreen();
    needs.rust = entry;
    const got = verdict(needs);
    assert.equal(got.ok, false, JSON.stringify(entry));
    assert.ok(got.bad.some((b) => b.startsWith("rust:")), JSON.stringify(entry));
  }

  // each expected job missing in turn, and every one of them named when several are
  for (const id of EXPECTED) {
    const needs = allGreen();
    delete needs[id];
    const got = verdict(needs);
    assert.equal(got.ok, false, `${id} missing passed`);
    assert.deepEqual(got.bad.map((b) => b.split(":")[0]), [id]);
  }
  const several = allGreen();
  delete several.rust;
  several.ui = { result: "failure", outputs: {} };
  several.e2e = { result: "skipped", outputs: {} };
  assert.deepEqual(verdict(several).bad.map((b) => b.split(":")[0]).sort(), ["e2e", "rust", "ui"]);

  // an extra, unknown job is a failure too (a job added to ci.yml and not to the list), even when it succeeded
  const extra = { ...allGreen(), plan: { result: "success", outputs: {} } };
  const withExtra = verdict(extra);
  assert.equal(withExtra.ok, false);
  assert.deepEqual(withExtra.bad.map((b) => b.split(":")[0]), ["plan"]);
});

test("the verdict fails on an empty answer and on garbage, naming every expected job for the empty one", () => {
  const empty = verdict({});
  assert.equal(empty.ok, false, "an empty answer passed");
  assert.deepEqual(empty.bad.map((b) => b.split(":")[0]).sort(), [...EXPECTED].sort());
  for (const garbage of [undefined, null, "", "garbage", 0, 1, true, [], [1, 2], ["rust"], () => ({}), new Map(), Symbol("x")]) {
    const got = verdict(garbage);
    assert.equal(got.ok, false, `${String(garbage)} passed`);
    assert.ok(got.bad.length >= 1, `${String(garbage)} named nothing`);
  }
  // a prototype's keys are not jobs
  const inherited = Object.create(allGreen());
  assert.equal(verdict(inherited).ok, false, "jobs found only on a prototype passed");
});

// ---- the command: NEEDS in, a verdict out, exit status --------------------------------------------------------------

function runCli(env) {
  const clean = { ...process.env };
  delete clean.NEEDS;
  return spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { ...clean, ...env }, windowsHide: true });
}

test("the command exits 0 for all green and names every job that is not success otherwise", () => {
  const ok = runCli({ NEEDS: JSON.stringify(allGreen()) });
  assert.equal(ok.status, 0, ok.stderr);

  const needs = allGreen();
  needs.rust = { result: "failure", outputs: {} };
  needs.e2e = { result: "skipped", outputs: {} };
  delete needs.site;
  needs.stray = { result: "success", outputs: {} };
  const bad = runCli({ NEEDS: JSON.stringify(needs) });
  assert.equal(bad.status, 1);
  for (const id of ["rust", "e2e", "site", "stray"]) assert.match(bad.stderr, new RegExp(`\\b${id}\\b`), `${id} is not named: ${bad.stderr}`);
  for (const id of ["ui", "scan", "installer"]) assert.doesNotMatch(bad.stderr, new RegExp(`\\b${id}\\b`), `${id} succeeded but is named`);
});

test("the command fails when NEEDS is missing, empty, garbled or not an object of jobs", () => {
  const cases = [
    {},
    { NEEDS: "" },
    { NEEDS: "   " },
    { NEEDS: "garbage" },
    { NEEDS: "{" },
    { NEEDS: "null" },
    { NEEDS: "[]" },
    { NEEDS: '"success"' },
    { NEEDS: "{}" },
    { NEEDS: JSON.stringify({ rust: { result: "success" } }) },
  ];
  let tried = 0;
  for (const env of cases) {
    const run = runCli(env);
    assert.equal(run.status, 1, `NEEDS=${JSON.stringify(env.NEEDS)}: ${run.stdout}${run.stderr}`);
    assert.ok(run.stderr.length > 0, "it said nothing");
    tried += 1;
  }
  assert.equal(tried, cases.length);
  // the empty object names every expected job
  const empty = runCli({ NEEDS: "{}" });
  for (const id of EXPECTED) assert.match(empty.stderr, new RegExp(`\\b${id}\\b`), `${id} is not named for an empty answer`);
});
