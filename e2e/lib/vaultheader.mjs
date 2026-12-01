// Reads what the end-to-end run's vault.json says about the password slot's key-derivation settings, for the smoke check
// that the release app calibrates new vaults (e2e/specs/thin-path.e2e.mjs). Pure functions, so scripts/test-cost-guard.test.mjs
// tests them without the app: it shows each one fires on a header that is wrong and on one that holds nothing.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The cheapest settings the engine reads (`Argon2Params::FLOOR`): 64 MiB, 3 passes, 4 lanes. */
export const FLOOR = Object.freeze({ memory_kib: 65_536, iterations: 3, parallelism: 4 });

/**
 * The password slot's `{ memory_kib, iterations, parallelism }` from the text of a vault.json. Throws when the text is not
 * a header with exactly one password slot holding settings: a header that holds nothing is never read as "at the floor".
 */
export function passwordSlotSettings(text) {
  let header;
  try {
    header = JSON.parse(text);
  } catch {
    throw new Error("vault.json is not JSON");
  }
  const slots = Array.isArray(header?.slots) ? header.slots.filter((slot) => slot?.type === "password") : [];
  if (slots.length !== 1) throw new Error(`vault.json holds ${slots.length} password slots, expected exactly 1`);
  const kdf = slots[0].kdf;
  if (kdf === null || typeof kdf !== "object") throw new Error("the password slot in vault.json holds no cost settings");
  return { memory_kib: kdf.memory_kib, iterations: kdf.iterations, parallelism: kdf.parallelism };
}

/** Whether `settings` cost more than the floor: calibration grew the memory or the passes. Throws on anything that is not numbers. */
export function isAboveFloor(settings) {
  for (const key of Object.keys(FLOOR)) {
    if (!Number.isInteger(settings?.[key])) throw new Error(`the cost settings are not whole numbers (${key})`);
  }
  return settings.memory_kib > FLOOR.memory_kib || settings.iterations > FLOOR.iterations;
}

/**
 * The `vault.json` of the one vault the run made inside `folder` (each vault is a folder of its own in it). Throws when
 * there is none, or more than one: a run that made nothing, or two, is not the run this check was written for.
 */
export function vaultHeaders(folder, { readdir = (path) => readdirSync(path, { withFileTypes: true }), exists = existsSync } = {}) {
  const found = readdir(folder)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(folder, entry.name, "vault.json"))
    .filter((path) => exists(path));
  if (found.length === 0) throw new Error(`no vault.json in any folder inside ${folder}`);
  if (found.length > 1) throw new Error(`more than one vault.json inside ${folder} (${found.length} found)`);
  return found;
}
