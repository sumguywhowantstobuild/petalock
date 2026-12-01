// CI speed plan, Task 2: what .github/workflows/ci.yml must keep so that one run per change is enough, a release is never
// blocked, and the one check a merge needs (the CI gate) cannot be left out of the picture.
//
// There is no YAML library here, so the file is read by indentation (as scripts/release-guard.test.mjs and
// scripts/webview-driver.test.mjs read it). Every reader counts what it found and fails on zero, and each check is shown to
// fire on a wrong file (a mutation that must change the text), not only to pass on the real one.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const CI = ".github/workflows/ci.yml";

/** The job ids ci.yml must define: the gate waits for every one of them. */
const JOB_IDS = ["plan", "rust", "ui", "scan", "site", "e2e", "installer", "gate"];

// ---- reading the file by indentation -------------------------------------------------------------------------------------

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
const codeLines = (text) => text.split("\n").filter(isCode);
const unquote = (s) => s.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
const spacesIn = (line) => /^ */.exec(line)[0].length;

// Every spelling of a key that GitHub accepts: plain, "double-quoted" or 'single-quoted', and a space before the colon. A job id
// starts with a letter or an underscore and holds letters, digits, `-` and `_` (upper case too). A reader that missed one form
// would fold a job's lines into the job before it, or read a condition as no condition at all.
const NAME = String.raw`[A-Za-z_][A-Za-z0-9_-]*`;
const JOB_HEADER = new RegExp(String.raw`^ {2}(?:(${NAME})|"(${NAME})"|'(${NAME})')[ \t]*:[ \t]*(?:#.*)?$`);
const keyForms = (key) => `(?:${key}|"${key}"|'${key}')`;

/**
 * The jobs of the file, `id -> text`, each as written from its own `  id:` line to the next job's. Every line at job indentation
 * (two spaces) must be a job's own line in one of the forms above, nothing after the id but a comment; any other line there (a
 * flow mapping, a complex key, an anchor, an odd indent, a tab) fails, so the reader never silently skips a job.
 */
function jobsOf(text, min = 5) {
  const at = text.indexOf("\njobs:\n");
  assert.ok(at >= 0, "ci.yml has a jobs: block");
  const start = at + "\njobs:\n".length;
  const headers = [];
  let end = text.length;
  let pos = start;
  for (const line of text.slice(start).split("\n")) {
    const lineStart = pos;
    pos += line.length + 1;
    if (!isCode(line)) continue;
    if (/^[^ \t]/.test(line)) {
      end = lineStart; // the next top-level key
      break;
    }
    assert.ok(!/^\s*\t/.test(line), `a tab in the indentation: ${JSON.stringify(line)}`);
    if (spacesIn(line) > 2) {
      assert.ok(spacesIn(line) >= 4, `an odd indent inside the jobs: ${JSON.stringify(line)}`);
      assert.ok(headers.length > 0, `a line before the first job: ${JSON.stringify(line)}`);
      continue;
    }
    const m = JOB_HEADER.exec(line);
    assert.ok(m, `an unrecognised line at job indentation: ${JSON.stringify(line)}`);
    headers.push({ id: m[1] ?? m[2] ?? m[3], at: lineStart });
  }
  const jobs = new Map();
  headers.forEach(({ id, at: from }, i) => {
    assert.ok(!jobs.has(id), `job ${id} is declared twice`);
    jobs.set(id, text.slice(from, headers[i + 1]?.at ?? end));
  });
  assert.ok(jobs.size >= min, `only ${jobs.size} jobs were read`);
  return jobs;
}

/** A job's own field (four spaces in, any spelling of the key), or null. */
function field(job, key) {
  const m = new RegExp(`^ {4}${keyForms(key)}[ \\t]*:[ \\t]*(.*)$`, "m").exec(codeLines(job).join("\n"));
  return m ? unquote(m[1]) : null;
}

/** A job's steps as `{ name, text }` in order. */
function stepsOf(job) {
  const lines = job.split("\n");
  const at = lines.findIndex((line) => new RegExp(`^ {4}${keyForms("steps")}[ \\t]*:[ \\t]*$`).test(line));
  assert.ok(at >= 0, "the job has steps");
  const steps = [];
  for (const line of lines.slice(at + 1)) {
    if (!isCode(line)) {
      if (steps.length > 0) steps[steps.length - 1] += `${line}\n`;
      continue;
    }
    if (spacesIn(line) <= 4) break; // the next key of the job
    if (/^ {6}- /.test(line)) steps.push(`${line}\n`);
    else {
      assert.ok(steps.length > 0, `a line in steps that is not a step: ${JSON.stringify(line)}`);
      steps[steps.length - 1] += `${line}\n`;
    }
  }
  return steps.map((text) => ({ text, name: unquote(/^ {6}- name:\s*(.*)$/m.exec(text)?.[1] ?? "") }));
}

/** The keys of a step (any spelling), taken at the column of its first key: `- name:` and `- if:` and `  run:` alike. */
function stepKeys(step) {
  const lines = step.text.split("\n").filter(isCode);
  const dash = /^( {6}- +)(?=\S)/.exec(lines[0] ?? "");
  assert.ok(dash, `a step that is not a block mapping: ${JSON.stringify(lines[0])}`);
  const column = dash[1].length;
  const keys = [];
  for (const [i, line] of lines.entries()) {
    if (i > 0 && spacesIn(line) !== column) continue;
    const m = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_][\w.-]*))[ \t]*:(?:[ \t]|$)/.exec(line.slice(column));
    assert.ok(m, `an unrecognised key in a step: ${JSON.stringify(line)}`);
    keys.push(m[1] ?? m[2] ?? m[3]);
  }
  return keys;
}

