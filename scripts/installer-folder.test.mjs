// Plan 5, Task 13f (amended 2026-11-30): Setup installs only into its standard folder. The design is
// docs/design/2026-11-30-installer-folder-amendment.md; its "What changes", "Build notes" and "How it is checked" are what these
// tests pin, each by the requirement it names. Like installer-ui.test.mjs they read the installer's source (the template, hooks.nsh
// and setup-ui.nsh) and the smoke script, which runs only on the runner. A check that compares counts what it found and fails on
// none; each rule below is a function that returns the problems it finds, run on the real file (must find none) and on mutants of
// it (each must find at least one), so a rule that matched nothing would fail.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const code = (text) => text.split("\n").map((line) => line.replace(/^\s*[;#].*$/, "").trimEnd()).filter((line) => line.trim() !== "");
const template = () => read("crates/petalock-desktop/windows/installer.nsi");
const hooks = () => read("crates/petalock-desktop/windows/hooks.nsh");
const ui = () => read("crates/petalock-desktop/windows/setup-ui.nsh");
const smoke = () => read("scripts/installer-smoke.ps1");
const everything = () => [template(), hooks(), ui()].join("\n");
const fn = (text, name) => code(text).join("\n").match(new RegExp(`Function ${name}(?: ;[^\\n]*)?\\n([\\s\\S]*?)\\nFunctionEnd`))?.[1] ?? "";
const section = (name, text = template()) => code(text).join("\n").match(new RegExp(`Section ${name}\\n([\\s\\S]*?)\\nSectionEnd`))?.[1] ?? "";
const check = (name) => smoke().match(new RegExp(`\\$Checks\\["${name}"\\] = \\{\\n([\\s\\S]*?)\\n\\}\\n`))?.[1] ?? "";
const func = (name) => smoke().match(new RegExp(`^function ${name}\\b[^\\n]*\\{\\n([\\s\\S]*?)\\n\\}\\n`, "m"))?.[1] ?? "";
const mutate = (text, from, to) => {
  assert.ok(text.includes(from), `the mutant's anchor is in the file: ${from}`);
  return text.replace(from, to);
};

/**
 * The text with its `!if "${UN}" == "un."` branches resolved for the uninstaller (`un` = "un.") or for Setup (`un` = ""): the
 * uninstaller keeps its own words in the shared helpers, and Setup's are the `!else` branch.
 */
export function resolveUn(text, un) {
  const out = [];
  const stack = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t === '!if "${UN}" == "un."') { stack.push(un === "un."); continue; }
    if (t === "!else" && stack.length) { stack[stack.length - 1] = !stack[stack.length - 1]; continue; }
    if (t === "!endif" && stack.length) { stack.pop(); continue; }
    if (stack.every(Boolean)) out.push(line);
  }
  return out.join("\n");
}

/** Every sentence the amendment adds or changes for the person (also listed in the build report), by where Setup says it. */
export const NEW_WORDS = [
  "Petalock installs only in its standard folder for your account.",
  "A copy of Petalock is registered in another folder.",
  "It must be removed before this one can be installed.",
  "Setup found a damaged Petalock entry for this account and stopped.",
  "Petalock’s folder for your account can’t be used right now.",
  "Close Petalock and any window showing that folder.",
];

// ---------------------------------------------------------------------------------------------------------------------
// 1. The page: no folder field, no Browse, no fresh Options link; the focus and tab order the amendment gives
// ---------------------------------------------------------------------------------------------------------------------
export function noFolderChoiceProblems(files) {
  const problems = [];
  const all = code(files.join("\n")).join("\n");
  for (const gone of ["PetalockHBrowse", "PetalockHOptions", "PetalockHFLab", "PetalockOptionsOpen", "PetalockOnBrowse", "PetalockOnOptions", "SelectFolderDialog", "Browse"]) {
    if (all.includes(gone)) problems.push(`${gone} is still in the installer`);
  }
  if (/"Options"|STR:Options|Hide options|Install folder|Choose another|choose another|Choose a folder/.test(all)) problems.push("words that send a person to choose a folder are still there");
  return problems;
}

test("folder_1_the_page_has_no_folder_field_no_browse_and_no_fresh_options_link", () => {
  // Setup's own text (the uninstaller keeps its refusal words, "Choose another folder", in its branch of the shared helpers).
  assert.deepEqual(noFolderChoiceProblems([template(), resolveUn(hooks(), ""), ui()]), []);
  assert.ok(noFolderChoiceProblems([template(), resolveUn(hooks(), "un."), ui()]).length >= 1, "the uninstaller's own words are the ones that still say it");
  // The check fires on a file that still has each part, and on nothing at all (an empty list finds none, and says so).
  for (const part of ['${NSD_OnClick} $PetalockHBrowse PetalockOnBrowse', 'SendMessage $PetalockHOptions ${WM_SETTEXT} 0 "STR:Options"', 'nsDialogs::SelectFolderDialog "Choose a folder for Petalock" "$INSTDIR"', "Run Setup again and choose another folder under Options."]) {
    assert.ok(noFolderChoiceProblems([everything(), `\n${part}\n`]).length >= 1, `must be found: ${part}`);
  }
  assert.ok(code(everything()).length > 1000, "the check read the installer");
  // What stays: the maintenance links and their box, the Licence link and the read-only field that shows a blocked folder.
  const show = fn(ui(), "PetalockMainShow");
  for (const kept of ['"Other choices"', '"Uninstall Petalock instead…"', '"Licence (MIT)"', "PetalockHField", "PetalockHCopy"]) assert.ok(show.includes(kept), `the page still makes ${kept}`);
});

