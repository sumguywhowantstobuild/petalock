// CI speed plan, Tasks 2 and 3: the CI gate (scripts/ci-gate.mjs), the one check a merge will need. It reads every other job's
// result and fails unless each expected job is there and succeeded. Since Task 3 the heavy jobs (the Rust job, the end-to-end job,
// the installer) may be skipped, but only when the plan said "light" (`heavy` is "false") and only on a pull request: the gate reads
// the event from its own environment, never from what the plan echoes.
//
// Every comparison here counts what it found and fails on zero, and the verdict is shown to fire on nothing at all (an
// empty answer) and on garbage, not only on one bad job: a gate that compared only the jobs it was given would pass both.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXPECTED, HEAVY, verdict } from "./ci-gate.mjs";

const SCRIPT = fileURLToPath(new URL("./ci-gate.mjs", import.meta.url));

/** What `toJSON(needs)` gives when every job succeeded and the plan chose the heavy jobs: an object keyed by job id. */
const allGreen = (heavy = "true") =>
  Object.fromEntries(EXPECTED.map((id) => [id, { result: "success", outputs: id === "plan" ? { heavy, event: "pull_request" } : {} }]));

/** A light pull request: the plan said `false`, and the heavy jobs were skipped. */
const lightRun = () => {
  const needs = allGreen("false");
  for (const id of HEAVY) needs[id] = { result: "skipped", outputs: {} };
  return needs;
};

const names = (got) => got.bad.map((b) => b.split(":")[0]);

test("the expected job ids are the ones ci.yml's jobs have", () => {
  assert.ok(EXPECTED.length >= 7, `only ${EXPECTED.length} expected job ids`);
  assert.equal(new Set(EXPECTED).size, EXPECTED.length, "an id is listed twice");
  for (const id of ["plan", "rust", "ui", "scan", "site", "e2e", "installer"]) assert.ok(EXPECTED.includes(id), `${id} is expected`);
  assert.ok(!EXPECTED.includes("gate"), "the gate does not wait for itself");
  // the heavy tier: the jobs a light plan may skip, and no others
  assert.deepEqual([...HEAVY].sort(), ["e2e", "installer", "rust"]);
  for (const id of HEAVY) assert.ok(EXPECTED.includes(id), `${id} is a job the gate waits for`);
});