/** No step of a job that decides something may carry a condition or ignore its own failure: the job would pass without the work. */
function assertEveryStepRuns(steps, what) {
  assert.ok(steps.length >= 2, `${what}: only ${steps.length} steps were read`);
  for (const step of steps) {
    const bad = stepKeys(step).filter((key) => key === "if" || key === "continue-on-error");
    assert.deepEqual(bad, [], `${what}: a step has a condition or ignores its failure (${step.name || step.text.split("\n")[0].trim()})`);
  }
}

/** The block under a top-level key, without comments and blank lines. */
function topBlock(text, key) {
  const lines = text.split("\n");
  const at = lines.indexOf(`${key}:`);
  assert.ok(at >= 0, `ci.yml has a top-level ${key}:`);
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i]) && !lines[i].startsWith("#")) {
      end = i;
      break;
    }
  }
  return lines.slice(at + 1, end).filter(isCode);
}

const list = (value) => {
  const m = /^\[(.*)\]$/.exec((value ?? "").trim());
  assert.ok(m, `not an inline list: ${value}`);
  return m[1].split(",").map(unquote).filter(Boolean);
};

/** The mutation proof: the check passes on the file as it is, and fires on each change (each must change the text). */
function proves(check, text, mutations, ...rest) {
  assert.doesNotThrow(() => check(text, ...rest), "the check passes on the real file");
  let tried = 0;
  for (const [label, mutate] of Object.entries(mutations)) {
    const bad = mutate(text);
    assert.notEqual(bad, text, `${label}: the mutation changed nothing`);
    assert.throws(() => check(bad, ...rest), { name: "AssertionError" }, `${label}: the check did not fire`);
    tried += 1;
  }
  assert.equal(tried, Object.keys(mutations).length);
  assert.ok(tried >= 3, "the check was tried on wrong files");
}

const replaceOnce = (from, to) => (text) => {
  assert.ok(text.includes(from), `the file does not contain ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
};
const inJob = (id, fn) => (text) => {
  const job = jobsOf(text).get(id);
  assert.ok(job, `no job ${id}`);
  return text.replace(job, () => fn(job));
};

// ---- the gate --------------------------------------------------------------------------------------------------------------

async function checkGate(text) {
  const { EXPECTED } = await import("./ci-gate.mjs");
  const jobs = jobsOf(text);
  const gate = jobs.get("gate");
  assert.ok(gate, "ci.yml has a gate job");
  assert.equal(field(gate, "name"), "CI gate");
  assert.equal(field(gate, "if"), "always()", "the gate runs even when a job it waits for failed or was cancelled");
  const needs = list(field(gate, "needs")).sort();
  const others = [...jobs.keys()].filter((id) => id !== "gate").sort();
  assert.ok(others.length >= 6, `only ${others.length} other jobs`);
  assert.deepEqual(needs, others, "the gate needs every other job");
  assert.deepEqual(needs, [...EXPECTED].sort(), "the gate needs exactly the jobs the verdict expects");
  assert.equal(field(gate, "runs-on"), "ubuntu-24.04");
  assert.equal(field(gate, "timeout-minutes"), "5");
  const steps = stepsOf(gate);
  assert.equal(steps.length, 2, "the gate has a checkout and the verdict");
  assertEveryStepRuns(steps, "the gate");
  const [checkout, verdict] = steps;
  assert.match(checkout.text, /^ {6}- uses: actions\/checkout@[0-9a-f]{40} # v\d+/m);
  assert.match(checkout.text, /^ {10}sparse-checkout: scripts\s*$/m, "only scripts/ is checked out");
  assert.match(checkout.text, /^ {10}persist-credentials: false\s*$/m);
  assert.match(verdict.text, /^ {8}run: node scripts\/ci-gate\.mjs\s*$/m);
  // The results and the event arrive as environment values, never pasted into a script. The event is the run's own
  // (`github.event_name`), not the plan's echo of it: a light verdict is accepted only on a pull request.
  assert.match(
    verdict.text,
    /^ {8}env:\n {10}NEEDS: \$\{\{ toJSON\(needs\) \}\}\n {10}EVENT: \$\{\{ github\.event_name \}\}\s*$/m,
    "the results and the event are handed over as the environment, not pasted into a script",
  );
  assert.ok(!/\$\{\{/.test(verdict.text.replace("${{ toJSON(needs) }}", "").replace("${{ github.event_name }}", "")), "nothing else is interpolated into the gate's step");
}

const GATE_NEEDS = "needs: [plan, rust, ui, scan, site, e2e, installer]";

test("the_gate_needs_every_job_and_always_runs", async () => {
  const text = read(CI);
  await checkGate(text);
  const mutations = {
    "the condition dropped": inJob("gate", (j) => j.replace("    if: always()\n", "")),
    "a condition that is false on main": inJob("gate", (j) => j.replace("if: always()", "if: github.event_name == 'pull_request'")),
    "the condition success()": inJob("gate", (j) => j.replace("if: always()", "if: success()")),
    "a job left out of needs": replaceOnce(GATE_NEEDS, "needs: [plan, rust, ui, scan, e2e, installer]"),
    "the plan left out of needs": replaceOnce(GATE_NEEDS, "needs: [rust, ui, scan, site, e2e, installer]"),
    "an unknown job in needs": replaceOnce(GATE_NEEDS, "needs: [plan, rust, ui, scan, site, e2e, installer, extra]"),
    "a quoted condition key dropped to success()": inJob("gate", (j) => j.replace("    if: always()\n", '    "if": success()\n')),
    "a quoted condition key hiding a skip": inJob("gate", (j) => j.replace("    if: always()\n", "    'if': github.event_name == 'push'\n")),
    "the event not handed over": inJob("gate", (j) => j.replace("          EVENT: ${{ github.event_name }}\n", "")),
    "the event fixed": inJob("gate", (j) => j.replace("          EVENT: ${{ github.event_name }}\n", "          EVENT: pull_request\n")),
    "the event taken from the plan": inJob("gate", (j) => j.replace("          EVENT: ${{ github.event_name }}\n", "          EVENT: ${{ needs.plan.outputs.event }}\n")),
    "a quoted continue-on-error on the verdict step": replaceOnce("      - name: Every job succeeded\n", "      - name: Every job succeeded\n        \"continue-on-error\": true\n"),
    "a quoted condition as the verdict step's first key": replaceOnce("      - name: Every job succeeded\n", "      - \"if\": github.event_name == 'push'\n        name: Every job succeeded\n"),
    "another name": replaceOnce("name: CI gate", "name: Gate"),
    "no checkout restriction": replaceOnce("          sparse-checkout: scripts\n", ""),
    "the credentials kept": inJob("gate", (j) => j.replace("persist-credentials: false", "persist-credentials: true")),
    "another script": replaceOnce("run: node scripts/ci-gate.mjs", "run: node scripts/other.mjs"),
    "a condition on the verdict step": replaceOnce("      - name: Every job succeeded\n", "      - name: Every job succeeded\n        if: github.event_name == 'push'\n"),
    "a condition as the verdict step's first key": replaceOnce("      - name: Every job succeeded\n", "      - if: github.event_name == 'push'\n        name: Every job succeeded\n"),
    "a failure of the verdict step ignored": replaceOnce("      - name: Every job succeeded\n", "      - name: Every job succeeded\n        continue-on-error: true\n"),
    "a condition on the gate's checkout": inJob("gate", (j) => j.replace("        with:\n          sparse-checkout", "        if: success()\n        with:\n          sparse-checkout")),
    "a job declared with a comment that the gate leaves out": inJob("ui", (j) => `${j}  extra: # a new job\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo extra\n\n`),
    "no results handed over": replaceOnce("          NEEDS: ${{ toJSON(needs) }}\n", "          NEEDS: ok\n"),
    "results pasted into the script": replaceOnce("run: node scripts/ci-gate.mjs", "run: node scripts/ci-gate.mjs '${{ toJSON(needs) }}'"),
  };
  let tried = 0;
  for (const [label, mutate] of Object.entries(mutations)) {
    const bad = mutate(text);
    assert.notEqual(bad, text, `${label}: the mutation changed nothing`);
    await assert.rejects(checkGate(bad), { name: "AssertionError" }, `${label}: the check did not fire`);
    tried += 1;
  }
  assert.equal(tried, Object.keys(mutations).length);
  assert.ok(tried >= 3);
});