test("folder_2_focus_and_tab_order_follow_the_amendment", () => {
  const show = fn(ui(), "PetalockMainShow");
  // Creation order is tab order. A new install: Licence, then the wizard's Install and Cancel (nothing before Licence is shown);
  // an installed version: the maintenance link (and its box when shown), then Licence.
  const order = ["PetalockHOther", "PetalockHUninst", "PetalockHCheck", "PetalockHField", "PetalockHCopy", "PetalockHLicence"].map((v) => show.search(new RegExp(`Pop \\$${v}\\b`)));
  assert.ok(order.every((n) => n >= 0), `all controls are created: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "created in tab order, Licence last");
  // A blocked state focuses its own action (Retry or Close, the wizard's button 1); nothing focuses Browse; the box of the
  // remove-first refusal is focused so the in-place update stays one key away; the newer-version screen keeps Cancel.
  const action = fn(ui(), "PetalockFocusAction");
  assert.match(action, /GetDlgItem \$0 \$HWNDPARENT 1/);
  assert.match(action, /SendMessage \$HWNDPARENT 0x28 \$0 1/, "WM_NEXTDLGCTL to the button itself");
  assert.match(show, /\$\{If\} \$PetalockProblem != ""\n\s*\$\{AndIf\} \$PetalockProblem != "added"\n\s*Call PetalockFocusAction\n\s*\$\{EndIf\}/);
  const render = fn(ui(), "PetalockRender");
  // The slot's branch (the last one that names it: the headline's is above it).
  const at = render.lastIndexOf('${ElseIf} $PetalockProblem == "added"');
  const added = render.slice(at, render.indexOf("${ElseIf}", at + 10));
  assert.ok(at > render.indexOf("PETALOCK_MOVE $PetalockHSlot1"), "the slot's branch was found");
  assert.match(added, /\$\{NSD_SetFocus\} \$PetalockHCheck/, "the remove-first refusal focuses its box");
  assert.match(show, /\$\{If\} \$PetalockCase == "newer"\n\s*Call PetalockCancelDefault/);
  assert.ok(!/NSD_SetFocus\} \$PetalockHBrowse/.test(code(everything()).join("\n")));
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. One destination: every assignment of the install folder is the standard path; /D is refused or changes nothing
// ---------------------------------------------------------------------------------------------------------------------
export function destinationProblems(files) {
  const problems = [];
  const all = code(files.join("\n"));
  const assigns = all.filter((line) => /^\s*StrCpy \$INSTDIR\b/.test(line)).map((line) => line.trim());
  if (assigns.length !== 1 || assigns[0] !== "StrCpy $INSTDIR $PetalockStd") problems.push(`$INSTDIR is assigned ${assigns.length} time(s): ${assigns.join(" | ")}; it must be once, from $PetalockStd`);
  const std = all.filter((line) => /^\s*StrCpy \$PetalockStd\b/.test(line)).map((line) => line.trim());
  if (std.length !== 1 || std[0] !== 'StrCpy $PetalockStd "$LOCALAPPDATA\\Programs\\${PRODUCTNAME}"') problems.push(`the standard folder is computed ${std.length} time(s): ${std.join(" | ")}`);
  if (all.some((line) => /\$INSTDIR/.test(line) && /(?:^|\s)(?:ReadRegStr|StrCpy)\s+\$INSTDIR\s+\$\w*(?:Rec|Browse)/.test(line))) problems.push("$INSTDIR is set from a value read back");
  const settle = fn(files.join("\n"), "PetalockSettleDestination");
  if (!settle) return [...problems, "no PetalockSettleDestination"];
  // Review finding 7: NSIS's own default IS the standard folder (InstallDir), so what $INSTDIR holds is compared as it stands, with
  // trailing backslashes taken off and without regard to case (LogicLib's == and != ignore case): there is no placeholder that is
  // exempt, and a /D spelling the old placeholder is a folder like any other, refused.
  if (!/^InstallDir "\$LOCALAPPDATA\\Programs\\\$\{PRODUCTNAME\}"$/m.test(code(files.join("\n")).join("\n"))) problems.push("NSIS's default folder is not the standard folder");
  if (/placeholder/i.test(all.join("\n"))) problems.push("a placeholder is still in the installer");
  if (!/StrCpy \$0 \$INSTDIR\n\s*System::Call 'kernel32::GetCommandLineW\(\) w \.r2'/.test(settle)) problems.push("a /D that was given is not read from the process's own command line (NSIS drops a relative one before .onInit)");
  if (!/\$\{If\} \$5 == "\/D="\n[\s\S]*?StrCpy \$0 \$2 "" \$4\n\s*Goto sd_scanned/.test(settle)) problems.push("the value after /D= is not the one compared");
  if (!/\$\{If\} \$1 == "\\"\n\s*\$\{OrIf\} \$1 == " "\n\s*StrCpy \$0 \$0 -1\n\s*Goto sd_trim/.test(settle)) problems.push("trailing backslashes and spaces are not taken off before the comparison");
  if (!/\$\{If\} \$0 != \$PetalockStd\n\s*StrCpy \$PetalockDGiven 1/.test(settle)) problems.push("a /D that is not the standard folder is not refused");
  if (settle.indexOf("StrCpy $PetalockDGiven 1") > settle.indexOf("StrCpy $INSTDIR $PetalockStd")) problems.push("the folder is replaced before /D was looked at");
  // The rule is a pure function of what was settled: it does not read the registry or a control.
  const rule = fn(files.join("\n"), "PetalockDestinationRule");
  if (!/\$\{If\} \$PetalockDGiven = 1\n\s*StrCpy \$PetalockRefusal "dest"/.test(rule)) problems.push("the rule does not refuse a /D that named another folder");
  if (!/\$\{ElseIf\} \$INSTDIR != \$PetalockStd\n\s*StrCpy \$PetalockRefusal "dest"/.test(rule)) problems.push("the rule does not refuse a folder that is not the standard one");
  if (!/\$PetalockRecState == "other"\n\s*StrCpy \$PetalockRefusal "elsewhere"/.test(rule)) problems.push("the rule does not refuse a copy registered elsewhere");
  if (!/\$PetalockRecState == "damaged"\n\s*StrCpy \$PetalockRefusal "damaged"/.test(rule)) problems.push("the rule does not refuse a damaged entry");
  if (/ReadReg|System::Call|nsDialogs|NSD_/.test(rule)) problems.push("the rule reads something");
  return problems;
}

test("folder_3_every_route_installs_only_in_the_standard_folder_and_a_d_that_names_another_is_refused", () => {
  assert.deepEqual(destinationProblems([template(), hooks(), ui()]), []);
  const text = [template(), hooks(), ui()];
  const mutants = {
    "a second assignment (the old default)": [template().replace("Function .onInit\n", 'Function .onInit\n  StrCpy $INSTDIR "$LOCALAPPDATA\\Programs\\${PRODUCTNAME}"\n'), hooks(), ui()],
    "the folder taken from a /D": [template(), hooks().replace("StrCpy $INSTDIR $PetalockStd", "StrCpy $INSTDIR $0"), ui()],
    "the standard folder spelled differently": [template(), hooks().replace('"$LOCALAPPDATA\\Programs\\${PRODUCTNAME}"', '"$LOCALAPPDATA\\${PRODUCTNAME}"'), ui()],
    "a placeholder exempt from the rule (finding 7)": [template(), hooks().replace("  StrCpy $PetalockDGiven 0\n", '  StrCpy $PetalockDGiven 0\n  ${If} $INSTDIR == "placeholder\\Petalock"\n    StrCpy $INSTDIR $PetalockStd\n  ${EndIf}\n'), ui()],
    "the command line not read, so a relative /D that NSIS drops goes unseen (finding 7)": [template(), hooks().replace("GetCommandLineW()", "GetCommandLineX()"), ui()],
    "NSIS's default is a placeholder, not the standard folder":[template().replace('InstallDir "$LOCALAPPDATA\\Programs\\${PRODUCTNAME}"', 'InstallDir "placeholder\\${PRODUCTNAME}"'), hooks(), ui()],
    "a /D that is another folder accepted": [template(), hooks().replace("StrCpy $PetalockDGiven 1", "StrCpy $PetalockDGiven 0"), ui()],
    "the rule drops the /D refusal": [template(), hooks().replace('StrCpy $PetalockRefusal "dest"', 'StrCpy $PetalockRefusal ""'), ui()],
    "the rule drops the elsewhere refusal": [template(), hooks().replace('StrCpy $PetalockRefusal "elsewhere"', 'StrCpy $PetalockRefusal ""'), ui()],
    "the rule drops the damaged refusal": [template(), hooks().replace('StrCpy $PetalockRefusal "damaged"', 'StrCpy $PetalockRefusal ""'), ui()],
    "the folder replaced before /D is read": [template(), hooks().replace("  StrCpy $PetalockDGiven 0\n", "  StrCpy $PetalockDGiven 0\n  StrCpy $INSTDIR $PetalockStd\n"), ui()],
  };
  for (const [what, files] of Object.entries(mutants)) {
    assert.notDeepEqual(files, text, what);
    assert.ok(destinationProblems(files).length >= 1, `must be refused: ${what}`);
  }
  assert.ok(destinationProblems(["", "", ""]).length >= 1, "no installer at all is refused, not passed");
  // .onInit settles the destination first, before any version decision, and no stock default or remembered-folder step is left.
  const onInit = fn(template(), "\\.onInit");
  assert.ok(onInit.indexOf("Call PetalockSettleDestination") > onInit.indexOf("!insertmacro SetContext"), "after the per-user context ($LOCALAPPDATA)");
  assert.ok(onInit.indexOf("Call PetalockSettleDestination") < onInit.indexOf("Call PetalockDecide"), "before the case is decided");
  assert.ok(onInit.indexOf("Call PetalockQuietRefusal") > onInit.indexOf("Call PetalockSettleDestination") && onInit.indexOf("Call PetalockQuietRefusal") < onInit.indexOf("Call PetalockDecide"), "a quiet refusal is made before any version decision");
  assert.ok(!/RestorePreviousInstallLocation|PLACEHOLDER_INSTALL_DIR/.test(onInit), ".onInit has no default or remembered-folder step of its own");
  assert.ok(!/RestorePreviousInstallLocation|PLACEHOLDER_INSTALL_DIR/.test(code(everything()).join("\n")), "the remembered-folder function and the placeholder are gone");
  // Finding 7: NSIS's default is the standard folder itself; nothing is exempt, so /D spelling the old placeholder is refused (exit 2).
  assert.match(code(template()).join("\n"), /^InstallDir "\$LOCALAPPDATA\\Programs\\\$\{PRODUCTNAME\}"$/m);
  assert.match(check("install_goes_only_to_its_standard_folder"), /placeholder\\Petalock[\s\S]*-ne 2\) \{ throw/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. The remembered folder: read once, early, whatever /D says; the old-uninstaller step uses that checked value
// ---------------------------------------------------------------------------------------------------------------------
export function recordProblems(files) {
  const problems = [];
  const all = code(files.join("\n"));
  const reads = all.filter((line) => /ReadRegStr[^\n]*"InstallLocation"/.test(line));
  if (reads.length !== 2) problems.push(`InstallLocation is read in ${reads.length} places, not two (the uninstaller's own, and Setup's one read)`);
  const read = fn(files.join("\n"), "PetalockReadRecord");
  if (!read) return [...problems, "no PetalockReadRecord"];
  if (!/ReadRegStr \$0 SHCTX "\$\{UNINSTKEY\}" "InstallLocation"/.test(read)) problems.push("Setup's one read is not in PetalockReadRecord");
  const calls = all.filter((line) => /^\s*Call PetalockReadRecord$/.test(line)).length;
  if (calls !== 1) problems.push(`PetalockReadRecord is called ${calls} time(s), not once`);
  if (all.some((line) => /^\s*Call PetalockRecordedLocation$/.test(line))) problems.push("Setup still calls the uninstaller's reader");
  // Told apart: no uninstall key, a key without InstallLocation, a value that cannot be read (Windows' own codes).
  if (!/RegOpenKeyExW\(i 0x80000001, w "\$\{UNINSTKEY\}", i 0, i 0x20019, \*i \.r1\) i \.r0/.test(read)) problems.push("the key is not opened with Windows' own answer");
  if (!/\$\{If\} \$0 = 2\n\s*StrCpy \$PetalockRecState "none"/.test(read)) problems.push("no key is not told from an unreadable one (ERROR_FILE_NOT_FOUND, 2)");
  if (!/RegQueryValueExW\(i r1, w "InstallLocation", i 0, \*i \.r3, i 0, \*i \.r4\) i \.r2/.test(read)) problems.push("a value that is not there is not told from one that cannot be read");
  if (!/\$\{If\} \$2 = 2\n\s*StrCpy \$PetalockRecWhy "The Installed apps entry for Petalock has no install location\."/.test(read)) problems.push("a key without InstallLocation is not its own case");
  if (!/\$\{If\} \$3 <> 1/.test(read)) problems.push("a value that is not text is accepted");
  // HEAD writes the value quoted: the pair is taken off, an opening quote without its closing one is invalid, and no quote is left inside.
  if (!/StrCpy \$1 \$0 1\n\s*\$\{If\} \$1 == '"'/.test(read)) problems.push("an opening quote is not looked for");
  if (!/StrCpy \$1 \$0 1 -1\n\s*\$\{If\} \$1 != '"'\n\s*StrCpy \$PetalockRecWhy[^\n]*\n\s*Goto rec_done/.test(read)) problems.push("an opening quote without a closing one is not invalid");
  if (!/\$\{If\} \$4 == '"'\n\s*StrCpy \$PetalockRecWhy/.test(read)) problems.push("a quote inside the folder is not invalid");
  if (!/\$\{If\} \$0 == ""\n\s*StrCpy \$PetalockRecWhy[^\n]*\n\s*Goto rec_done/.test(read)) problems.push("a value with no folder in it is not damaged");
  if (!/\$\{If\} \$0 == \$PetalockStd\n\s*StrCpy \$PetalockRecState "std"\n\s*\$\{Else\}\n\s*StrCpy \$PetalockRecState "other"/.test(read)) problems.push("the folder is not compared with the standard one");
  // Review finding 8: text that names no usable absolute folder is damaged, never "another folder": a drive letter, a colon and a
  // backslash with more after them, and no character a folder's name cannot hold. The check comes before the comparison.
  if (!/\$\{If\} \$2 != ":"\n\s*\$\{OrIf\} \$3 != "\\"\n\s*\$\{OrIf\} \$4 < 3\n\s*StrCpy \$PetalockRecWhy "The install location in the Installed apps entry is not a usable folder\."/.test(read)) problems.push("a relative or too short name is not damaged");
  if (!/\$\{If\} \$4 == "\/"\n\s*\$\{OrIf\} \$4 == "\?"\n\s*\$\{OrIf\} \$4 == "\*"\n\s*\$\{OrIf\} \$4 == "<"\n\s*\$\{OrIf\} \$4 == ">"\n\s*\$\{OrIf\} \$4 == "\|"\n\s*StrCpy \$PetalockRecWhy "The install location in the Installed apps entry is not a usable folder\."/.test(read)) problems.push("a character a folder's name cannot hold is not damaged");
  if (!/rec_drive:/.test(read) || !/ABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(read)) problems.push("a first character that is not a drive letter is not damaged");
  if (read.indexOf("is not a usable folder") > read.indexOf("StrCpy $PetalockRecState \"std\"")) problems.push("the usable-folder check comes after the folder was classified");
  // The mode and the old uninstaller use the one read; nothing is read again, and the folder acted on is the computed one.
  const setMode = (files.join("\n").match(/Function \$\{UN\}PetalockSetMode\n([\s\S]*?)\nFunctionEnd/) ?? [])[1] ?? "";
  if (!/!else\n\s*\$\{If\} \$PetalockRecState == "std"\n\s*StrCpy \$PetalockMode "maint"/.test(code(setMode).join("\n"))) problems.push("Setup's mode is not taken from the one read");
  const before = fn(files.join("\n"), "PetalockBeforeOldUninstaller");
  if (/Recorded|ReadRegStr/.test(before)) problems.push("the old-uninstaller step reads the record again");
  if (!/\$\{If\} \$PetalockRecState != "std"\n\s*StrCpy \$PetalockWhy "unregistered"/.test(before)) problems.push("the old uninstaller can run for a record that is not the standard folder");
  if (!/StrCpy \$4 \$PetalockStd/.test(before)) problems.push("the old uninstaller's folder is not the computed one");
  return problems;
}

test("folder_4_the_record_is_read_once_early_and_every_use_takes_that_one_read", () => {
  const text = [template(), hooks(), ui()];
  assert.deepEqual(recordProblems(text), []);
  const mutants = {
    "a second read in the old-uninstaller step": [template(), hooks().replace("  StrCpy $4 $PetalockStd\n", '  Call PetalockRecordedLocation\n  StrCpy $4 $PetalockStd\n'), ui()],
    "the mode read from the registry again": [template(), mutate(hooks(), '${If} $PetalockRecState == "std"\n    StrCpy $PetalockMode "maint"', 'Call PetalockRecordedLocation\n  ${If} $PetalockA != ""\n    StrCpy $PetalockMode "maint"'), ui()],
    "a missing key taken for an unreadable one": [template(), hooks().replace('StrCpy $PetalockRecState "none"', 'StrCpy $PetalockRecState "damaged"'), ui()],
    "an unclosed quote accepted": [template(), hooks().replace("${If} $1 != '\"'", "${If} 0 = 1"), ui()],
    "a quote left inside accepted": [template(), hooks().replace("${If} $4 == '\"'", "${If} 0 = 1"), ui()],
    "a missing InstallLocation accepted": [template(), hooks().replace("${If} $2 = 2", "${If} 0 = 1"), ui()],
    "the old uninstaller run for any record": [template(), hooks().replace('${If} $PetalockRecState != "std"', "${If} 0 = 1"), ui()],
    "read twice": [template().replace("Call PetalockDecide\n", "Call PetalockReadRecord\n  Call PetalockDecide\n"), hooks(), ui()],
    "a value read back and used as the folder": [template(), hooks().replace("  StrCpy $4 $PetalockStd\n", "  StrCpy $4 $PetalockA\n"), ui()],
    "a relative name taken for another folder (finding 8)": [template(), mutate(hooks(), '${If} $2 != ":"\n  ${OrIf} $3 != "\\"\n  ${OrIf} $4 < 3', "${If} 0 = 1"), ui()],
    "an illegal character taken for another folder (finding 8)": [template(), hooks().replace('${OrIf} $4 == "|"', '${OrIf} $4 == "~"'), ui()],
    "a first character that is no drive letter (finding 8)": [template(), hooks().replace("rec_drive:", "rec_other:"), ui()],
  };
  for (const [what, files] of Object.entries(mutants)) {
    assert.notDeepEqual(files, text, what);
    assert.ok(recordProblems(files).length >= 1, `must be refused: ${what}`);
  }
  assert.ok(recordProblems(["", "", ""]).length >= 1, "no installer at all is refused, not passed");
  // Early: before the case is chosen, whatever /D says (the read is in the settling function, which runs first).
  assert.match(fn(hooks(), "PetalockSettleDestination"), /Call PetalockReadRecord\n\s*Call PetalockDestinationRule/);
  // The case is not decided at all for a record that is refused (no version decision is made).
  // Finding 10: a standard InstallLocation (the cached `std` state, which the folder guard treats as maintenance) enters the version
  // decision too, with the unknown-version case when nothing says which version: the page never shows "Install" over an installation.
  assert.match(fn(ui(), "PetalockDecide"), /\$\{If\} \$PetalockRefusal != ""\n\s*StrCpy \$0 ""\n\s*StrCpy \$1 ""\n\s*\$\{ElseIf\} \$PetalockRecState == "std"\n\s*\$\{AndIf\} "\$0\$1" == ""\n\s*StrCpy \$0 "installed"\n\s*\$\{EndIf\}\n\s*\$\{If\} "\$0\$1" != ""\n/);
  assert.match(fn(ui(), "PetalockDecide"), /\$\{If\} \$PetalockOldVer == ""\n\s*StrCpy \$PetalockCase "unknown"/);
  // Setup's reader of the old kind is not compiled (only the uninstaller's), so nothing can still call it.
  assert.match(hooks(), /!if "\$\{UN\}" == "un\."\nFunction \$\{UN\}PetalockRecordedLocation/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. The volume the standard folder is really on: permissions and free space
// ---------------------------------------------------------------------------------------------------------------------
export function volumeProblems(files) {
  const problems = [];
  const vol = fn(files.join("\n"), "PetalockCheckVolume");
  if (!vol) return ["no PetalockCheckVolume"];
  if (vol.indexOf("Call PetalockResolve") < 0 || vol.indexOf("Call PetalockResolve") > vol.indexOf("GetVolumePathNameW")) problems.push("the volume is not asked of the place the folder really is");
  if (!/GetVolumePathNameW\(w "\$PetalockA", w \.r1, i \$\{NSIS_MAX_STRLEN\}\) i \.r0/.test(vol)) problems.push("the volume's root is not asked of Windows (through the nearest existing parent)");
  if (!/GetVolumeInformationW\(w r1, p 0, i 0, p 0, p 0, \*i \.r2, p 0, i 0\) i \.r0/.test(vol)) problems.push("the volume's flags are not asked");
  if (!/IntOp \$2 \$2 & 8/.test(vol)) problems.push("FILE_PERSISTENT_ACLS (8) is not tested");
  if (!/\$\{If\} \$0 = 0\n\s*Goto vol_done/.test(vol)) problems.push("a volume that cannot be told is not refused");
  // Review finding 1: PetalockResolve leaves the folder's attributes in $PetalockR, so the result is reset to 0 right after it, and
  // the only 1 is the one set when the flags say the volume keeps permissions; the caller accepts nothing but an explicit 1.
  if (!/Call PetalockResolve\n\s*StrCpy \$PetalockR 0\n/.test(vol)) problems.push("the result is not reset after the resolution (the folder's attributes would survive as a pass)");
  const ones = vol.split("\n").filter((line) => /StrCpy \$PetalockR 1\b/.test(line));
  if (ones.length !== 1 || vol.indexOf("StrCpy $PetalockR 1") < vol.indexOf("IntOp $2 $2 & 8")) problems.push("the result is 1 somewhere but after the permissions flag was found set");
  const dest = fn(files.join("\n"), "PetalockCheckDestination");
  if (!/Call PetalockCheckVolume\n\s*\$\{If\} \$PetalockR <> 1\n\s*StrCpy \$PetalockProblem "folder"/.test(dest)) problems.push("the page's checks do not refuse everything but an explicit yes for the volume");
  const all = fn(files.join("\n"), "PetalockCheckAll");
  if (!/GetDiskFreeSpaceExW\(w "\$PetalockVolRoot"/.test(all)) problems.push("the free space is not asked of the volume the folder is on");
  if (/StrCpy \$0 \$INSTDIR 3/.test(all)) problems.push("the free space is asked of the drive letter that is spelled");
  return problems;
}

test("folder_5_permissions_and_free_space_use_the_volume_the_standard_folder_is_really_on", () => {
  const text = [template(), hooks(), ui()];
  assert.deepEqual(volumeProblems(text), []);
  const mutants = {
    "no flags test": [template(), hooks().replace("IntOp $2 $2 & 8", "IntOp $2 $2 & 0"), ui()],
    "the drive letter that is spelled": [template(), hooks(), ui().replace('GetDiskFreeSpaceExW(w "$PetalockVolRoot"', 'GetDiskFreeSpaceExW(w "$0"')],
    "the spelled path, not where it is": [template(), hooks().replace("  Call PetalockResolve\n", "  ; not resolved\n"), ui()],
    "the result not reset after the resolution (finding 1)": [template(), mutate(hooks(), "  StrCpy $PetalockR 0\n  ${If} $PetalockA == \"\"", "  ${If} $PetalockA == \"\""), ui()],
    "only an explicit zero refused (finding 1)": [template(), hooks(), ui().replace("${If} $PetalockR <> 1\n    StrCpy $PetalockProblem \"folder\"", "${If} $PetalockR = 0\n    StrCpy $PetalockProblem \"folder\"")],
    "no refusal for a volume without permissions": [template(), hooks(), ui().replace('StrCpy $PetalockProblem "folder"\n    StrCpy $PetalockDetail "Petalock’s folder is on a volume', 'StrCpy $PetalockProblem ""\n    StrCpy $PetalockDetail "Petalock’s folder is on a volume')],
  };
  for (const [what, files] of Object.entries(mutants)) assert.ok(volumeProblems(files).length >= 1, `must be refused: ${what}`);
  assert.ok(volumeProblems(["", "", ""]).length >= 1, "no installer at all is refused, not passed");
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. The same rule everywhere: the main page's leave, "Uninstall Petalock instead", and before each section that changes anything
// ---------------------------------------------------------------------------------------------------------------------
export function sameRuleProblems(templateText, uiText, hooksText) {
  const problems = [];
  const dest = fn(uiText, "PetalockCheckDestination");
  if (!/Call PetalockDestinationRule/.test(dest) || !/Call PetalockGuardFolder/.test(dest) || !/Call PetalockCheckVolume/.test(dest)) problems.push("PetalockCheckDestination does not run the rule, the guard and the volume check");
  if (!/Call PetalockCheckDestination/.test(fn(uiText, "PetalockCheckAll"))) problems.push("the page's checks do not run the destination rule (so neither does .onInit, nor the page when it is left)");
  if (!/Call PetalockCheckAll/.test(fn(uiText, "PetalockMainLeave"))) problems.push("the page's leave does not check");
  const instead = fn(uiText, "PetalockOnUninstallInstead");
  const at = instead.indexOf("Call PetalockCheckDestination");
  if (at < 0 || at > instead.indexOf("Call PetalockBeforeOldUninstaller")) problems.push("\"Uninstall Petalock instead\" does not run the destination rule before it starts the old uninstaller");
  if (!/Call PetalockCheckDestination\n\s*\$\{If\} \$PetalockProblem != ""\n\s*Call PetalockRender\n\s*Return/.test(instead)) problems.push("\"Uninstall Petalock instead\" does not stop on a refusal");
  const steps = { PetalockRemoveOld: null, WebView2: "webview2", Install: "files" };
  for (const name of Object.keys(steps)) {
    const body = section(name, templateText).split("\n");
    const first = body[0]?.trim() ?? "";
    // The removal section's check is made for the step about to begin: the removal when it will run, else WebView2.
    const starts = name === "PetalockRemoveOld"
      ? /^\$\{If\} \$PetalockRemoveFirst = 1$/.test(first) && /!insertmacro PETALOCK_SECTION_CHECK remove_old/.test(body.slice(0, 6).join("\n")) && /!insertmacro PETALOCK_SECTION_CHECK webview2/.test(body.slice(0, 6).join("\n"))
      : /^!insertmacro PETALOCK_SECTION_CHECK (webview2|files)$/.test(first);
    if (!starts) problems.push(`Section ${name} does not start with the destination rule`);
  }
  const macro = code(uiText).join("\n").match(/!macro PETALOCK_SECTION_CHECK STEP\n([\s\S]*?)\n!macroend/)?.[1] ?? "";
  if (!/StrCpy \$PetalockStep "\$\{STEP\}"\n\s*Call PetalockSectionCheck\n\s*\$\{If\} \$PetalockFailStep != ""\n\s*Return\n\s*\$\{EndIf\}/.test(macro)) problems.push("the section check's macro does not call the check and return on a failure");
  const sc = fn(uiText, "PetalockSectionCheck");
  if (!/Call PetalockCheckDestination/.test(sc)) problems.push("the section check does not run the destination rule");
  if (!/Call PetalockEnsureNotRunning/.test(sc)) problems.push("the section check no longer asks that Petalock is not running");
  void hooksText;
  return problems;
}

test("folder_6_the_rule_runs_when_the_page_is_left_before_uninstall_instead_and_before_each_section", () => {
  assert.deepEqual(sameRuleProblems(template(), ui(), hooks()), []);
  const mutants = {
    "a section without the check": sameRuleProblems(template().replace("!insertmacro PETALOCK_SECTION_CHECK webview2", "; removed"), ui(), hooks()),
    "the install section without the check": sameRuleProblems(template().replace("!insertmacro PETALOCK_SECTION_CHECK files", "; removed"), ui(), hooks()),
    "uninstall instead without the rule": sameRuleProblems(template(), ui().replace("Call PetalockCheckDestination\n  ${If} $PetalockProblem != \"\"\n    Call PetalockRender\n    Return\n  ${EndIf}\n  Call PetalockBeforeOldUninstaller", "Call PetalockBeforeOldUninstaller"), hooks()),
    "the page's checks without the rule": sameRuleProblems(template(), ui().replace("  Call PetalockCheckDestination\n  ${If} $PetalockProblem != \"\"\n    Goto check_done", "  ; removed\n  ${If} $PetalockProblem != \"\"\n    Goto check_done"), hooks()),
    "the check that does not return": sameRuleProblems(template(), ui().replace("    Return\n  ${EndIf}\n!macroend", "  ${EndIf}\n!macroend"), hooks()),
  };
  for (const [what, found] of Object.entries(mutants)) assert.ok(found.length >= 1, `must be refused: ${what}`);
  assert.ok(sameRuleProblems("", "", "").length >= 3, "no installer at all is refused, not passed");
  // The guard of Task 1 is still the guard of the standard folder (no link or junction, not Petalock's data, not a vault, provably
  // empty for a new install, the recorded installation for maintenance): it is called with the folder in $INSTDIR, which is the standard one.
  assert.match(fn(ui(), "PetalockCheckDestination"), /StrCpy \$PetalockA \$INSTDIR\n\s*Call PetalockGuardFolder/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. Refusals: the routes Task 1's refusals take, before any change; late failures follow the failure layout
// ---------------------------------------------------------------------------------------------------------------------
test("folder_7_a_quiet_refusal_ends_with_code_2_and_a_fixed_path_free_line_before_any_change", () => {
  const quiet = fn(ui(), "PetalockQuietRefusal");
  assert.match(quiet, /\$\{If\} \$PetalockRefusal == ""\n\s*Return\n\s*\$\{EndIf\}/);
  assert.match(quiet, /\$\{If\} \$\{Silent\}\n\s*\$\{OrIf\} \$PassiveMode = 1\n\s*SetErrorLevel 2/);
  assert.match(quiet, /Abort/);
  const lines = [...quiet.matchAll(/PETALOCK_CONSOLE "([^"]*)"/g)].map((m) => m[1]);
  assert.equal(lines.length, 3, "one fixed line for each reason (dest, elsewhere, damaged)");
  assert.deepEqual(lines, [
    "Petalock installs only in its standard folder for your account. Nothing was changed.",
    "A copy of Petalock is registered in another folder and must be removed before this one can be installed. Nothing was changed.",
    "Setup found a damaged Petalock entry for this account and stopped. Nothing was changed.",
  ]);
  for (const line of lines) assert.ok(!/\$|[A-Z]:\\/.test(line), `names no folder: ${line}`);
  // Quiet runs refuse before the shared preflight and before anything is decided.
  const onInit = fn(template(), "\\.onInit");
  assert.ok(onInit.indexOf("Call PetalockQuietRefusal") < onInit.indexOf("Call PetalockPreflight"));
});

test("folder_8_a_window_shows_each_refusal_with_its_own_words_and_a_close", () => {
  const render = fn(ui(), "PetalockRender");
  for (const [problem, headline, slot] of [
    ["dest", "Petalock installs only in its standard folder", "Petalock installs only in its standard folder for your account."],
    ["elsewhere", "Petalock is registered in another folder", "A copy of Petalock is registered in another folder. It must be removed before this one can be installed."],
    ["damaged", "Setup found a damaged Petalock entry", "Setup found a damaged Petalock entry for this account and stopped."],
    ["folder", "Petalock’s folder can’t be used right now", "Petalock’s folder for your account can’t be used right now."],
  ]) {
    assert.match(render, new RegExp(`\\$PetalockProblem == "${problem}"\\n\\s*StrCpy \\$PetalockB "${headline}"`), `${problem}: its headline`);
    assert.ok(render.includes(`"STR:${slot}`), `${problem}: its words, without a path`);
  }
  // Close, not Install or Retry, and it ends Setup with the refusal's code.
  assert.match(render, /\$\{ElseIf\} \$PetalockProblem == "dest"\n\s*\$\{OrIf\} \$PetalockProblem == "elsewhere"\n\s*\$\{OrIf\} \$PetalockProblem == "damaged"\n\s*\$\{OrIf\} \$PetalockProblem == "folder"\n\s*StrCpy \$PetalockB "Close"/);
  const leave = fn(ui(), "PetalockMainLeave");
  assert.match(leave, /\$\{If\} \$PetalockProblem == "dest"\n\s*\$\{OrIf\} \$PetalockProblem == "elsewhere"\n\s*\$\{OrIf\} \$PetalockProblem == "damaged"\n\s*\$\{OrIf\} \$PetalockProblem == "folder"\n\s*SetErrorLevel 2\n\s*Quit\n\s*\$\{EndIf\}/);
  assert.ok(leave.indexOf("SetErrorLevel 2") < leave.indexOf("Call PetalockCheckAll"), "Close ends Setup before any check is asked again");
  // Retry is only for what the person can fix: write and space (and running).
  assert.match(render, /\$\{If\} \$PetalockProblem == "space"\n\s*\$\{OrIf\} \$PetalockProblem == "running"\n\s*\$\{OrIf\} \$PetalockProblem == "write"\n\s*StrCpy \$PetalockB "Retry"/);
  // A damaged entry has Copy details beside its details field, the same copy the failure page has.
  assert.match(render, /\$PetalockProblem == "damaged"[\s\S]*ShowWindow \$PetalockHCopy \$\{SW_SHOW\}/);
  assert.match(code(fn(ui(), "PetalockMainShow")).join("\n"), /\$\{NSD_OnClick\} \$PetalockHCopy PetalockOnCopy/);
  // The damaged entry's words are its own (never the registered-elsewhere ones), and the details say what was wrong without a path.
  const read = fn(hooks(), "PetalockReadRecord");
  const whys = [...read.matchAll(/StrCpy \$PetalockRecWhy "([^"]*)"/g)].map((m) => m[1]);
  assert.ok(whys.length >= 5, `${whys.length} damaged-entry details found`);
  for (const why of whys) assert.ok(!/another folder|\\/.test(why), `a detail with no path and not the elsewhere words: ${why}`);
});

