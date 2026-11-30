# Amendment: Setup installs only into its standard folder

**Date:** 2026-11-30 · **Amends:** the installer design approved in Plan 5 Task 9e (option D, "Plain terms": the Options
panel's folder field and Browse, the routes that send a person back to Options to choose another folder, and "`/D`, the
remembered folder, the per-user default and Task 1's folder guards are kept") · **Decided by:** Ariel ("Go as
recommended", option C, 2026-11-30) · **Plan:** Plan 5, Task 13f · **Where this and the installer design differ, this
amendment wins.**

## Why

A security audit of the release branch (2026-11-30) found that Setup accepts a program folder that other Windows accounts
on the same PC can change. On a default Windows install, a folder made by hand directly under `C:\` inherits a rule that
lets every signed-in account modify it, so another account could replace `petalock.exe` or `uninstall.exe`, and the
shortcut, "start with Windows" and the next upgrade would run that program as the person who installed Petalock: the
program that asks for their master password.

Locking the chosen folder to its owner was tried (Task 13f's first build) and is not enough. Its independent review
showed that a locked folder inside a parent another account controls can still be renamed away and replaced at the same
address; that checking and locking by name leaves a window for a rename or a junction; that drives without permissions
(exFAT, FAT32) ignore the lock; and that re-locking an existing folder can change the permissions of files linked from
outside it. Closing all of that means Setup judging the permissions of every folder above the one chosen, and on a
normal Windows drive most folders people make by hand would then be refused anyway. The choice would mostly offer
folders Setup must turn down, at the cost of a large amount of security code in the installer.

The standard folder is inside the person's own Local AppData folder (`%LOCALAPPDATA%\Programs\Petalock`). Petalock is
small, so a full system drive is not a reason to install elsewhere, and where vaults are kept is a separate choice the
app makes, unchanged by this. Per-user installers of widely used apps install there without a choice.

## What this defends, and what it does not

The protection is the person's own profile: on Windows, a user's profile folder gives no other ordinary account the right
to change anything in it; only the person, Windows (SYSTEM) and administrators can (tools the person installs may add
rules of their own there). So another ordinary account on the PC cannot replace, rename or redirect the
standard folder, its parents inside the profile, or the files Setup writes there.

This rests on an assumption, stated so it can be checked: the folder Setup really writes to (after any redirection of
Local AppData) and its parents keep the profile's protection, and no other ordinary account has been given a right in
them. Not defended, by design: anyone outside that assumption, which is an administrator, a program already running as
the person, the person themselves, or an account someone deliberately gave rights inside the profile. Such a party can
replace programs the person runs, so Setup does not judge the permissions of the folders above the standard one, the
history of an existing installation's files (a file's own permissions, or a handle opened before), or whether an earlier
uninstaller's bytes were changed. No release has been published before this amendment (the repository has no release
and no tag), so no copy installed by a release can be in another folder. Setup never runs, deletes or changes a copy
registered in another folder (below); what that copy's own uninstaller and its shortcuts do is outside Setup.

## What changes

1. **Setup's Options panel has no folder field and no Browse.** For a new install the Options link goes, since nothing is
   left under it. For an installed version, "Other choices" and its remove-first box, and "Uninstall Petalock instead…"
   for the same version, stay as approved. Focus and tab order: a new install goes Licence → Install → Cancel; an installed
   version goes the visible maintenance link (and its box when shown) → Licence → the primary action → Cancel; a blocked
   state focuses its own action (Retry or Close); the newer-version screen keeps Cancel as the default. Nothing focuses
   Browse any more.
2. **One destination.** The standard folder is `Programs\Petalock` inside the installing account's Local AppData as
   Windows reports it (NSIS `$LOCALAPPDATA`). Every route Setup takes uses that path: the pages, `/S` and `/P`, a new
   install, an update, a repair, remove-first and "Uninstall Petalock instead". `/D` naming another folder is refused;
   `/D` naming the standard folder (compared without regard to letter case and trailing backslashes, after Task 1's
   spelling checks) is accepted and changes nothing.
3. **The remembered folder** is the current user's uninstall entry's `InstallLocation`. Setup reads it once, early, before
   choosing between a new install and maintenance, whatever `/D` says, and the old-uninstaller step uses that same checked
   value, never a second read. An entry naming the standard folder is the installation, as today. An entry naming any
   other folder is refused (even when `/D` names the standard one): nothing of the old copy is run, deleted or changed,
   and the words say a copy of Petalock is registered in another folder and must be removed before this one can be
   installed, without naming the path. An entry that cannot be read or parsed, or has no usable location, is refused with
   the damaged-entry words (Build notes). No entry, with an empty or missing standard folder, is a new install.
4. **Task 1's folder guards stay** for the standard folder (no link or junction on it, not Petalock's state or identifier
   folders, not inside a vault, provably empty for a new install, the recorded installation for maintenance), and Setup
   also refuses when the standard folder's volume does not keep permissions (`FILE_PERSISTENT_ACLS` not set, or not
   determinable). As today, a guard that cannot resolve a folder it must compare (a redirected Roaming AppData on a
   network path, for one) refuses. Nothing Setup does changes the permissions of any folder or file.
5. **Refusals take the routes Task 1's folder refusals take today,** checked before any version decision or change
   (nothing of Petalock's files, registry entries, shortcuts or start-with-Windows entry, and no WebView2 step; Setup's own
   temporary page files aside): `/S` and `/P` end with exit code 2 and a fixed, path-free console line when a console is
   attached; with pages, a fixed refusal with Close. The checks are repeated before each section that changes anything; a
   failure found that late follows the approved failure layout, which says what was already changed and shows no success
   receipt and no Open Petalock.
6. **Words that sent people to choose another folder** say what applies now: a fixed-folder sentence for a `/D`
   mismatch ("Petalock installs only in its standard folder for your account."); the registered-elsewhere words above; for
   a standard folder that is not empty or cannot be used, "Petalock's folder for your account can't be used right now."
   with Close; for a write or space problem the person can fix, its own reason and Retry (free-space words name the
   drive the standard folder is on); after an incomplete rollback, the approved words without "choose another folder
   under Options". The failure page's Copy details stays.

## Build notes (from the design review's re-check; the build settles these, its review checks them)

- **Inputs.** How Setup tells an explicit `/D` from its own default is defined in the build and tested; `InstallLocation`
  is accepted as HEAD writes it (quoted) and an opening quote without a closing one is invalid; no uninstall key, a key
  without `InstallLocation`, and a value that cannot be read are told apart; a record naming the standard folder whose
  folder or uninstaller is missing is handled as Task 1 handles it today. Every write, run and clean-up uses the computed
  standard path, never a value read back.
- **Volume.** The permissions check and the free-space check use the volume the standard folder is really on (through its
  nearest existing parent when it does not exist yet), not the drive letter spelled in the path.
- **Same rule everywhere.** The destination rule runs when the main page is left, before "Uninstall Petalock instead",
  and before each section that changes anything.
- **Late failures without pages.** A refusal found after a step already ran ends `/S` and `/P` with a non-zero exit code,
  a console line (when attached) saying what was already changed, and no launch (`/R` is not honoured).
- **After remove-first.** Once the old uninstaller has removed the entry, the replacement is a new install for the
  rollback's purposes: the remembered folder read at the start decides only which uninstaller runs, and the state after
  the uninstall is checked (no entry left, the standard folder empty or gone) before any file is written.
- **A damaged entry** (unreadable, or with no usable location) gets its own path-free words, not the
  registered-elsewhere ones: Setup found a damaged Petalock entry for this account and stopped, with Copy details. A
  failed new install that wrote part of its entry removes what it wrote, so a retry does not meet a damaged entry of its
  own making.
- **Recovery words.** An occupied standard folder (files, no entry) and an incomplete rollback say, without a path, what
  the person can do: close Petalock and any window showing that folder, remove Petalock from Installed apps if it is
  listed, then run Setup again; the words are shown to Ariel with the build.
- **Remove-first blocked by added files** focuses the remove-first box, so the in-place update stays one key away.

## What does not change

What Setup installs and removes, the upgrade and uninstall order, the pages' look and every word not named above, the
per-user install (no administrator prompt), and the standalone uninstaller: started from Installed apps it keeps Task 1's
recorded-folder rule and its own refusal words (Setup's new reasons are not compiled into it).

## How it is checked

- **Source tests** pin: no folder field, no Browse and no fresh Options link; the focus and tab order above; one read of
  `InstallLocation`, before the case is chosen, and the old-uninstaller step using that value; every assignment of the
  install folder being the standard path; the volume check; the new reasons absent from the uninstaller's text.
- **The runner's smoke checks** (the built installer, a non-elevated per-user token where the runner allows one): a new
  install, a same-version repair and a real two-version update (the older build installed, then the later candidate,
  its version and its executable checked), each in the standard folder; `/D` naming the standard folder accepted; `/D` to
  another folder refused under `/S` and `/P` with exit code 2 and the console line, nothing created there, no uninstall
  entry, and the registry, shortcuts and start-with-Windows entry compared before and after; a seeded uninstall entry
  naming another folder refused with `/D` naming the standard folder too, and nothing in that folder run or changed; a
  damaged seeded entry refused with its own words; the standard folder grants no write right to Everyone, Users,
  Authenticated Users or another account; the standalone uninstaller's refusal words unchanged. Made-up folders use paths
  owned by the run and are removed by it. The volume refusal and the interactive pages are pinned by source tests (the
  hosted runner cannot provide a FAT volume or click pages).
- **Task 13 Step 6's two-account walk** confirms another account cannot change, rename or replace the installed files or
  their folder.