const checkJobIds = (text) => assert.deepEqual([...jobsOf(text).keys()].sort(), [...JOB_IDS].sort());

test("the workflow defines exactly the jobs the gate is told about", () => {
  const text = read(CI);
  checkJobIds(text);
  const extra = (header) => inJob("ui", (j) => `${j}${header}\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo extra\n\n`);
  proves(checkJobIds, text, {
    "a plain extra job": extra("  extra:"),
    "an extra job declared with a comment": extra("  extra: # a new job"),
    "an extra job declared with spaces after the colon": extra("  extra:   "),
  });
});

// ---- triggers and conditions -----------------------------------------------------------------------------------------------

function checkTriggers(text) {
  const block = topBlock(text, "on");
  const keys = block.filter((line) => /^ {2}\S/.test(line)).map((line) => /^ {2}([A-Za-z_]+):[ \t]*(.*)$/.exec(line));
  assert.ok(keys.every(Boolean), "every trigger is a plain key");
  assert.deepEqual(keys.map((m) => m[1]).sort(), ["pull_request", "push", "workflow_dispatch"], "the triggers are exactly these");
  for (const m of keys) assert.equal(m[2], "", `${m[1]} has an inline value`);
  const under = (key) => {
    const start = block.findIndex((line) => line.startsWith(`  ${key}:`));
    const rest = block.slice(start + 1);
    const stop = rest.findIndex((line) => /^ {2}\S/.test(line));
    return stop === -1 ? rest : rest.slice(0, stop);
  };
  assert.deepEqual(under("push"), ["    branches: [main]"], "push lists main and nothing else: no paths, no tags, no other branch");
  assert.deepEqual(under("pull_request"), [], "pull_request has no filter and no activity types");
  assert.deepEqual(under("workflow_dispatch"), [], "workflow_dispatch has no inputs");
}