test("folder_9_a_refusal_found_late_follows_the_failure_layout_and_says_what_was_changed", () => {
  const sc = fn(ui(), "PetalockSectionCheck");
  assert.match(sc, /\$\{If\} \$PetalockFailStep != ""\n\s*Return\n\s*\$\{EndIf\}/, "a step that already failed is not checked again");
  assert.match(sc, /Call PetalockCheckDestination\n\s*\$\{If\} \$PetalockProblem != ""\n\s*StrCpy \$PetalockRefused 1\n\s*Call PetalockFailed\n\s*Return\n\s*\$\{EndIf\}/);
  // The step is the one that was about to begin; in the first section it is the removal only when it is going to run.
  const remove = section("PetalockRemoveOld");
  assert.match(remove.split("\n").slice(0, 6).join("\n"), /\$\{If\} \$PetalockRemoveFirst = 1\n\s*\$\{AndIf\} \$UpdateMode <> 1\n\s*!insertmacro PETALOCK_SECTION_CHECK remove_old\n\s*\$\{Else\}\n\s*!insertmacro PETALOCK_SECTION_CHECK webview2\n\s*\$\{EndIf\}/);
  // A quiet run: a non-zero exit, a console line that says what was already changed, and no launch (/R is not honoured: /P quits,
  // /S aborts, and .onInstSuccess never runs).
  const failed = fn(ui(), "PetalockFailed");
  assert.match(failed, /SetErrorLevel 2/);
  assert.match(failed, /\$\{If\} \$PetalockRefused = 1/);
  const lines = [...failed.matchAll(/PETALOCK_CONSOLE "([^"]*)"/g)].map((m) => m[1]);
  assert.ok(lines.some((l) => /already been removed/.test(l)) && lines.some((l) => /Nothing of Petalock was changed/.test(l)), `both cases are said: ${lines}`);
  // Finding 11: a quiet run that had installed Microsoft WebView2 (the shared runtime, the only step a quiet run can have done before
  // the files section) says so, in its own line; it is the reachable case, since remove-first is not available quietly.
  assert.match(failed, /\$\{ElseIf\} \$PetalockWv == "got"\n\s*!insertmacro PETALOCK_CONSOLE "Setup stopped: Petalock's folder for your account cannot be used\. Nothing of Petalock was changed\. Setup had already installed Microsoft WebView2\."/);
  assert.equal(lines.length, 4, "four lines: removed, WebView2 only, nothing changed, and the old generic one");
  for (const line of lines) assert.ok(!/\$|[A-Z]:\\/.test(line), `names no folder: ${line}`);
  assert.match(failed, /\$\{If\} \$PassiveMode = 1\n\s*Quit\n\s*\$\{EndIf\}\n\s*Abort/);
  // A window: the failure page, never the receipt or Open Petalock (Finish does not start the program after a failure).
  const end = fn(ui(), "PetalockEndShow");
  assert.match(end, /\$\{If\} \$PetalockFailStep != ""[\s\S]*\$\{If\} \$PetalockRefused = 1/);
  assert.match(fn(ui(), "PetalockEndLeave"), /\$\{If\} \$PetalockFailStep == ""/);
  // A refused step is Not started (it never began), not Failed; the steps before it that ran are Done.
  assert.match(fn(ui(), "PetalockFailRows"), /\$\{If\} \$PetalockRefused = 1\n\s*\$\{Else\}\n\s*StrCpy \$PetalockB "failed"\n\s*Call PetalockRowAs\n\s*\$\{EndIf\}/);
  assert.ok(end.includes("The earlier version was already removed"), "the page says the earlier version was removed when it was");
});

