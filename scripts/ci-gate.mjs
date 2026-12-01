// The CI gate (CI speed plan, Task 2): the one check a merge will need. ci.yml's `gate` job runs after every other job, even
// when one failed or was cancelled (`if: always()`), and hands this script the `needs` context as JSON in NEEDS:
// `{ "<job id>": { "result": "success" | "failure" | "cancelled" | "skipped", "outputs": { ... } }, ... }`.
//
// It passes only when every expected job is there and its result is exactly `success`. A missing job, a job the list does not
// know, a failure, a cancellation, a skip, an empty answer and an answer that is not a set of jobs all fail, and each job
// that is not `success` is named. Nothing is let through for being unrecognised: the gate is an allow-list.
//
// Trust: a pull request brings its own copy of this script, so on a pull request the gate proves what that pull request's
// files say; main's push run always uses main's own files (the plan's "Trust assumption").
//
//   NEEDS='{"rust":{"result":"success"}, ...}' node scripts/ci-gate.mjs     exit 0 all succeeded, 1 otherwise

import { pathToFileURL } from "node:url";

/** The ids of ci.yml's jobs the gate waits for: every job but the gate itself (a test keeps this equal to ci.yml). */
export const EXPECTED = ["rust", "ui", "scan", "site", "e2e", "installer"];

const isJobs = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The verdict on `needs` (the parsed context): `{ ok, bad }`, `bad` being one line per job that is not `success`, each starting
 * with the job's id and a colon. Pure: it reads nothing but its argument, and ignores a prototype's keys.
 */
export function verdict(needs) {
  if (!isJobs(needs)) return { ok: false, bad: ["NEEDS: not an object of jobs"] };
  const bad = [];
  for (const id of EXPECTED) {
    if (!Object.hasOwn(needs, id)) {
      bad.push(`${id}: missing`);
      continue;
    }
    const entry = needs[id];
    const result = isJobs(entry) && Object.hasOwn(entry, "result") ? entry.result : undefined;
    if (typeof result !== "string") bad.push(`${id}: no result`);
    else if (result !== "success") bad.push(`${id}: ${JSON.stringify(result)}`);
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
  const { ok, bad } = verdict(needs);
  if (!ok) return { code: 1, err: `CI gate: not every job succeeded:\n${bad.map((line) => `  ${line}`).join("\n")}` };
  return { code: 0, out: `CI gate: all ${EXPECTED.length} jobs succeeded (${EXPECTED.join(", ")})` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, out, err } = run(process.env);
  if (out) console.log(out);
  if (err) console.error(err);
  process.exitCode = code;
}
