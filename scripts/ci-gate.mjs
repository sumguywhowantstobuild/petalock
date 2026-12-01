// The CI gate (CI speed plan, Tasks 2 and 3): the one check a merge will need. ci.yml's `gate` job runs after every other job, even
// when one failed or was cancelled (`if: always()`), and hands this script the `needs` context as JSON in NEEDS:
// `{ "<job id>": { "result": "success" | "failure" | "cancelled" | "skipped", "outputs": { ... } }, ... }`, and the run's own event
// name in EVENT (`github.event_name`).
//
// It passes only when every expected job is there and its result is exactly `success`, with one exception: the heavy jobs (the Rust
// job, the end-to-end job and the installer) may be `skipped`, and only when the plan (ci-plan.mjs) answered `heavy` = "false" for a
// run whose event is `pull_request`. The gate reads the event from its own environment, never from the plan's echo of it, so a push
// or a manual run can never pass with its heavy jobs skipped. A missing job, a job the list does not know, a failure, a
// cancellation, a skip anywhere else, a plan that failed or gave no clear answer, an empty answer and an answer that is not a set
// of jobs all fail, and each job that is not accepted is named. Nothing is let through for being unrecognised: the gate is an
// allow-list.
//
// Trust: a pull request brings its own copy of this script, so on a pull request the gate proves what that pull request's
// files say; main's push run always uses main's own files (the plan's "Trust assumption").
//
//   NEEDS='{"plan":{"result":"success","outputs":{"heavy":"true"}}, ...}' EVENT=push node scripts/ci-gate.mjs
//                                                                  exit 0 all accepted, 1 otherwise

import { pathToFileURL } from "node:url";

/** The ids of ci.yml's jobs the gate waits for: every job but the gate itself (a test keeps this equal to ci.yml). */
export const EXPECTED = ["plan", "rust", "ui", "scan", "site", "e2e", "installer"];

/** The heavy jobs: the ones a light plan may skip. `plan`, `scan`, `ui` and `site` always run. */
export const HEAVY = ["rust", "e2e", "installer"];

const isJobs = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** The plan's answer, `"true"` or `"false"` (exactly, as text), or null when the plan did not give one. */
function planAnswer(needs) {
  const plan = Object.hasOwn(needs, "plan") ? needs.plan : undefined;
  if (!isJobs(plan) || plan.result !== "success") return null;
  const outputs = Object.hasOwn(plan, "outputs") ? plan.outputs : undefined;
  if (!isJobs(outputs) || !Object.hasOwn(outputs, "heavy")) return null;
  return outputs.heavy === "true" || outputs.heavy === "false" ? outputs.heavy : null;
}

/**
 * The verdict on `needs` (the parsed context) for a run of `event`: `{ ok, bad }`, `bad` being one line per job that is not
 * accepted, each starting with the job's id and a colon. Pure: it reads nothing but its arguments, and ignores a prototype's keys.
 */
export function verdict(needs, event) {
  if (!isJobs(needs)) return { ok: false, bad: ["NEEDS: not an object of jobs"] };
  const bad = [];
  const answer = planAnswer(needs);
  // A skip is excused only by a light answer, and the answer itself is refused (named once, as the plan) unless the event is a pull
  // request; with no clear answer nothing is excused, and every skipped heavy job is named.
  const light = answer === "false";
  for (const id of EXPECTED) {
    if (!Object.hasOwn(needs, id)) {
      bad.push(`${id}: missing`);
      continue;
    }
    const entry = needs[id];
    const result = isJobs(entry) && Object.hasOwn(entry, "result") ? entry.result : undefined;
    if (typeof result !== "string") bad.push(`${id}: no result`);
    else if (result === "success") {
      if (id === "plan") {
        if (answer === null) bad.push("plan: no clear answer (heavy is not exactly \"true\" or \"false\")");
        else if (answer === "false" && event !== "pull_request") bad.push(`plan: a light answer outside a pull request (event ${JSON.stringify(event ?? null)}): every job must run`);
      }
    } else if (result === "skipped" && HEAVY.includes(id) && light) continue;
    else bad.push(`${id}: ${JSON.stringify(result)}`);
  }
  for (const id of Object.keys(needs)) {
    if (!EXPECTED.includes(id)) bad.push(`${id}: not a job the gate knows`);
  }
  return { ok: bad.length === 0, bad };
}

/** Runs the gate on an environment; returns the exit code and what to print. */
export function run(env) {
  const raw = env.NEEDS;
  if (typeof raw !== "string" || raw.trim() === "") return { code: 1, err: "CI gate: NEEDS is not set or is empty, so no job was checked" };
  let needs;
  try {
    needs = JSON.parse(raw);
  } catch (error) {
    return { code: 1, err: `CI gate: NEEDS is not JSON (${error.message})` };
  }
  const { ok, bad } = verdict(needs, env.EVENT);
  if (!ok) return { code: 1, err: `CI gate: not every job succeeded:\n${bad.map((line) => `  ${line}`).join("\n")}` };
  const skipped = HEAVY.filter((id) => needs[id].result === "skipped");
  if (skipped.length > 0) return { code: 0, out: `CI gate: light pull request: the plan found every changed file inert, so ${skipped.join(", ")} did not run; the other jobs succeeded` };
  return { code: 0, out: `CI gate: all ${EXPECTED.length} jobs succeeded (${EXPECTED.join(", ")})` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, out, err } = run(process.env);
  if (out) console.log(out);
  if (err) console.error(err);
  process.exitCode = code;
}