// ---------------------------------------------------------------------------------------------------------------------
// 7. After remove-first, a failed new install, and the recovery words
// ---------------------------------------------------------------------------------------------------------------------
test("folder_10_after_remove_first_the_replacement_is_a_new_install_checked_before_any_file_is_written", () => {
  const remove = section("PetalockRemoveOld");
  const run = remove.indexOf("ExecWait '$R1' $0");
  const after = remove.indexOf("Call PetalockAfterRemoval");
  const done = remove.indexOf("!insertmacro PETALOCK_DONE remove_old");
  assert.ok(run > 0 && after > run && done > after, "the state is checked after the old uninstaller and before the step is Done");
  assert.match(remove, /Call PetalockAfterRemoval\n\s*\$\{If\} \$PetalockR <> 1\n\s*!insertmacro PETALOCK_FAILED_AS_IS remove_old\n\s*Return\n\s*\$\{EndIf\}/);
  const fnBody = fn(ui(), "PetalockAfterRemoval");
  // Finding 5: the key itself is probed in the installer's registry view, and only "not found" (2) lets the replacement go on as a new
  // install; a key that opens, or one that cannot be asked (access denied), stops it. No value is read, so nothing reads InstallLocation again.
  assert.match(fnBody, /RegOpenKeyExW\(i 0x80000001, w "\$\{UNINSTKEY\}", i 0, i 0x20019, \*i \.r1\) i \.r0/);
  assert.match(fnBody, /\$\{If\} \$0 = 0\n\s*System::Call 'advapi32::RegCloseKey\(i r1\)'\n\s*StrCpy \$PetalockDetail[^\n]*\n\s*Goto after_done\n\s*\$\{EndIf\}\n\s*\$\{If\} \$0 <> 2\n\s*StrCpy \$PetalockDetail[^\n]*\n\s*Goto after_done/);
  assert.ok(!/ReadRegStr|InstallLocation/.test(fnBody), "no value is read: the entry's InstallLocation is read once, at the start");
  // The standard folder empty or gone (the guard as a new install), and the case switches only after the key is proved gone.
  assert.match(fnBody, /StrCpy \$PetalockRecState "none"\n\s*Call PetalockSetMode\n\s*StrCpy \$PetalockA \$INSTDIR\n\s*Call PetalockGuardFolder/);
  assert.ok(fnBody.indexOf("RegOpenKeyExW") < fnBody.indexOf('StrCpy $PetalockRecState "none"'), "the state switches after the key was proved gone");
  // Finding 6: PetalockGuardFolder leaves scratch in $PetalockR, so every refusal returns 0 explicitly, and the answer is a plain 1 only at the end.
  assert.match(fnBody, /\$\{If\} \$PetalockWhy != ""\n\s*StrCpy \$PetalockDetail[^\n]*\n\s*StrCpy \$PetalockR 0\n\s*Goto after_done\n\s*\$\{EndIf\}\n\s*StrCpy \$PetalockR 1\n\s*after_done:/);
  // ...and the removal of the old program is a fact of its own, recorded when the old uninstaller proved done, apart from permission to go on.
  assert.ok(!/PetalockRemoved/.test(fnBody), "the function answers one question only: may the replacement start");
  assert.match(remove, /RMDir "\$4"\n\s*\$\{EndIf\}\n\s*StrCpy \$PetalockRemoved 1\n\s*Call PetalockAfterRemoval/);
  assert.equal((code(everything()).join("\n").match(/StrCpy \$PetalockRemoved 1/g) ?? []).length, 1, "the flag is set once");
  // The old uninstaller's folder and its clean-up are the computed standard path ($4 is that), never a value read back.
  assert.match(code(template()).join("\n"), /Delete "\$4\\uninstall\.exe"\n\s*RMDir "\$4"/);
  // Section Install then checks the mode again: fresh, so the rollback treats it as a new install.
  assert.match(section("Install").split("\n").slice(0, 2).join("\n"), /PETALOCK_SECTION_CHECK files/);
});

