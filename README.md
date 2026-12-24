# Petalock

Petalock is a password manager and encrypted file vault for Windows that keeps everything on your own PC: no server, no
cloud. Besides passwords, keys and notes, it stores real files such as client contracts, design files and project archives,
grouped by client or project. It is an open-source portfolio project, aiming for production standards: tested, documented
and honest about its limits.

> **Status: early preview. Unsigned. Not independently audited.**
>
> No independent security expert has audited Petalock's code or its encryption, and none is planned.
> The installer has no code signature, so your browser and Windows may warn you before it runs.
> The current release is 0.1.2 (see [Download](#download) and [its record](docs/releases/v0.1.2.md), which says
> which hands-on checks it skipped).

https://github.com/user-attachments/assets/de72756e-53e5-47a8-861b-3637d9d69ca2

<p>A day of client work: a 45-second video, music and no voice. The client names, client addresses and demo keys in the video and these pictures are made up.</p>
<details class="film-text">
<summary>What happens in the video</summary>
<ol>
<li>9:00, sign in to the Acme portal. Quick search finds the Acme client portal login and its password is copied; Petalock shows it clears from the clipboard in 30 seconds. The portal says "Signed in."</li>
<li>11:30, a new API key for Acme. A dashboard shows the key once and it is copied. Ctrl+Shift+L opens Petalock's "Save what you copied" box, with the folder Acme Co picked, and Petalock says "ACME_LIVE_API_KEY saved in Acme Co. Clipboard cleared."</li>
<li>15:00, Acme's brand files. Globex and Initech are each one click away, and the Acme Co folder keeps its files next to its logins.</li>
<li>18:00, done for the day. Petalock switches to its dark look, then the vault is locked: "Locked. Kept on your PC."</li>
<li>The end: Petalock. Every client. Every key. One place. petalock.arielmaningas.com</li>
</ol>
</details>

![A vault with keys from a project's .env, logins and a note](docs/images/vault.png)

| | |
|---|---|
| ![A login open, its password hidden](docs/images/item.png) | ![A login with its attached files](docs/images/files.png) |
| ![Settings: back up, test a backup, restore, export](docs/images/backup.png) | The client names, client addresses and demo keys in the video and these pictures are made up. |

## What Petalock can do

**Keep everything for a client or project together**

- Vaults, each with its own password. Several can be open at once, and you switch between them. Rename one, or take it
  off the list and add it back later.
- Logins, keys (such as `OPENAI_API_KEY`), notes and files, in folders. Logins, keys and notes can have files attached, and
  one file can be up to 256 GiB.
- Search across your open vaults with Ctrl+K or Ctrl+F.
- Paste a whole `.env` to save one key per line, and copy or save a folder's keys as a `.env` again.
- Press Ctrl+Shift+L (you can change it) in any app to save the key you just copied.
- Add many files at once, or save all of a folder's files, with progress and a Stop or Cancel.
- Generate passwords and passphrases.

**Keep it private on your own PC**

- Vaults lock after 5 minutes with no keyboard or mouse use (you can change this), when Windows locks or sleeps, when the
  window closes, and when a vault's drive goes away.
- A copied password is cleared from the clipboard after 30 seconds and kept out of Windows clipboard history.
- Petalock asks Windows to leave its window out of screenshots, recordings and screen sharing. Windows doesn't guarantee
  it.

**Get it back when something goes wrong**

- Every vault has a recovery key, 24 words shown once, that opens it if you forget the password. You can change the
  password or make a new recovery key.
- Back up a vault to one encrypted file, test that backup, restore it, or open it read-only and copy single items out.
- A restore keeps the vault it replaced as an older copy, which you can open or delete. Deleted items wait in the trash
  until you empty it.
- Move your vaults to a new PC, or export logins, keys and notes to a CSV file other password managers import. That file
  isn't encrypted, and Petalock warns you first.

**Not in it:** browser autofill, sync, a phone app, sharing between people, and importing from other password managers.
The [guide](https://petalock.arielmaningas.com/guide/) walks through the first steps, and [SECURITY.md](SECURITY.md) says
what Petalock can't protect against.

## Download

Get Petalock from its download page, **https://petalock.arielmaningas.com/download/**, or from
[Petalock's releases on GitHub](https://github.com/sumguywhowantstobuild/petalock/releases). Nowhere else is official. Both offer
0.1.2, the current release.

Each release's installer has a fixed address on GitHub, the one the download page links to:

```
https://github.com/sumguywhowantstobuild/petalock/releases/download/v<version>/Petalock_<version>_x64-setup.exe
```

You can check its fingerprint (SHA-256) before you open it: optional for a file from the download page or
[Petalock's releases on GitHub](https://github.com/sumguywhowantstobuild/petalock/releases). A copy from anywhere else:
download a fresh one from either, or check it before you open it, against the fingerprint on
petalock.arielmaningas.com/download/ for the version it offers, or the `.sha256` file on that version's release page at
github.com/sumguywhowantstobuild/petalock/releases for any other version, never a checksum that came with the copy. The
download page gives a PowerShell line that prints `True` when the file matches the fingerprint published for that
version; each release also lists the fingerprint in its `.sha256` file. If you have GitHub's command-line tool, you can
also check GitHub's build record, which shows the workflow that built the file. Both checks are in the
[guide](https://petalock.arielmaningas.com/guide/#check-the-file) and in [SECURITY.md](SECURITY.md#verifying-a-download).
If a check fails, don't open the file: delete it.

**What you need:**

- Windows 11, 64-bit. It is the only version tested. Windows 10 (64-bit) should work but hasn't been tested. There is no
  ARM64 build.
- Microsoft Edge WebView2, which Windows 11 includes. If it is missing, setup gets it from Microsoft, and only then needs
  the internet. Petalock itself has no online features.
- No administrator rights: Petalock installs into your own user folder.

**What the preview is, said plainly:**

- **Unsigned.** Petalock has no code-signing certificate yet, so Windows can't tell who made the file. Your browser may say
  the file isn't commonly downloaded, and Windows may show "Windows protected your PC". A fake copy can show the same
  warnings, so get it only from the download page or
  [Petalock's releases on GitHub](https://github.com/sumguywhowantstobuild/petalock/releases). **Stop and delete the file
  if your browser or a security product says it found malware or a virus, or if Windows asks for administrator permission
  in any form (a password or a Yes/No prompt): setup never needs it.** The
  [guide](https://petalock.arielmaningas.com/guide/#the-warnings) says what to do at each one, and when to stop.
- **Not independently audited.** No outside security firm has checked the code. The code is public, so anyone can read it.
- **No automatic updates.** Petalock doesn't update itself or tell you about new versions. Install the new version over
  the old one; your vaults, settings and "start with Windows" stay as they are.
- **Uninstalling keeps your vaults.** It removes the program and its temporary copies of opened files, never a vault.

What changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## How it is built

| Part | What it does |
|---|---|
| Core engine, `crates/petalock-core` | A library written in Rust (the programming language) that does all the encryption and file handling, backups included |
| Desktop shell, `crates/petalock-desktop` | The Windows app around it, built with Tauri (a toolkit for desktop apps): sessions, auto-lock, clipboard, dialogs, opening and saving files |
| Screens, `ui` | What you see and click. They reach the engine only through the shell |

The core creates and unlocks vaults (with the password, or with the recovery key: a long code shown once that
opens the vault if you forget the password), changes the password, makes a new recovery key, keeps logins, keys, notes,
files and folders as encrypted items, stores files in encrypted chunks (the limit is 256 GiB; the largest file tested is
just over 4 GiB), tidies up after a crash, searches items in memory and generates passwords and passphrases. It also
writes an encrypted backup of a vault (one file, with a list of its contents that is checked on the way back), tests a
backup without restoring it, restores one (into a hidden folder first, with a record that lets a crash be finished or
undone; the vault it replaces is kept as a `.before-restore` folder), opens a backup or a `.before-restore` folder
read-only, and copies single items out of it.

The desktop shell puts all of that behind a locked-down bridge: every command needs an explicit permission and is
checked in Rust, the screens never see a vault's or a file's encryption keys, or file contents, and they cannot hand Rust a file path. It locks vaults after 5 minutes idle (you can
change this), when Windows locks or sleeps, when the app closes, and when a vault's drive goes away. It clears copied
passwords from the clipboard after 30 seconds and keeps them out of Windows clipboard history. It saves and opens
decrypted files only after checking them in full, and deletes leftovers at the next launch. It refuses unsupported
vault locations and finishes or undoes a restore that a crash cut short.

End-to-end tests drive the real app through its main paths. GitHub builds each release's installer from a protected tag on
`main`, only after every CI job (the automatic checks GitHub runs) has passed, and signs a record of the build. The
installer writes only its own folder, uninstall entry and shortcuts. [ARCHITECTURE.md](ARCHITECTURE.md) has the full
picture, and [RELEASING.md](RELEASING.md) how a release is made.

## What is planned

None of this has a date:

- a code-signed installer and automatic updates;
- a way to replace a vault's main key, a password health check, two-factor codes, and unlocking with Windows Hello;
- later, an Android app, and sync between devices without a server.

The [requirements](docs/PRD.md#phases) list every phase, and what is left out on purpose.

## Build and test

You need Windows (developed on Windows 11; the core also builds on Linux, where CI, the automatic checks GitHub runs,
tests the non-Windows file code; the desktop app is Windows-only), Git, Rust and Node.js. On Windows, Rust also needs
Microsoft's C++ linker: Visual Studio 2022 Build Tools with "Desktop development with C++". Setup details and
troubleshooting are in [docs/SETUP.md](docs/SETUP.md).

```
rustup toolchain install     # installs the Rust version this project pins (1.99.1), from rust-toolchain.toml
npm --prefix ui ci --ignore-scripts   # the UI's build tools, at the exact versions in ui/package-lock.json
cargo test --locked          # most tests; it runs real password hashing, so allow a few minutes
cargo test -p petalock-core --locked --features test-internals   # every engine test, the internal ones too
```

To run the app, use `cargo tauri dev` from `crates/petalock-desktop` (the Tauri command-line tool is
in [docs/SETUP.md](docs/SETUP.md#desktop-app-tauri)).

The checks that CI runs on every push to `main` and on pull requests (one that changes only files on the skip list in `scripts/ci-plan.mjs`, such as docs and the site, skips the Rust, installer and end-to-end jobs), except the end-to-end tests, the installer, the site in a real browser and the Rust checks on Linux, all in one command that runs them side by side where it can:

```
node scripts/check.mjs       # add --no-scan to leave out the security scan
```

Or one by one:

```
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo clippy -p petalock-core --locked --all-targets --features test-internals -- -D warnings
node scripts/test-cost-guard.mjs   # no build that ships can carry the cheap key-derivation cost test vaults use
cargo test --locked
cargo test -p petalock-core --locked --features test-internals --test '*'   # the engine's internal-only tests
npm --prefix ui run lint
npm --prefix ui run build    # before the UI tests: some of them read the built page and style sheet
npm --prefix ui test
cargo test -p petalock-desktop --locked --features custom-protocol --test ipc   # after the UI build, which it embeds
cargo build -p petalock-desktop --release --locked --features custom-protocol   # the app as shipped
node --test "scripts/*.test.mjs"   # the scripts' own tests
node scripts/shipped-page-check.mjs   # the shipped page holds no code from the build tools whose advisories the scan once accepted
node scripts/scan.mjs        # security scan; needs gitleaks, semgrep and osv-scanner, see docs/SETUP.md
```

Three checks are slow, so they only run when asked (always in release mode, the fast optimised build):

```
# 5 000 items: unlock and search must stay fast
cargo test --release --locked -p petalock-core --test search -- --ignored --nocapture
# a file of 4 GiB + 1 byte goes in and out unchanged while memory stays flat; a 3 GiB one can be stopped part way
cargo test --release --locked -p petalock-core --features test-internals --config profile.release.debug-assertions=true --test large_file -- --ignored --nocapture
# the same file goes through backup, test, restore and export, and comes out unchanged
cargo test --release --locked -p petalock-core --features test-internals --config profile.release.debug-assertions=true --test backup_large -- --ignored --nocapture
```

The two engine checks carry `--config profile.release.debug-assertions=true` because the engine refuses to build the
`test-internals` feature in a release build, so no build that ships can hold the test-only code. The setting keeps the
optimised build and turns debug assertions on for it.

The large-file check is two tests that run at the same time unless you add `--test-threads=1`: allow about 20 GiB of
free disk space and some minutes. The backup check needs about 9 GiB
of free disk space at its peak (it deletes what it no longer needs as it goes) and took about a minute on a fast SSD.
Their memory limits are only checked on Windows.

The installer is built by CI, in `.github/workflows/build-installer.yml`: it pins every packaging input and checks each
one's digest (or, for Microsoft's WebView2 bootstrapper, Microsoft's signature) before use, builds the installer, and
runs `scripts/installer-smoke.ps1` on those exact bytes. The smoke checks really install, upgrade and uninstall, so the
script refuses to run anywhere but a CI runner; its own tests (`scripts/installer-smoke.test.mjs`) run anywhere. How a
release is made is in [RELEASING.md](RELEASING.md).

## Before you trust it

- Read [SECURITY.md](SECURITY.md): what Petalock protects against, what it doesn't, and every known limit. It also says
  how to report a vulnerability privately.
- Use full-disk encryption (BitLocker on Windows Pro and above; "Device encryption" on supported Home PCs). Windows may
  copy secrets to the pagefile (memory it parks on disk), the hibernation file and crash dumps (memory copies saved when
  a program crashes), and Petalock cannot control that.
- Check that the release you are about to run is "reviewed" (below).

### Is the current release reviewed?

The design asks for five things before a release counts as "reviewed"
([design spec](docs/design/2026-10-07-lockbox-design.md#what-reviewed-means-for-lockbox)). Each release has a record in
[docs/releases/](docs/releases/), named after its tag (`docs/releases/v<version>.md`) and filled from
[the template](docs/releases/TEMPLATE.md), with the evidence for each one.

**Current release: 0.1.2**, promoted on 2026-12-03; the table shows which of the five conditions held for it. Its record is
[docs/releases/v0.1.2.md](docs/releases/v0.1.2.md). Its walk-through as a stranger was skipped by the owner's choice:
the first half was walked on 0.1.1, not on 0.1.2, and installing over 0.1.1, uninstalling, and the screen-reader and
high contrast walk were done on no candidate. The record's section 11 says what other evidence there is.

| # | Condition | Held for 0.1.2 |
|---|---|---|
| 1 | All tests pass in CI, the security tests included | Yes: every job passed on the release's commit; 11 script tests skipped for inputs another job builds, and the slow Rust tests left out by design (record, section 2) |
| 2 | The security scan is clean, or each finding is triaged in writing | Yes: every accepted finding listed, none expired (section 3) |
| 3 | Every change merged through a pull request, with a Greptile review and the owner's approval | Not fully: every change since 0.1.1 did (section 4), but 12 early commits and three merges from the repository this one replaced did not (the 0.1.1 record, section 4) |
| 4 | A written walk-through of `SECURITY.md` against the code, checking R1 to R7, signed off | Yes: signed 2026-12-03 against `c6707c2` (section 6) |
| 5 | This README states plainly that Petalock has not been independently audited | Yes |

Where each condition stands for the code on `main` today:

| # | Condition | Today |
|---|---|---|
| 1 | All tests pass in CI, the security tests included | Every push to `main` runs them, and every pull request that changes more than the skip list in `scripts/ci-plan.mjs` (such as docs and the site). For a release, its record names the CI run on its exact commit and every job's result. |
| 2 | The security scan (gitleaks, semgrep, osv-scanner) is clean, or each finding is triaged in writing | Every pull request and every push to `main` runs it. Each accepted finding is written down with its reason, and each accepted advisory in a dependency with an expiry date too, in the `osv-scanner.toml` beside its lockfile (the repo root, `ui/` and `e2e/`); a release's record lists each one's disposition. |
| 3 | Every change merged through a pull request, with a Greptile review (an automated code reviewer) and the owner's approval | `main` takes changes only through pull requests with the required checks green. For a release, its record lists each pull request since the last record, with its review and approval, and any exception. |
| 4 | A written walk-through of `SECURITY.md` against the code, checking R1 to R7, signed off before each release | Done for each release candidate, against its exact commit, in its record: for 0.1.1 at `dbb7d00`, signed 2026-12-02, and 0.1.2 at `c6707c2`, signed 2026-12-03 (each record, section 6). |
| 5 | This README states plainly that Petalock has not been independently audited | Holds: see the status at the top. |

When a later release is published, this section names it instead, says which of the five held for it, and links its
record.

## Documents

| Document | What it is |
|---|---|
| [The guide](https://petalock.arielmaningas.com/guide/) | The guide Help opens: installing, checking the file, the warnings, updating and uninstalling, first steps, the recovery key, backups, limits. Its text is kept the same in [docs/GUIDE.md](docs/GUIDE.md) |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each release |
| [RELEASING.md](RELEASING.md) | How a release is made, each step with its pass mark and its way back, and how a release is withdrawn |
| [docs/releases/](docs/releases/) | One record per release candidate and release: the evidence that it is "reviewed" |
| [docs/PRD.md](docs/PRD.md) | What Petalock is for: users, features, user stories, how success is measured |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How the built core and desktop shell are organised, how data flows, and the rules the code keeps |
| [SECURITY.md](SECURITY.md) | Threat model, the encryption used, honest limits, how to report a vulnerability |
| [Design spec](docs/design/2026-10-07-lockbox-design.md) | The full technical design: cryptography, file formats, error handling, tests |
| [docs/SETUP.md](docs/SETUP.md) | Tools and setup steps, with troubleshooting |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Rules for anyone changing the code, and the checks to run before pushing |

## Licence

Petalock is released under the MIT licence; see [LICENSE](LICENSE). The password generator's word list comes from the
Electronic Frontier Foundation under a Creative Commons licence, and the desktop app uses open-source libraries; credit
and details are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The installer carries the full licence text of
every library and font it ships, in `THIRD-PARTY-NOTICES.txt` in Petalock's program folder.

The video at the top of this README and on the landing page, and its cover, are not under the MIT licence; see
[The video: A day of client work](THIRD-PARTY-NOTICES.md#the-video-a-day-of-client-work).