/** `needs` as a list of job ids: a single id or an inline list; a block list or anything else is not understood, so it fails. */
const needsOf = (job) => {
  const value = field(job, "needs");
  if (value === null) return [];
  return /^\[/.test(value) ? list(value).sort() : [unquote(value)].filter(Boolean);
};

// The one condition a heavy job carries, as the plan wrote it (plan review M4: pinned as written, one spelling).
const HEAVY_IF = "needs.plan.outputs.heavy == 'true'";

/**
 * Every job runs on a push to main. The only conditions in the file are the heavy jobs' own (`rust`, `e2e`, `installer`: the plan
 * chose them) and the gate's `always()`; the plan's answer for a push is "heavy", checked on the real rule in the next test. The
 * jobs that always run (`plan`, `scan`, `ui`, `site`) have neither a condition nor a `needs` that could skip them.
 */
function checkEveryJobRuns(text) {
  const jobs = jobsOf(text);
  const conditions = new Map();
  for (const [id, job] of jobs) {
    const condition = field(job, "if");
    if (condition !== null) conditions.set(id, condition);
  }
  assert.deepEqual([...conditions.keys()].sort(), ["e2e", "gate", "installer", "rust"], "only the heavy jobs and the gate have a condition");
  for (const id of ["rust", "e2e", "installer"]) assert.equal(conditions.get(id), HEAVY_IF, `${id}'s condition`);
  assert.equal(conditions.get("gate"), "always()");
  assert.deepEqual(needsOf(jobs.get("rust")), ["plan"], "rust waits for the plan");
  assert.deepEqual(needsOf(jobs.get("installer")), ["plan"], "the installer waits for the plan, not for rust");
  assert.deepEqual(needsOf(jobs.get("e2e")), ["plan", "rust"], "end-to-end waits for the plan and for rust");
  for (const id of ["plan", "scan", "ui", "site"]) assert.deepEqual(needsOf(jobs.get(id)), [], `${id} waits for nothing: it always runs`);
  assert.ok(!codeLines(text).some((line) => /continue-on-error/.test(line)), "continue-on-error: a failed check would pass");
  assert.ok(!codeLines(text).some((line) => /pull_request_target/.test(line)), "pull_request_target");
}

test("every_ci_job_runs_on_a_main_push", async () => {
  const text = read(CI);
  checkTriggers(text);
  checkEveryJobRuns(text);
  // the plan's answer on a push, a dispatch and a pull request to another base is "heavy", whatever the files are
  const { decide } = await import("./ci-plan.mjs");
  const sha = "c".repeat(40);
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(decide({ event, base: "main", parents: [sha, sha], paths: ["docs/GUIDE.md"], error: null }), "true", event);
    assert.equal(decide({ event, base: "", parents: [sha], paths: [], error: null }), "true", event);
  }
  proves(checkEveryJobRuns, text, {
    "a job that skips outside pull requests": inJob("scan", (j) => j.replace("    runs-on:", "    if: github.event_name == 'pull_request'\n    runs-on:")),
    "a job that skips on main": inJob("ui", (j) => j.replace("    runs-on:", "    if: github.ref != 'refs/heads/main'\n    runs-on:")),
    "the site job behind a condition": inJob("site", (j) => j.replace("    runs-on:", "    if: github.event_name == 'pull_request'\n    runs-on:")),
    "the plan behind a condition": inJob("plan", (j) => j.replace("    runs-on:", "    if: github.event_name == 'pull_request'\n    runs-on:")),
    "the plan waiting for another job": inJob("plan", (j) => j.replace("    runs-on:", "    needs: ui\n    runs-on:")),
    "a quoted condition on a job": inJob("ui", (j) => j.replace("    runs-on:", "    \"if\": github.event_name == 'pull_request'\n    runs-on:")),
    "a single-quoted condition on a job": inJob("scan", (j) => j.replace("    runs-on:", "    'if': github.event_name == 'pull_request'\n    runs-on:")),
    "a quoted continue-on-error on a job": inJob("ui", (j) => j.replace("    runs-on:", "    \"continue-on-error\": true\n    runs-on:")),
    "a condition other than the plan's on rust": inJob("rust", (j) => j.replace("needs.plan.outputs.heavy == 'true'", "github.event_name == 'pull_request'")),
    "rust on the opposite answer": inJob("rust", (j) => j.replace("heavy == 'true'", "heavy == 'false'")),
    "rust on a looser test": inJob("rust", (j) => j.replace("heavy == 'true'", "heavy != 'false'")),
    "rust on always()": inJob("rust", (j) => j.replace("if: needs.plan.outputs.heavy == 'true'", "if: always()")),
    "rust with no condition": inJob("rust", (j) => j.replace("    if: needs.plan.outputs.heavy == 'true'\n", "")),
    "end-to-end with no condition": inJob("e2e", (j) => j.replace("    if: needs.plan.outputs.heavy == 'true'\n", "")),
    "the installer with no condition": inJob("installer", (j) => j.replace("    if: needs.plan.outputs.heavy == 'true'\n", "")),
    "end-to-end on a condition of its own": inJob("e2e", (j) => j.replace("needs.plan.outputs.heavy == 'true'", "needs.rust.result == 'success'")),
    "rust not waiting for the plan": inJob("rust", (j) => j.replace("    needs: plan\n", "")),
    "end-to-end not waiting for the plan": inJob("e2e", (j) => j.replace("    needs: [plan, rust]\n", "    needs: rust\n")),
    "end-to-end not waiting for rust": inJob("e2e", (j) => j.replace("    needs: [plan, rust]\n", "    needs: plan\n")),
    "end-to-end waiting for the site": inJob("e2e", (j) => j.replace("    needs: [plan, rust]\n", "    needs: [plan, rust, site]\n")),
    "the installer waiting for rust": inJob("installer", (j) => j.replace("    needs: plan\n", "    needs: [plan, rust]\n")),
    "the installer waiting for rust alone": inJob("installer", (j) => j.replace("    needs: plan\n", "    needs: rust\n")),
    "the installer not waiting for the plan": inJob("installer", (j) => j.replace("    needs: plan\n", "")),
    "the gate on success()": inJob("gate", (j) => j.replace("if: always()", "if: success()")),
    "the gate only on pull requests": inJob("gate", (j) => j.replace("if: always()", "if: always() && github.event_name == 'pull_request'")),
    "a failure ignored on a job": inJob("ui", (j) => j.replace("    runs-on:", "    continue-on-error: true\n    runs-on:")),
    "a failure ignored on a step": replaceOnce("      - name: Format\n", "      - name: Format\n        continue-on-error: true\n"),
    "pull_request_target added": replaceOnce("  pull_request:\n", "  pull_request:\n  pull_request_target:\n"),
  });
  proves(checkTriggers, text, {
    "push on every branch": replaceOnce("    branches: [main]\n", ""),
    "push on another branch too": replaceOnce("branches: [main]", "branches: [main, release]"),
    "push on tags": replaceOnce("    branches: [main]\n", "    branches: [main]\n    tags: [\"v*\"]\n"),
    "push with paths": replaceOnce("    branches: [main]\n", "    branches: [main]\n    paths: [\"crates/**\"]\n"),
    "push with paths-ignore": replaceOnce("    branches: [main]\n", "    branches: [main]\n    paths-ignore: [\"docs/**\"]\n"),
    "pull_request on main only": replaceOnce("  pull_request:\n", "  pull_request:\n    branches: [main]\n"),
    "pull_request with paths": replaceOnce("  pull_request:\n", "  pull_request:\n    paths: [\"crates/**\"]\n"),
    "pull_request with paths-ignore": replaceOnce("  pull_request:\n", "  pull_request:\n    paths-ignore: [\"docs/**\"]\n"),
    "pull_request with branches-ignore": replaceOnce("  pull_request:\n", "  pull_request:\n    branches-ignore: [main]\n"),
    "pull_request with tags": replaceOnce("  pull_request:\n", "  pull_request:\n    tags: [\"v*\"]\n"),
    "pull_request with activity types": replaceOnce("  pull_request:\n", "  pull_request:\n    types: [opened]\n"),
    "pull_request_target added": replaceOnce("  pull_request:\n", "  pull_request:\n  pull_request_target:\n"),
    "pull_request dropped": replaceOnce("  pull_request:\n", ""),
    "no manual trigger": replaceOnce("  workflow_dispatch:\n", ""),
    "a schedule": replaceOnce("  workflow_dispatch:\n", "  workflow_dispatch:\n  schedule:\n"),
  });
});