test("folder_11_a_failed_new_install_takes_out_the_entry_it_wrote_so_a_retry_does_not_meet_a_damaged_one", () => {
  const roll = fn(template(), "PetalockRollBackFreshFiles");
  const guard = roll.indexOf('${If} $PetalockWroteFiles != 1');
  const del = roll.indexOf('DeleteRegKey SHCTX "${UNINSTKEY}"');
  assert.ok(guard > 0 && del > guard, "only a fresh attempt that began to write removes its own entry");
  assert.ok(roll.indexOf('${If} $PetalockMode != "fresh"') < guard, "never an update's (recorded) entry");
  // Finding 4: DeleteRegKey's answer is not trusted. The key itself is probed afterwards (only "not found", 2, is gone), and a key that is
  // still there, or cannot be asked, keeps the rollback from being reported complete: it sits with the file checks that clear the claim.
  const claim = roll.lastIndexOf("StrCpy $PetalockRolledBack 1");
  const probe = roll.indexOf("RegOpenKeyExW(i 0x80000001");
  assert.ok(claim > del && probe > claim, "the entry's key is probed after the claim is made, with the proof of every file");
  assert.match(roll.slice(probe), /\$\{If\} \$0 = 0\n\s*System::Call 'advapi32::RegCloseKey\(i r1\)'\n\s*StrCpy \$PetalockRolledBack 0\n\s*\$\{ElseIf\} \$0 <> 2\n\s*StrCpy \$PetalockRolledBack 0\n\s*\$\{EndIf\}/);
  assert.match(roll, /Push \$0\n\s*Push \$1/, "the helper keeps the caller's registers");
  assert.match(roll, /Pop \$1\n\s*Pop \$0$/, "and gives them back at the end (the early returns come before it is pushed)");
  // The two callers that follow a registry write call it before the failure is recorded (unchanged), plus .onInstFailed.
  assert.equal([...code(template()).join("\n").matchAll(/Call PetalockRollBackFreshFiles/g)].length, 3);
});