test("gate_fails_unless_every_job_succeeded", () => {
  const green = verdict(allGreen(), "push");
  assert.deepEqual(green, { ok: true, bad: [] });
  assert.deepEqual(verdict(allGreen(), "pull_request"), { ok: true, bad: [] });

  // each result but `success`, on each job in turn: it fails, and names that job and nothing else (a skipped heavy job on a
  // heavy plan is the same failure: see gate_refuses_a_selected_job_that_skipped)
  let tried = 0;
  for (const id of EXPECTED) {
    for (const result of ["failure", "cancelled", "skipped", "", "SUCCESS", "success ", "neutral"]) {
      const needs = allGreen();
      needs[id] = { ...needs[id], result };
      const got = verdict(needs, "pull_request");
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
    needs.ui = entry;
    const got = verdict(needs, "pull_request");
    assert.equal(got.ok, false, JSON.stringify(entry));
    assert.ok(got.bad.some((b) => b.startsWith("ui:")), JSON.stringify(entry));
  }

  // each expected job missing in turn, and every one of them named when several are
  for (const id of EXPECTED) {
    const needs = allGreen();
    delete needs[id];
    const got = verdict(needs, "pull_request");
    assert.equal(got.ok, false, `${id} missing passed`);
    assert.ok(names(got).includes(id), `${id} is not named: ${got.bad.join(" | ")}`);
  }
  const several = allGreen();
  delete several.ui;
  several.scan = { result: "failure", outputs: {} };
  several.site = { result: "skipped", outputs: {} };
  assert.deepEqual(names(verdict(several, "pull_request")).sort(), ["scan", "site", "ui"]);

  // an extra, unknown job is a failure too (a job added to ci.yml and not to the list), even when it succeeded
  const extra = { ...allGreen(), stray: { result: "success", outputs: {} } };
  const withExtra = verdict(extra, "pull_request");
  assert.equal(withExtra.ok, false);
  assert.deepEqual(names(withExtra), ["stray"]);
});

test("gate_refuses_a_selected_job_that_skipped", () => {
  // the plan chose the heavy jobs (`true`): a heavy job that did not run is a failure, whatever the cause (a wrong `if`)
  let tried = 0;
  for (const id of HEAVY) {
    const needs = allGreen("true");
    needs[id] = { result: "skipped", outputs: {} };
    for (const event of ["pull_request", "push", "workflow_dispatch"]) {
      const got = verdict(needs, event);
      assert.equal(got.ok, false, `${id} skipped on a heavy plan passed on ${event}`);
      assert.deepEqual(names(got), [id]);
      tried += 1;
    }
  }
  assert.equal(tried, HEAVY.length * 3);
  // all three skipped, as a typo'd condition on each would leave them
  const all = allGreen("true");
  for (const id of HEAVY) all[id] = { result: "skipped", outputs: {} };
  assert.deepEqual(names(verdict(all, "pull_request")).sort(), [...HEAVY].sort());
  // the jobs that always run are never skipped, light plan or not
  for (const id of ["plan", "scan", "ui", "site"]) {
    for (const needs of [allGreen("true"), lightRun()]) {
      needs[id] = { ...needs[id], result: "skipped" };
      const got = verdict(needs, "pull_request");
      assert.equal(got.ok, false, `${id} skipped passed`);
      assert.ok(names(got).includes(id), `${id} not named: ${got.bad.join(" | ")}`);
    }
  }
});

test("gate_accepts_a_skip_only_when_light", () => {
  assert.deepEqual(verdict(lightRun(), "pull_request"), { ok: true, bad: [] });
  // a light plan with a heavy job that ran anyway and succeeded, or with some of them skipped
  for (const id of HEAVY) {
    const needs = lightRun();
    needs[id] = { result: "success", outputs: {} };
    assert.deepEqual(verdict(needs, "pull_request"), { ok: true, bad: [] }, `${id} ran on a light plan`);
  }
  // a failure or a cancel is never accepted, light or not
  let tried = 0;
  for (const id of HEAVY) {
    for (const result of ["failure", "cancelled", "", "neutral", "Skipped"]) {
      const needs = lightRun();
      needs[id] = { result, outputs: {} };
      const got = verdict(needs, "pull_request");
      assert.equal(got.ok, false, `${id} ${JSON.stringify(result)} on a light plan passed`);
      assert.deepEqual(names(got), [id]);
      tried += 1;
    }
  }
  assert.equal(tried, HEAVY.length * 5);
  // a light plan does not excuse the jobs that always run
  for (const id of ["scan", "ui", "site"]) {
    const needs = lightRun();
    needs[id] = { result: "failure", outputs: {} };
    assert.deepEqual(names(verdict(needs, "pull_request")), [id]);
  }
  // and the gate counts: a light run has exactly the three skips, so removing them from the answer is not the same thing
  const noHeavy = lightRun();
  for (const id of HEAVY) delete noHeavy[id];
  assert.equal(verdict(noHeavy, "pull_request").ok, false, "heavy jobs missing from the answer passed");
});

test("gate_refuses_a_missing_or_odd_plan", () => {
  // no plan at all, a plan that failed or was cancelled, and the other jobs green: nothing says what was supposed to run
  const missing = allGreen();
  delete missing.plan;
  assert.deepEqual(names(verdict(missing, "pull_request")), ["plan"]);
  for (const result of ["failure", "cancelled", "skipped", "", "neutral"]) {
    const needs = allGreen();
    needs.plan = { result, outputs: { heavy: "true" } };
    assert.deepEqual(names(verdict(needs, "pull_request")), ["plan"], result);
  }
  // an answer that is not exactly "true" or "false": a plan that wrote nothing, or something else
  let tried = 0;
  for (const heavy of [undefined, null, "", "True", "TRUE", "False", "yes", "1", "0", " true", "true ", true, false, 1, 0, ["true"], {}, "true\n"]) {
    for (const light of [false, true]) {
      const needs = light ? lightRun() : allGreen();
      needs.plan = { result: "success", outputs: { heavy } };
      const got = verdict(needs, "pull_request");
      assert.equal(got.ok, false, `heavy=${JSON.stringify(heavy)} passed`);
      assert.ok(names(got).includes("plan"), `plan is not named for ${JSON.stringify(heavy)}: ${got.bad.join(" | ")}`);
      tried += 1;
    }
  }
  assert.equal(tried, 36);
  // no outputs, outputs that are not an object, a plan entry that is not an object
  for (const entry of [{ result: "success" }, { result: "success", outputs: null }, { result: "success", outputs: "heavy=true" }, { result: "success", outputs: [] }, null, "success", []]) {
    const needs = lightRun();
    needs.plan = entry;
    const got = verdict(needs, "pull_request");
    assert.equal(got.ok, false, JSON.stringify(entry));
    assert.ok(names(got).includes("plan"), JSON.stringify(entry));
  }
  // a plan that did not say, with the heavy jobs skipped: refused (the heavy jobs' skips are not excused)
  const silent = allGreen();
  silent.plan = { result: "success", outputs: {} };
  for (const id of HEAVY) silent[id] = { result: "skipped", outputs: {} };
  const got = verdict(silent, "pull_request");
  assert.equal(got.ok, false);
  for (const id of ["plan", ...HEAVY]) assert.ok(names(got).includes(id), `${id} is not named: ${got.bad.join(" | ")}`);
});

test("gate_refuses_light_outside_a_pull_request", () => {
  // The same light answer: accepted on a pull request, refused on every other event, with the heavy jobs skipped or not, and
  // whatever the plan itself echoes as the event (the gate reads the event from its own environment).
  assert.equal(verdict(lightRun(), "pull_request").ok, true);
  let tried = 0;
  for (const event of ["push", "workflow_dispatch", "schedule", "pull_request_target", "merge_group", "", "Pull_Request", "pull_request ", undefined, null, 7]) {
    for (const needs of [lightRun(), allGreen("false")]) {
      needs.plan = { result: "success", outputs: { heavy: "false", event: "pull_request" } };
      const got = verdict(needs, event);
      assert.equal(got.ok, false, `light on ${String(event)} passed`);
      assert.deepEqual(names(got), ["plan"], `${String(event)}: ${got.bad.join(" | ")}`);
      assert.match(got.bad[0], /light|pull request/i);
      tried += 1;
    }
  }
  assert.equal(tried, 22);
  // a heavy plan is fine on any event: main's push run and a manual run run everything
  for (const event of ["push", "workflow_dispatch", "pull_request", undefined]) assert.equal(verdict(allGreen("true"), event).ok, true, String(event));
});

test("gate_refuses_a_cancelled_installer", () => {
  // The installer is a call to a reusable workflow: its result is the called workflow's. Cancelled, failed or skipped while the
  // plan chose the heavy jobs, it fails the gate; cancelled or failed fails it on a light plan too.
  for (const result of ["cancelled", "skipped", "failure"]) {
    const heavy = allGreen("true");
    heavy.installer = { result, outputs: {} };
    const got = verdict(heavy, "pull_request");
    assert.equal(got.ok, false, `${result} installer on a heavy plan passed`);
    assert.deepEqual(names(got), ["installer"]);
  }
  for (const result of ["cancelled", "failure"]) {
    const light = lightRun();
    light.installer = { result, outputs: {} };
    const got = verdict(light, "pull_request");
    assert.equal(got.ok, false, `${result} installer on a light plan passed`);
    assert.deepEqual(names(got), ["installer"]);
  }
  // a cancelled Rust job takes the end-to-end job with it (skipped): both are named, the gate is red either way
  const cut = allGreen("true");
  cut.rust = { result: "cancelled", outputs: {} };
  cut.e2e = { result: "skipped", outputs: {} };
  assert.deepEqual(names(verdict(cut, "pull_request")).sort(), ["e2e", "rust"]);
});

test("the verdict fails on an empty answer and on garbage, naming every expected job for the empty one", () => {
  const empty = verdict({}, "pull_request");
  assert.equal(empty.ok, false, "an empty answer passed");
  assert.deepEqual(names(empty).sort(), [...EXPECTED].sort());
  for (const garbage of [undefined, null, "", "garbage", 0, 1, true, [], [1, 2], ["rust"], () => ({}), new Map(), Symbol("x")]) {
    const got = verdict(garbage, "pull_request");
    assert.equal(got.ok, false, `${String(garbage)} passed`);
    assert.ok(got.bad.length >= 1, `${String(garbage)} named nothing`);
  }
  // a prototype's keys are not jobs
  const inherited = Object.create(allGreen());
  assert.equal(verdict(inherited, "pull_request").ok, false, "jobs found only on a prototype passed");
  const inheritedOutputs = allGreen();
  inheritedOutputs.plan = { result: "success", outputs: Object.create({ heavy: "false" }) };
  for (const id of HEAVY) inheritedOutputs[id] = { result: "skipped", outputs: {} };
  assert.equal(verdict(inheritedOutputs, "pull_request").ok, false, "a plan answer found only on a prototype passed");
});

// ---- the command: NEEDS and EVENT in, a verdict out, exit status ------------------------------------------------------------

function runCli(env) {
  const clean = { ...process.env };
  delete clean.NEEDS;
  delete clean.EVENT;
  return spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { ...clean, ...env }, windowsHide: true });
}