// ---- concurrency -----------------------------------------------------------------------------------------------------------

const GROUP = "ci-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}";
const CANCEL = "${{ github.event_name == 'pull_request' }}";

// The expressions are pinned as written (the plan's, review M3); what GitHub does with them is GitHub's, not a second model here.
function checkNeverCancelled(text) {
  const block = topBlock(text, "concurrency");
  assert.deepEqual(block, [`  group: ${GROUP}`, `  cancel-in-progress: ${CANCEL}`], "the concurrency block");
  assert.equal(codeLines(text).filter((line) => /^\s*concurrency:/.test(line)).length, 1, "a job has a concurrency of its own");
}

test("main_and_manual_runs_are_never_cancelled", () => {
  const text = read(CI);
  checkNeverCancelled(text);
  proves(checkNeverCancelled, text, {
    "the old per-branch group": replaceOnce(GROUP, "${{ github.workflow }}-${{ github.event_name }}-${{ github.head_ref || github.ref_name }}"),
    "one group for every push": replaceOnce(GROUP, "ci-${{ github.event.pull_request.number || github.ref_name }}"),
    "the commit instead of the run": replaceOnce(GROUP, GROUP.replace("github.run_id", "github.sha")),
    "cancel everything": replaceOnce(`cancel-in-progress: ${CANCEL}`, "cancel-in-progress: true"),
    "cancel nothing": replaceOnce(`cancel-in-progress: ${CANCEL}`, "cancel-in-progress: false"),
    "cancel on push": replaceOnce(CANCEL, "${{ github.event_name != 'workflow_dispatch' }}"),
    "a job's own group": inJob("scan", (j) => j.replace("    runs-on:", "    concurrency:\n      group: scan\n      cancel-in-progress: true\n    runs-on:")),
  });
});

// ---- caches ----------------------------------------------------------------------------------------------------------------

const SAVE_IF = "save-if: ${{ github.ref == 'refs/heads/main' }}";