test("folder_12_an_occupied_folder_and_an_incomplete_rollback_say_what_the_person_can_do_without_a_path", () => {
  const words = ui();
  const recovery = "Close Petalock and any window showing its folder, remove Petalock from Installed apps if it is listed, then run Setup again.";
  const end = fn(words, "PetalockEndShow");
  // Both incomplete-rollback cases (a refused entry, a file that could not be written) carry the recovery words and no "Options".
  const fresh = [...end.matchAll(/\$\{ElseIf\} \$PetalockMode == "fresh"\n\s*!insertmacro PETALOCK_LABEL \$PetalockHSlot1 \$PetalockInner 24 236 452 38 0x54000080 \$PetalockFBody "([^"]*)"/g)].map((m) => m[1]);
  assert.equal(fresh.length, 2, "the two incomplete-rollback sentences");
  for (const s of fresh) {
    assert.ok(s.includes(recovery), `the recovery words are in: ${s}`);
    assert.ok(!/Options|another folder/.test(s), "no way to choose another folder");
  }
  // An occupied standard folder (refused before anything changes): the same advice, said on the page, in the folder's own words.
  const render = fn(words, "PetalockRender");
  assert.ok(render.includes("Petalock’s folder for your account can’t be used right now. Close Petalock and any window showing that folder. If Petalock is listed in Installed apps, remove it there, then run Setup again."));
  // Setup's own refusal box (only reached from the old uninstaller's step) no longer says to choose another folder; the uninstaller's
  // own box keeps its words (it is compiled with them, and its refusal text is unchanged).
  const refuse = (hooks().match(/Function \$\{UN\}PetalockRefuseFolder\n([\s\S]*?)\nFunctionEnd/) ?? [])[1] ?? "";
  assert.match(refuse, /!if "\$\{UN\}" == "un\."\n[^\n]*MessageBox[^\n]*Choose another folder\.[^\n]*\n\s*!else\n[^\n]*MessageBox[^\n]*Petalock’s folder for your account can’t be used right now\.[^\n]*Nothing was changed\.[^\n]*\n\s*!endif/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 8. The standalone uninstaller is as it was: Setup's new reasons are not compiled into it
// ---------------------------------------------------------------------------------------------------------------------
/** The text the uninstaller gets from the shared macro: `!if "${UN}" == "un."` branches resolved for it, ${UN} filled in. */
export function uninstallerText(hooksText, un = "un.") {
  const macro = hooksText.match(/!macro PETALOCK_COMMON UN\n([\s\S]*?)\n!macroend/)?.[1] ?? "";
  const out = [];
  const stack = [];
  for (const line of macro.split("\n")) {
    const t = line.trim();
    if (t === '!if "${UN}" == "un."') { stack.push({ on: un === "un.", seen: true }); continue; }
    if (t === "!else" && stack.length) { stack.at(-1).on = !stack.at(-1).on; continue; }
    if (t === "!endif" && stack.length) { stack.pop(); continue; }
    if (stack.every((f) => f.on)) out.push(line.replaceAll("${UN}", un));
  }
  return out.join("\n");
}

test("folder_13_the_standalone_uninstaller_keeps_its_rule_and_its_words", () => {
  const un = uninstallerText(hooks());
  assert.ok(un.length > 5000, "the uninstaller's copy of the shared helpers was found");
  // Its own reader and its recorded-folder rule, as in Task 1 (the mode comes from a read of the entry, the refusal is "unregistered").
  assert.match(un, /Function un\.PetalockRecordedLocation/);
  assert.match(un, /Function un\.PetalockSetMode[\s\S]*Call un\.PetalockRecordedLocation[\s\S]*StrCpy \$PetalockMode "maint"/);
  assert.match(un, /\$\{If\} \$PetalockMode != "maint"\n\s*StrCpy \$PetalockWhy "unregistered"/);
  assert.match(un, /Choose another folder\./, "its refusal box keeps its words");
  // Finding 19: the whole of the uninstaller's refusal, word for word (the box, and the quiet line the smoke check captures from the
  // copied uninstaller), so a wording change or Setup's recovery words in it fail here.
  assert.ok(un.includes('MessageBox MB_OK|MB_ICONSTOP "Petalock cannot be installed in or removed from this folder: it is part of Petalock\'s own data, a vault, a link, it is not empty, it could not be read, or it is not the folder Petalock is installed in.$\\r$\\n$\\r$\\nNothing was changed. Choose another folder."'), "the interactive refusal, whole");
  assert.ok(un.includes('PETALOCK_CONSOLE "Petalock cannot use this folder. Nothing was changed."'), "the quiet refusal line, whole");
  assert.match(check("uninstall_removes_open_copies_and_nothing_else"), /Assert-Said \$r\.Said 'Petalock cannot use this folder\. Nothing was changed\.'/);
  // None of Setup's new reasons or words, none of its new state, is in what the uninstaller is built from.
  const whole = code(un).join("\n") + "\n" + code(template()).filter(Boolean).join("\n").split("\nSection Uninstall")[1];
  for (const word of [...NEW_WORDS, "PetalockRecState", "PetalockRefusal", "PetalockStd", "PetalockDGiven", "PetalockCheckVolume", "PetalockRefused", "damaged Petalock entry", "registered in another folder", "standard folder"]) {
    assert.ok(!whole.includes(word), `the uninstaller's text does not hold: ${word}`);
  }
  // The check fires: the text Setup gets has them (the evaluator is not just returning nothing).
  const setup = uninstallerText(hooks(), "");
  assert.ok(setup.includes("PetalockRecState"), "Setup's copy holds the cached state");
  assert.ok(!/Function PetalockRecordedLocation/.test(setup), "Setup has no reader of its own beyond the one read");
  // The uninstaller's init still checks the folder the way it did.
  assert.match(fn(template(), "un\\.onInit"), /Call un\.PetalockPreflight/);
});

/** "Nothing Setup does changes the permissions of any folder or file": no call that sets a security descriptor, an ACL or an owner. */
export function permissionWriteProblems(files) {
  const all = code(files.join("\n"));
  const found = all.filter((line) => /SetNamedSecurityInfo|SetSecurityInfo|SetFileSecurity|SetKernelObjectSecurity|SetEntriesInAcl|SetSecurityDescriptor|ConvertStringSecurityDescriptor|icacls|cacls|takeown|AccessControl::|SECURITY_ATTRIBUTES/i.test(line));
  const problems = found.map((line) => `changes permissions: ${line.trim()}`);
  if (all.length < 1000) problems.push("no installer was read");
  return problems;
}

test("folder_16_nothing_setup_does_changes_the_permissions_of_any_folder_or_file", () => {
  assert.deepEqual(permissionWriteProblems([template(), hooks(), ui()]), []);
  for (const line of ['System::Call "advapi32::SetNamedSecurityInfoW(w $INSTDIR, i 1, i 4, p 0, p 0, p r1, p 0)"', "nsExec::Exec 'icacls $INSTDIR /grant Users:F'", 'AccessControl::GrantOnFile "$INSTDIR" "(S-1-1-0)" "FullAccess"']) {
    assert.ok(permissionWriteProblems([template(), hooks(), ui(), `\n${line}\n`]).length >= 1, `must be found: ${line}`);
  }
  assert.ok(permissionWriteProblems(["", "", ""]).length >= 1, "no installer at all is refused, not passed");
  // What Setup does ask of permissions is a question: the volume's flags (nothing is written), never an ACL.
  assert.match(fn(hooks(), "PetalockCheckVolume"), /GetVolumeInformationW/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 9. The smoke checks: the amendment's list, by name
// ---------------------------------------------------------------------------------------------------------------------
test("folder_14_the_runners_smoke_checks_cover_the_amendments_list", () => {
  const script = smoke();
  for (const name of ["install_goes_only_to_its_standard_folder", "a_registered_copy_elsewhere_or_a_damaged_entry_is_refused", "the_standard_folder_gives_no_one_else_write_access"]) {
    assert.ok(script.includes(`"${name}",`), `${name} is in the list`);
    assert.ok(check(name).length > 800, `${name} has its body`);
  }
  // A new install, a same-version repair, and a real two-version update, each in the standard folder.
  const goes = check("install_goes_only_to_its_standard_folder");
  assert.match(goes, /Install-Silent \$Installer ''/);
  assert.match(goes, /same-version repair/);
  assert.match(goes, /Assert-OneInstallation \$DefaultDir \$want/);
  assert.match(check("candidate_versions_upgrade_in_order"), /Get-EmbeddedVersion \(Join-Path \$Dir 'petalock\.exe'\)|Assert-OneInstallation \$DefaultDir \$ToVersion/);
  // /D naming the standard folder is accepted (and changes nothing: the folder, the entry), spelled with another case and a trailing backslash.
  assert.match(goes, /\$DefaultDir\.ToUpperInvariant\(\)/);
  assert.match(goes, /\(\$DefaultDir \+ '\\'\)/, "the trailing-backslash spelling is parenthesised (finding 12)");
  // /D to another folder: refused under /S and under /P with exit code 2 and the fixed console line, nothing created there, no entry, and
  // the registry, the shortcuts and the start-with-Windows entry compared before and after.
  assert.match(goes, /foreach \(\$flag in @\('\/S', '\/P'\)\)/);
  assert.match(goes, /-ne 2\) \{ throw/);
  assert.match(goes, /Petalock installs only in its standard folder for your account\. Nothing was changed\./);
  assert.match(goes, /Get-PlacesSnapshot/);
  assert.match(goes, /Compare-Listing \$placesBefore \$placesAfter/);
  assert.match(goes, /Get-RegValue \$RunKey 'Petalock'/);
  assert.match(goes, /Assert-Said \$r\.Said /, "the console line is read and must be there (Assert-Said fails on nothing said)");
  assert.match(smoke().match(/^function Assert-Said\b[^\n]*\{\n([\s\S]*?)\n\}\n/m)?.[1] ?? "", /IsNullOrWhiteSpace\(\$Said\)\) \{ throw/);
  // A seeded entry that names another folder is refused with /D naming the standard folder too, and that folder is left alone.
  const record = check("a_registered_copy_elsewhere_or_a_damaged_entry_is_refused");
  assert.match(record, /Set-ItemProperty -LiteralPath \$UninstallKey -Name 'InstallLocation' -Value \('"' \+ \$elsewhere \+ '"'\)/);
  assert.match(record, /foreach \(\$argList in @\(@\('\/S', "\/D=\$DefaultDir"\), @\('\/S'\), @\('\/P', "\/D=\$DefaultDir"\)\)\)/, "with /D naming the standard folder too, without /D, and passive");
  assert.match(record, /Install-Captured \$Installer \$argList/);
  assert.match(record, /A copy of Petalock is registered in another folder and must be removed before this one can be installed\. Nothing was changed\./);
  assert.match(record, /Assert-Unchanged \$elsewhereBefore \(Get-Listing \$elsewhere -Hash\)/);
  assert.match(record, /MU-ran-from-elsewhere/);
  // A damaged entry (no InstallLocation, an opening quote without its closing one, an empty value) has its own words.
  for (const shape of ["no install location", "an opening quote with no closing one", "an empty install location"]) assert.ok(record.includes(shape), shape);
  assert.match(record, /Setup found a damaged Petalock entry for this account and stopped\. Nothing was changed\./);
  assert.match(record, /\$counted -ne \$cases\.Count\) \{ throw/, "every seeded shape was checked");
  // The standard folder grants no write right to Everyone, Users, Authenticated Users or another account.
  const acl = check("the_standard_folder_gives_no_one_else_write_access");
  // The three groups are named by the comparison the check calls (its own text, proved on made-up rules by -SelfTest).
  const compare = smoke().match(/^function Get-WriteRightsProblems\b[^\n]*\{\n([\s\S]*?)\n\}\n/m)?.[1] ?? "";
  for (const sid of ["S-1-1-0", "S-1-5-32-545", "S-1-5-11"]) assert.ok(compare.includes(sid), `the well-known account ${sid} is named`);
  assert.match(acl, /Get-WriteRightsProblems \$rules \$mayWrite/);
  assert.match(acl, /GetAccessControl\(\)|Get-Acl/);
  assert.match(acl, /FileSystemRights\]::Write|0x40000002|WriteData|CreateFiles|AppendData/);
  assert.match(acl, /\$rules\.Count -lt 1\) \{ throw/, "the check fails when it read no rule");
  // The fixture folders are the run's own (under $Work) and removed by it; the standard folder cannot be moved, so each case cleans it.
  assert.match(script, /\$SameDrive = Join-Path \$LocalApp 'MU-petalock-smoke-outside'/);
  // (PowerShell names are not case-sensitive: no check may assign a variable whose name is that of one of these constants.)
  const taken = ["SameDrive", "DefaultDir", "State", "Work"];
  for (const name of taken) assert.ok(![...script.matchAll(new RegExp(`\\$(?:script:)?${name}\\s*=`, "gi"))].some((m) => m[0].startsWith("$script:")), `${name} is never assigned from a check`);
});

// ---------------------------------------------------------------------------------------------------------------------
// The review's fix round: what the smoke script does and touches
// ---------------------------------------------------------------------------------------------------------------------
const POWERSHELL = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const skipNoPowerShell = existsSync(POWERSHELL) ? false : "Windows PowerShell is not here";

test("folder_17_the_trailing_backslash_spelling_is_one_value_not_two_elements", { skip: skipNoPowerShell }, () => {
  // Finding 12: in PowerShell the comma binds tighter than +, so `@($a, $b, $a + '\')` is FOUR elements ('\' on its own is the
  // fourth). The loop's own list, cut out of the script, is evaluated: three values, the last one the folder with a backslash.
  const list = check("install_goes_only_to_its_standard_folder").match(/foreach \(\$spelling in (@\([^\n]*\))\) \{/)?.[1];
  assert.ok(list, "the spellings' list is found");
  const result = spawnSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `$DefaultDir = 'C:\\MU\\Programs\\Petalock'; $l = ${list}; ($l | ForEach-Object { '[' + $_ + ']' }) -join ' '`], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "[C:\\MU\\Programs\\Petalock] [C:\\MU\\PROGRAMS\\PETALOCK] [C:\\MU\\Programs\\Petalock\\]");
  // The fault, as it was, gives four, and the check on it fires.
  const faulty = spawnSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", "$d = 'C:\\x'; @($d, $d.ToUpperInvariant(), $d + '\\').Count"], { encoding: "utf8" });
  assert.equal(faulty.stdout.trim(), "4");
});

test("folder_18_the_smoke_script_touches_only_what_this_run_made", () => {
  const script = smoke();
  // Finding 2: nothing the run did not create is removed. Reset-World never names vault.json or a junction; a fixed-name fixture is
  // created exclusively and only then registered for removal; a junction is removed only when this run made it, and an empty
  // Programs folder it replaced is put back.
  const reset = func("Reset-World");
  assert.ok(!/vault\.json/.test(reset), "Reset-World does not remove a vault header");
  assert.match(reset, /foreach \(\$madePath in @\(\$script:Made\)\) \{ Remove-Safely \$madePath \}/);
  const refuses = check("install_refuses_an_unsafe_folder");
  assert.match(refuses, /\[System\.IO\.FileMode\]::CreateNew/, "the vault header is created exclusively");
  assert.match(refuses, /\$owned\.Vault = \$true/);
  assert.match(refuses, /if \(\$owned\.Vault\) \{ Remove-Safely \$vaultHeader; \$owned\.Vault = \$false \}/);
  assert.match(refuses, /if \(\$owned\.Junction\)/);
  assert.match(refuses, /\$owned\.ProgramsExisted/);
  assert.ok(!/Remove-Safely \$standardParent/.test(refuses.replace(/if \(\$owned\.Junction\)[\s\S]*?\n    \}\n/, "")), "the programs folder is removed nowhere but where this run's own junction is");
  assert.match(refuses, /EnumerateFileSystemEntries\(\$standardParent\)\)\.Count -ne 0\) \{ throw/, "an occupied Programs folder is never replaced");
  // Finding 16: the three redirected fixtures have three names, and all three are counted as run.
  for (const label of ["the state folder", "the local identifier folder", "the roaming identifier folder"]) assert.ok(refuses.includes(label), label);
  assert.match(refuses, /\$expectedCases = 4 \+ \$\(if \(\$vaultFree\) \{ 1 \} else \{ 0 \}\) \+ \$\(if \(\$programsFree\) \{ 3 \} else \{ 0 \}\)/);
  assert.match(refuses, /\$stdCases\.Count -ne \$expectedCases\) \{ throw/, "a shortened table fails (two fixtures with one name)");
  assert.match(refuses, /\$counted -ne \$expectedCases\) \{ throw/);
  // Finding 17: each fixture's existence, kind and junction target are recorded, and the denied listing is verified by hash.
  assert.match(func("Get-PathKind"), /absent[\s\S]*junction to/);
  assert.match(refuses, /\$s\["kind:\$p"\] = Get-PathKind \$p/);
  assert.match(refuses, /foreach \(\$k in \(@\(\$standardBefore\.Keys\) \+ @\(\$standardAfter\.Keys\)\) \| Sort-Object -Unique\)/, "both key sets are compared");
  assert.match(refuses, /\(Get-Sha256 \(Join-Path \$DefaultDir 'MU-x\.txt'\)\) -ne \$owned\.XHash/);
});

test("folder_19_the_smoke_comparisons_are_exact_and_the_run_says_which_token_it_has", () => {
  const script = smoke();
  // Finding 18: the console line must be the whole line (one terminal line ending taken off), never a prefix of something longer.
  const said = func("Assert-Said");
  assert.match(said, /-replace '\\r\?\\n\$', ''/);
  assert.match(said, /-cne \$Words/);
  assert.ok(!/\.Contains\(/.test(said), "no containment");
  assert.match(script, /selftest: ok: |& \$ok 'a console line check passes exactly the line it should/);
  // Finding 13: the verified, run-owned fixture is gone before the success control counts installations.
  const record = check("a_registered_copy_elsewhere_or_a_damaged_entry_is_refused");
  const gone = record.indexOf("Remove-Safely (Join-Path $Work 'MU-registered-elsewhere')");
  assert.ok(gone > record.lastIndexOf("Assert-Unchanged $elsewhereBefore") && gone < record.indexOf("Install-Silent $Installer ''"), "removed after its last unchanged assertion and before the repair");
  // Finding 14: shortcut contents are compared (existence and SHA-256), before and after each refused invocation.
  assert.match(func("Get-FileFingerprints"), /Get-Sha256/);
  const goes = check("install_goes_only_to_its_standard_folder");
  assert.match(goes, /\$shortcutsBefore = Get-FileFingerprints \$shortcuts/);
  assert.match(goes, /Assert-Unchanged \$shortcutsBefore|\$shortcutsAfter -ne \$shortcutsBefore/);
  assert.match(record, /Get-FileFingerprints/);
  // Finding 15: the token's elevation is read from Windows (the integrity level, as e2e/lib/app.mjs does) and written to the log at the
  // start of the run and in the permission check; no non-elevated token is arranged (none exists on the hosted runner, and the repo
  // has no way to drop one), and the log says so.
  assert.match(func("Test-ElevatedFromGroups"), /S-1-16-\(12288\|16384\)/);
  assert.match(script, /Write-Log "installer-smoke: token /);
  assert.match(check("the_standard_folder_gives_no_one_else_write_access"), /Get-TokenDescription/);
  assert.match(func("Get-TokenDescription"), /no non-elevated token is arranged/);
});

test("folder_15_the_old_checks_that_chose_another_folder_follow_the_new_rule", () => {
  const script = smoke();
  // No smoke check installs into a folder of its own choosing: what Install-Good is given is the standard folder (or nothing), and
  // never a path under the run's own folder.
  const goods = [...script.matchAll(/Install-Good (\S+)/g)].map((m) => m[1]);
  assert.ok(goods.length >= 20, `found ${goods.length} calls of Install-Good`);
  for (const arg of goods) assert.ok(["$DefaultDir", "$dir", "''", "$Dir)", "([string]$Dir)"].includes(arg) || arg.startsWith("[string]$Dir"), `Install-Good is given ${arg}`);
  assert.ok(!/Install-Good \(?Join-Path \$Work|Install-Good \$good\b/.test(script), "nothing is installed under the work folder");
  // Each `$dir` the checks install into is the standard folder.
  for (const m of script.matchAll(/^\s*\$dir = (.+)$/gm)) assert.ok(/^\$DefaultDir\b|^\$cases\[\$label\]|^\$Dir\b/.test(m[1]), `$dir is set to ${m[1]}`);
  assert.ok(!script.includes('$Checks["quick_install_folder_from_options"]'), "the check that drove Browse is gone");
  assert.ok(!script.includes("Choose-Folder"), "the folder dialog's driver is gone");
  const page = check("the_page_offers_no_folder_choice");
  assert.match(page, /Options/);
  assert.match(page, /Browse/);
  assert.match(page, /-contains 'Licence \(MIT\)'|Licence/);
  assert.match(page, /Test-Installed \$DefaultDir/);
  const d = check("quick_install_folder_from_d");
  assert.match(d, /\/D=\$DefaultDir/);
  assert.match(d, /Petalock installs only in its standard folder for your account\./);
  assert.match(d, /Close/);
  // The tab walk: Licence, Install, Cancel; Options and Browse are never reached.
  const keys = check("keyboard_tab_order_and_default_buttons_on_the_real_dialog");
  assert.match(keys, /@\('Licence \(MIT\)', 'Install', 'Cancel'\)/);
  assert.match(keys, /foreach \(\$gone in @\('Options', 'Browse'\)\)/);
  assert.match(keys, /Tab reached '\$gone'/);
});