test("the command exits 0 for all green and names every job that is not success otherwise", () => {
  const ok = runCli({ NEEDS: JSON.stringify(allGreen()), EVENT: "push" });
  assert.equal(ok.status, 0, ok.stderr);

  const needs = allGreen();
  needs.rust = { result: "failure", outputs: {} };
  needs.e2e = { result: "skipped", outputs: {} };
  delete needs.site;
  needs.stray = { result: "success", outputs: {} };
  const bad = runCli({ NEEDS: JSON.stringify(needs), EVENT: "pull_request" });
  assert.equal(bad.status, 1);
  for (const id of ["rust", "e2e", "site", "stray"]) assert.match(bad.stderr, new RegExp(`\\b${id}\\b`), `${id} is not named: ${bad.stderr}`);
  for (const id of ["plan", "ui", "scan", "installer"]) assert.doesNotMatch(bad.stderr, new RegExp(`\\b${id}\\b`), `${id} succeeded but is named`);
});

test("the command accepts a light pull request and says why the heavy jobs did not run", () => {
  const light = runCli({ NEEDS: JSON.stringify(lightRun()), EVENT: "pull_request" });
  assert.equal(light.status, 0, light.stderr);
  assert.match(light.stdout, /light/i);
  for (const id of HEAVY) assert.match(light.stdout, new RegExp(`\\b${id}\\b`), `${id} is not named in what was skipped: ${light.stdout}`);
  // the same answer on any other event, or with no event at all, is refused
  for (const env of [{ EVENT: "push" }, { EVENT: "workflow_dispatch" }, { EVENT: "" }, {}]) {
    const refused = runCli({ NEEDS: JSON.stringify(lightRun()), ...env });
    assert.equal(refused.status, 1, `EVENT=${JSON.stringify(env.EVENT)}: ${refused.stdout}`);
    assert.match(refused.stderr, /\bplan\b/);
  }
});

test("the command fails when NEEDS is missing, empty, garbled or not an object of jobs", () => {
  const cases = [
    { EVENT: "pull_request" },
    { NEEDS: "", EVENT: "pull_request" },
    { NEEDS: "   ", EVENT: "pull_request" },
    { NEEDS: "garbage", EVENT: "pull_request" },
    { NEEDS: "{", EVENT: "pull_request" },
    { NEEDS: "null", EVENT: "pull_request" },
    { NEEDS: "[]", EVENT: "pull_request" },
    { NEEDS: '"success"', EVENT: "pull_request" },
    { NEEDS: "{}", EVENT: "pull_request" },
    { NEEDS: JSON.stringify({ rust: { result: "success" } }), EVENT: "pull_request" },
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
  const empty = runCli({ NEEDS: "{}", EVENT: "pull_request" });
  for (const id of EXPECTED) assert.match(empty.stderr, new RegExp(`\\b${id}\\b`), `${id} is not named for an empty answer`);
});