function checkCaches(text) {
  // Every use of the action, however it is pinned (tag, branch, any spelling of the line): then each is checked in turn.
  const all = [...text.matchAll(/^ *(?:- )?uses:\s*["']?Swatinem\/rust-cache\b/gm)];
  assert.equal(all.length, 2, "the two rust-cache steps (rust and e2e)");
  const jobs = jobsOf(text);
  for (const id of ["rust", "e2e"]) {
    const steps = stepsOf(jobs.get(id)).filter((s) => /^ *(?:- )?uses:\s*["']?Swatinem\/rust-cache\b/m.test(s.text));
    assert.equal(steps.length, 1, `${id} has one rust-cache step`);
    assert.match(steps[0].text, /^ {6}- uses: Swatinem\/rust-cache@[0-9a-f]{40} # v\d+(\.\d+){0,2}$/m, `${id}'s cache action is pinned by a full commit hash`);
    assert.match(steps[0].text, new RegExp(`^ {8}with:\\n {10}${SAVE_IF.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m"), `${id}'s cache is saved from main only`);
  }
}

test("rust_caches_are_saved_from_main_only", () => {
  const text = read(CI);
  checkCaches(text);
  proves(checkCaches, text, {
    "rust saves from every ref": inJob("rust", (j) => j.replace(`        with:\n          ${SAVE_IF}\n`, "")),
    "e2e saves from every ref": inJob("e2e", (j) => j.replace(`        with:\n          ${SAVE_IF}\n`, "")),
    "saved from another branch": replaceOnce(SAVE_IF, "save-if: ${{ github.ref == 'refs/heads/release' }}"),
    "saved from pull requests": replaceOnce(SAVE_IF, "save-if: ${{ github.event_name == 'pull_request' }}"),
    "never saved": replaceOnce(SAVE_IF, "save-if: false"),
    "a third cache step": inJob("ui", (j) => `${j}      - uses: Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6 # v2.9.2\n`),
    "a third cache step by version tag": inJob("ui", (j) => `${j}      - uses: Swatinem/rust-cache@v2\n`),
    "a third cache step with the name first": inJob("scan", (j) => `${j}      - name: Cache\n        uses: Swatinem/rust-cache@v2\n`),
    "a third cache step by branch": inJob("ui", (j) => `${j}      - uses: Swatinem/rust-cache@main\n`),
    "the rust step by version tag": replaceOnce("uses: Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6 # v2.9.2\n        with:\n          save-if: ${{ github.ref == 'refs/heads/main' }}\n      - name: Format", "uses: Swatinem/rust-cache@v2\n        with:\n          save-if: ${{ github.ref == 'refs/heads/main' }}\n      - name: Format"),
  });
});

// ---- the site's browser test -----------------------------------------------------------------------------------------------

const SITE_STEP = "The site in a real browser";

function checkSiteJob(text) {
  const jobs = jobsOf(text);
  const site = jobs.get("site");
  assert.ok(site, "ci.yml has a site job");
  assert.equal(field(site, "name"), "Site: in a real browser (windows)");
  assert.equal(field(site, "runs-on"), "windows-2025-vs2026");
  assert.equal(field(site, "needs"), null, "the site job waits for nothing");
  assert.equal(field(site, "if"), null);
  assert.match(field(site, "timeout-minutes") ?? "", /^\d+$/, "a time limit");
  const steps = stepsOf(site);
  assertEveryStepRuns(steps, "the site job");
  const at = steps.findIndex((s) => s.name === SITE_STEP);
  assert.ok(at >= 0, "the browser step is in the site job");
  const step = steps[at];
  assert.match(step.text, /^ {8}env:\n {10}PETALOCK_SITE_BROWSER: "1"\s*\n {8}run: node --test scripts\/site\.test\.mjs\s*$/m, "the step as it was in e2e");
  assert.ok(!step.text.includes("PETALOCK_EDGEDRIVER"), "the site step keeps the image's driver");
  // before it: the checkout, Node and the UI's packages (axe-core comes from them); nothing after it needs more
  const before = steps.slice(0, at);
  assert.match(before[0]?.text ?? "", /^ {6}- uses: actions\/checkout@[0-9a-f]{40} # v\d+\n {8}with:\n {10}persist-credentials: false\s*$/m, "checkout first, without credentials");
  assert.ok(before.some((s) => /uses: actions\/setup-node@[0-9a-f]{40}/.test(s.text) && /node-version-file: ui\/\.node-version/.test(s.text)), "Node is set up from the UI's version file");
  assert.ok(before.some((s) => /working-directory: ui\n/.test(s.text) && /run: npm ci --ignore-scripts\s*$/m.test(s.text)), "the UI's packages are installed before the test");
  assert.equal(steps.length, at + 1, "the browser step is the last one");
  // and only there: the end-to-end job no longer has it, and still waits for the Rust job
  assert.equal([...text.matchAll(/^ {6}- name: The site in a real browser$/gm)].length, 1, "the step exists once in the file");
  const e2e = jobs.get("e2e");
  assert.ok(e2e, "ci.yml has an e2e job");
  assert.ok(!stepsOf(e2e).some((s) => s.name === SITE_STEP), "the browser step is still in the e2e job");
  assert.ok(!e2e.includes("PETALOCK_SITE_BROWSER"), "the e2e job still mentions the site's browser switch");
  assert.deepEqual(needsOf(e2e), ["plan", "rust"], "e2e still waits for the Rust job, and for the plan that chose it");
  assert.ok(stepsOf(e2e).some((s) => s.name === "End-to-end tests"), "the end-to-end step is still in e2e");
}

test("the_site_browser_test_has_its_own_job", () => {
  const text = read(CI);
  checkSiteJob(text);
  const step = `      - name: ${SITE_STEP}\n        env:\n          PETALOCK_SITE_BROWSER: "1"\n        run: node --test scripts/site.test.mjs\n`;
  proves(checkSiteJob, text, {
    "the step back in e2e": (t) => t.replace(step, "").replace("      - name: End-to-end tests\n", `${step}      - name: End-to-end tests\n`),
    "the step in both": inJob("e2e", (j) => j.replace("      - name: End-to-end tests\n", `${step}      - name: End-to-end tests\n`)),
    "the site job waiting for rust": inJob("site", (j) => j.replace("    runs-on:", "    needs: rust\n    runs-on:")),
    "the site job behind a condition": inJob("site", (j) => j.replace("    runs-on:", "    if: github.event_name == 'pull_request'\n    runs-on:")),
    "a condition on the browser step": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        if: github.event_name == 'push'\n`),
    "a condition as the browser step's first key": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - if: github.event_name == 'push'\n        name: ${SITE_STEP}\n`),
    "a failure of the browser step ignored": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        continue-on-error: true\n`),
    "a condition on the site job's checkout": inJob("site", (j) => j.replace("        with:\n          persist-credentials: false", "        if: success()\n        with:\n          persist-credentials: false")),
    "e2e not waiting for rust": inJob("e2e", (j) => j.replace("    needs: [plan, rust]\n", "    needs: plan\n")),
    "e2e waiting for the site": inJob("e2e", (j) => j.replace("    needs: [plan, rust]\n", "    needs: [plan, rust, site]\n")),
    "a quoted condition on the site job": inJob("site", (j) => j.replace("    runs-on:", "    \"if\": github.event_name == 'pull_request'\n    runs-on:")),
    "a quoted condition as the browser step's first key": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - "if": github.event_name == 'push'\n        name: ${SITE_STEP}\n`),
    "a quoted condition on the browser step": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        "if": github.event_name == 'push'\n`),
    "a single-quoted condition on the browser step": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        'if': github.event_name == 'push'\n`),
    "a quoted failure ignored on the browser step": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        "continue-on-error": true\n`),
    "a condition with a space before the colon": replaceOnce(`      - name: ${SITE_STEP}\n`, `      - name: ${SITE_STEP}\n        if : github.event_name == 'push'\n`),
    "the browser switch dropped": replaceOnce('          PETALOCK_SITE_BROWSER: "1"\n', '          PETALOCK_SITE_BROWSER: "0"\n'),
    "the UI's packages not installed": inJob("site", (j) => j.replace("        run: npm ci --ignore-scripts\n", "        run: echo skipped\n")),
    "another name": replaceOnce('name: "Site: in a real browser (windows)"', 'name: "Site: in a real browser"'),
    "the step moved to the ui job": (t) => inJob("site", (j) => j.replace(step, ""))(t).replace("      - name: Install dependencies\n", `${step}      - name: Install dependencies\n`),
  });
});

// ---- the plan --------------------------------------------------------------------------------------------------------------

function checkPlanJob(text) {
  const jobs = jobsOf(text);
  const plan = jobs.get("plan");
  assert.ok(plan, "ci.yml has a plan job");
  assert.equal(field(plan, "name"), "CI plan");
  assert.equal(field(plan, "runs-on"), "ubuntu-24.04");
  assert.equal(field(plan, "if"), null, "the plan always runs");
  assert.equal(field(plan, "needs"), null, "the plan waits for nothing");
  assert.match(field(plan, "timeout-minutes") ?? "", /^\d+$/, "a time limit");
  assert.match(plan, /^ {4}outputs:\n {6}heavy: \$\{\{ steps\.plan\.outputs\.heavy \}\}\n {6}event: \$\{\{ steps\.plan\.outputs\.event \}\}\n/m, "the plan's answer and the event it saw are its outputs");
  const steps = stepsOf(plan);
  assert.equal(steps.length, 2, "the plan has a checkout and the planner");
  assertEveryStepRuns(steps, "the plan");
  const [checkout, planner] = steps;
  assert.match(checkout.text, /^ {6}- uses: actions\/checkout@[0-9a-f]{40} # v\d+\n {8}with:\n {10}fetch-depth: 2\n {10}persist-credentials: false\s*$/m, "two commits are fetched (the merge and its first parent), without credentials");
  assert.deepEqual(stepKeys(planner), ["name", "id", "env", "run"]);
  assert.equal(planner.name, "Which checks this change needs");
  assert.match(planner.text, /^ {8}id: plan\n/m, "the step the outputs read");
  assert.match(planner.text, /^ {8}env:\n {10}EVENT: \$\{\{ github\.event_name \}\}\n {10}BASE: \$\{\{ github\.base_ref \}\}\n {8}run: node scripts\/ci-plan\.mjs\s*$/m, "the event and the base arrive as environment values, never pasted into the command");
  assert.ok(!/\$\{\{/.test(planner.text.replace("${{ github.event_name }}", "").replace("${{ github.base_ref }}", "")), "nothing else is interpolated into the planner's step");
}

test("the_plan_job_reads_the_change_and_publishes_the_answer", () => {
  const text = read(CI);
  checkPlanJob(text);
  proves(checkPlanJob, text, {
    "another name": replaceOnce("name: CI plan", "name: Plan"),
    "a condition on the plan": inJob("plan", (j) => j.replace("    runs-on:", "    if: github.event_name == 'pull_request'\n    runs-on:")),
    "the plan waiting for a job": inJob("plan", (j) => j.replace("    runs-on:", "    needs: scan\n    runs-on:")),
    "only the last commit fetched": replaceOnce("          fetch-depth: 2\n", "          fetch-depth: 1\n"),
    "the whole history fetched": replaceOnce("          fetch-depth: 2\n", "          fetch-depth: 0\n"),
    "no depth given": replaceOnce("          fetch-depth: 2\n", ""),
    "the credentials kept": inJob("plan", (j) => j.replace("persist-credentials: false", "persist-credentials: true")),
    "another script": replaceOnce("run: node scripts/ci-plan.mjs", "run: node scripts/other.mjs"),
    "the base pasted into the command": replaceOnce("run: node scripts/ci-plan.mjs", "run: node scripts/ci-plan.mjs ${{ github.base_ref }}"),
    "the event fixed": replaceOnce("          EVENT: ${{ github.event_name }}\n", "          EVENT: pull_request\n"),
    "the base left out": replaceOnce("          BASE: ${{ github.base_ref }}\n", ""),
    "the base from the head": replaceOnce("BASE: ${{ github.base_ref }}", "BASE: ${{ github.head_ref }}"),
    "a condition on the planner step": replaceOnce("      - name: Which checks this change needs\n", "      - name: Which checks this change needs\n        if: github.event_name == 'pull_request'\n"),
    "a quoted condition on the planner step": replaceOnce("      - name: Which checks this change needs\n", "      - name: Which checks this change needs\n        \"if\": github.event_name == 'pull_request'\n"),
    "a failure of the planner ignored": replaceOnce("      - name: Which checks this change needs\n", "      - name: Which checks this change needs\n        continue-on-error: true\n"),
    "a condition on the checkout": inJob("plan", (j) => j.replace("        with:\n          fetch-depth", "        if: success()\n        with:\n          fetch-depth")),
    "the output not published": replaceOnce("      heavy: ${{ steps.plan.outputs.heavy }}\n", ""),
    "the output read from another step": replaceOnce("heavy: ${{ steps.plan.outputs.heavy }}", "heavy: ${{ steps.other.outputs.heavy }}"),
    "the output fixed": replaceOnce("heavy: ${{ steps.plan.outputs.heavy }}", "heavy: \"true\""),
    "the step with no id": replaceOnce("        id: plan\n", ""),
  });
});

// ---- the readers themselves -------------------------------------------------------------------------------------------------

// A reader that skips a job it does not understand would let that job hide from every check above (its condition, its needs, the
// gate's list). So each form GitHub accepts for a job id and a key is read, and any line at job indentation that is not a job's
// own line fails.
const FIXTURE_JOBS = [
  "name: X", "", "jobs:",
  "  plain:", "    runs-on: a", "    steps:", "      - run: x", "",
  '  "double-quoted":', "    runs-on: a", "",
  "  'single-quoted':   # a comment", "    runs-on: a", "",
  "  under_score:", "    runs-on: a", "",
  "  UpperCase:", "    runs-on: a", "",
  "  _leading:", "    runs-on: a", "",
  "  with-dash2 :", '    "if": always()', "    'needs' : [a, b]", "    runs-on: a", "    steps:", "      - name: s", '        "if": github.ref == "x"', "",
].join("\n");

test("the_job_reader_recognises_every_job_key_form", () => {
  const jobs = jobsOf(FIXTURE_JOBS, 7);
  assert.deepEqual([...jobs.keys()], ["plain", "double-quoted", "single-quoted", "under_score", "UpperCase", "_leading", "with-dash2"]);
  // each job's text is its own: nothing folded into the job before it
  assert.ok(!jobs.get("plain").includes("double-quoted"));
  assert.ok(jobs.get("double-quoted").startsWith('  "double-quoted":'));
  assert.ok(jobs.get("under_score").startsWith("  under_score:"));
  const last = jobs.get("with-dash2");
  assert.equal(field(last, "if"), "always()", 'a quoted "if" key is read');
  assert.deepEqual(needsOf(last), ["a", "b"], "a single-quoted needs key, and a space before its colon, are read");
  assert.equal(field(last, "runs-on"), "a");
  const [step] = stepsOf(last);
  assert.deepEqual(stepKeys(step), ["name", "if"], "a quoted step key is read by its name");
  assert.throws(() => assertEveryStepRuns([step, step], "the fixture"), { name: "AssertionError" }, "a step whose condition is a quoted key passed");
  // the real file, with its first job's id quoted, is the same jobs
  const text = read(CI);
  const quoted = replaceOnce("\n  rust:\n", '\n  "rust":\n')(text);
  assert.deepEqual([...jobsOf(quoted).keys()], [...jobsOf(text).keys()]);
  assert.doesNotThrow(() => checkJobIds(quoted));
});

test("the_job_reader_refuses_a_line_it_does_not_understand_at_job_indentation", () => {
  const odd = [
    "  ? complex", "  - item", "   three-spaces:", " one-space:", "\tjob:", "  two words:", "  1starts-with-a-digit:", '  "unterminated:', "  job: { runs-on: a }",
    "  &anchor job:", "  job.dot:", "  job:value", "  *alias", "  !!str job:", "  <<: *shared", "  \"a\"b:",
  ];
  let tried = 0;
  for (const line of odd) {
    const text = FIXTURE_JOBS.replace("  under_score:\n", `${line}\n  under_score:\n`);
    assert.notEqual(text, FIXTURE_JOBS);
    assert.throws(() => jobsOf(text, 6), { name: "AssertionError" }, `a line ${JSON.stringify(line)} was skipped`);
    tried += 1;
  }
  assert.equal(tried, odd.length);
  // the same lines in the real file
  const real = read(CI);
  for (const line of odd) assert.throws(() => checkJobIds(real.replace("\n  ui:\n", `\n${line}\n  ui:\n`)), { name: "AssertionError" }, JSON.stringify(line));
  // a job declared twice, and a line of steps before any job
  assert.throws(() => jobsOf(`${FIXTURE_JOBS}  plain:\n    runs-on: a\n`, 7), /declared twice/);
  assert.throws(() => jobsOf("name: X\n\njobs:\n    runs-on: a\n  plain:\n    runs-on: a\n", 1), { name: "AssertionError" });
  // the jobs block ends at the next top-level key
  const ended = `${FIXTURE_JOBS}\nafter:\n  oddity: 1\n`;
  assert.deepEqual([...jobsOf(ended, 7).keys()].length, 7);
  // and a file with no jobs, or too few, fails
  assert.throws(() => jobsOf("name: X\non: push\n"), { name: "AssertionError" });
  assert.throws(() => jobsOf("name: X\n\njobs:\n  only:\n    runs-on: a\n"), /only 1 jobs/);
});
