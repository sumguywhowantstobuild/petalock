# Changelog

All notable changes to Petalock are written here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Petalock uses [Semantic Versioning](https://semver.org/).

Release candidates are plain versions (0.1.1, 0.1.2 and so on), each published as a GitHub pre-release. Each candidate's
version commit gives it a section here, named by its version and marked as a candidate; what changed since the
candidate before it goes in that section, and "Unreleased" keeps only what has merged since. A candidate the owner signs
as the release, normally after a clean walk-through, is promoted unchanged (the same file, never rebuilt), and its
section is then dated and marked as the release; any part of the walk-through it skipped is named in its record. How a
release is made is in
[RELEASING.md](RELEASING.md), and each release's evidence is in its record in [docs/releases/](docs/releases/).

## [Unreleased]

### Added

- **A video on the landing page and in the README:** "A day of client work", 45 seconds, music and no voice, with what
  happens in it written out underneath.

### Changed

- **The website's tab shows Petalock's mark, and its Download button goes to the download page:** the browser tab (and a
  phone's home screen) now shows the same three-petal mark as the app. The landing page's Download for Windows button
  opens the download page, where the warnings and the file check are, and that page's opening line links straight to the
  check. The one-click start page (`/download/start/`) is gone; an old link to it shows the "page not found" page, which
  links home and to the download page. The guide's line for a GitHub error now says to try the download page's button
  again, or to use Petalock's releases on GitHub.

### Security

- **serde_json 1.0.157:** the library that reads Petalock's requests, answers and state files moves from 1.0.151 to
  1.0.157, which fixes RUSTSEC-2026-0649, RUSTSEC-2026-0650 and RUSTSEC-2026-0659. It reaches you with the next
  release.

## [0.1.2] - 2026-12-03

The release: the 0.1.2 candidate promoted on 2026-12-03, the same file as the pre-release. Its walk-through as a
stranger was skipped by the owner's choice (the first half was walked on 0.1.1; installing over 0.1.1, uninstalling,
and the screen-reader and high contrast walk on no candidate); its [record](docs/releases/v0.1.2.md), section 11, says
what other evidence there is.

### Changed

- **Windows' own crash reports stay off too:** Petalock tells Windows, first thing when it starts, not to start its error
  reporting for Petalock's program, so if Petalock crashes, Windows keeps no report of it and sends none to Microsoft.
  In 0.1.1 only WebView2's reports stayed on your PC. What this doesn't cover is in SECURITY.md, under "Windows' own
  crash reports of Petalock".

## [0.1.1] - candidate

The first public preview of Petalock, version 0.1: a password manager and encrypted file vault for Windows that keeps
everything on your own PC. It is unsigned and has not been independently audited. No independent audit is planned.

### Added

- **Vaults:** create one with a password and a recovery key (24 words, shown once); keep several, each with its own
  password, open them side by side and switch between them; rename one, remove it from the list and add it back, and
  show its folder in Explorer.
- **Items:** logins, keys (such as `OPENAI_API_KEY`), notes and files, in folders; search with Ctrl+K or Ctrl+F; reveal
  and copy, with the clipboard cleared after 30 seconds and kept out of Windows clipboard history; trash and restore,
  and emptying the trash.
- **Files:** add one or many at once, open, save a copy, replace, and save all of a folder's files, each with progress and
  a Stop or Cancel. Files up to 256 GiB.
- **`.env` in and out:** paste a whole `.env` to save one key per line, and copy or save a folder's keys as a `.env`.
- **A save shortcut** that brings Petalock forward with what you just copied, ready to save as a key.
- **Backups:** back up a vault to one encrypted file, test a backup, restore one (the vault it replaces is kept as an
  older copy), open a backup read-only, and move vaults to a new PC.
- **Passwords:** change a vault's password, get back in with the recovery key, make a new recovery key; a password and
  passphrase generator.
- **Export** of logins, keys and notes to a CSV file another password manager imports, with a warning that the file isn't
  protected.
- **Locking:** after 5 minutes with no keyboard or mouse use (you can change this), when Windows locks or sleeps, when the
  window closes, and when a vault's drive goes away.
- **Staying out of screen capture:** Petalock asks Windows to leave its window out of screenshots, recordings, screen
  sharing and Recall. Windows doesn't guarantee it.
- **Crash reports stay on your PC:** if the browser engine inside Petalock's window (WebView2) crashes, its report is kept
  in Petalock's own folder and never sent to Microsoft. A WebView2 too old to honour that (before version 1.0.1518, from
  2022; Windows 11 keeps it updated) stops Petalock from starting.
- **Start with Windows**, off unless you turn it on; Petalock then starts in the tray with every vault locked.
- **An installer** for your own Windows account, with no administrator rights: one screen, always into your own user
  folder, and Petalock opens when it finishes. It writes only its program folder, its uninstall entry and its shortcuts.
- **Upgrades** by installing the new version over the old one: vaults, settings and "start with Windows" stay as they are.
- **Uninstalling** from Windows Settings removes the program and the temporary copies of opened files. It never removes a
  vault, the list of vaults or Petalock's settings, and its last page says where the vaults stayed.
- **The open-source licence texts** of every library and font the installer ships, inside the installer.
- **A landing page, a download page and a guide** at petalock.arielmaningas.com: the landing page says what Petalock is and
  where its limits are; the download page (`/download/`) has the file's fingerprint and how to check it; and a short start
  page (`/download/start/`) starts the verified download by itself with the warnings on screen. Help in the app opens the
  guide.
- **Releases** built by GitHub only from a protected tag on `main` after every CI job passed, with a signed build record
  (GitHub artifact attestation) and a SHA-256 file for each installer.

### Not in this preview

Code signing, automatic updates or an update notice, package managers (winget and others), ARM64, and Windows 10 testing.
Deleting a vault from inside Petalock (remove it from the list, then delete its folder by hand; the guide shows how).

### Known limits

Every known limit, with the reason it is accepted, is in [SECURITY.md](SECURITY.md#honest-limits).

[Unreleased]: https://github.com/sumguywhowantstobuild/petalock/compare/v0.1.2...main
[0.1.2]: https://github.com/sumguywhowantstobuild/petalock/releases/tag/v0.1.2
[0.1.1]: https://github.com/sumguywhowantstobuild/petalock/releases/tag/v0.1.1
