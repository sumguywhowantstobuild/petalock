# Landing page (Plan 5): design

## Context

Until now petalock.arielmaningas.com has had only the download page: the preview's warnings and the install steps, built
for someone who has already decided to try Petalock. Nothing tells a first-time visitor what Petalock is or why they would
want it. This adds a front page at `/` and moves the download page, unchanged in substance, to `/download/`.

The page speaks to two visitors at once (Ariel, 2026-12-01: "Both"):

- **Someone who might use Petalock** should leave knowing what it is, what it keeps safe, and where the honest limits are,
  then go on to the download page.
- **Someone judging Ariel's work** (a client, an employer) should see real decisions with their costs, proof they can
  check (the security notes, the tests), and a page that is itself well made: fast, readable, no script, nothing loaded
  from another site.

Who made it: Ariel's name and a link to the GitHub profile, nothing more (Ariel: "Name and GitHub link").

Research before the round (16 sites: KeePassXC, Bitwarden, 1Password, Proton Pass, Cryptomator, VeraCrypt, Standard
Notes, Obsidian, Espanso, Mullvad, Tailscale, and one-person projects Pika, LocalSend, Maccy, Objective-See LuLu,
sindresorhus.com) found that nearly all lead with a short line, three feature cards and "open source" as a badge, and push
security evidence onto other pages; almost none shows the maker. None says plainly what isn't done, and none puts a
"protects against / doesn't protect against" pair on the front page. This page does both, and its "How it's built"
section shows decisions with their trade-offs rather than claims.

## Approaches

Four designs were drawn from the same words, in the site's look, with the README's real screenshots, at 1280 and 390 wide,
light and dark (drawn files: [Drawings](#drawings)).

| Option | What it is | Trade-off |
|---|---|---|
| A · Print | The download page's opening carried over; the app window laid over the dotted band like a printed plate; card sections. | Closest to the download page, so the two read as one site; shows the product once. |
| B · Specification sheet | Paper first, a large blue headline, a ruled margin of figures, numbered sections, a decisions table; the blue saved for a closing band. | Strongest for evaluators; shows the product least. |
| **C · Window first** | **The app is the opening (drawn in a large faint engraving that the window hides; see The look); a tour of three real screens; the limits up front in a blue "fine print" panel.** | **Shows the real product most; the limits are impossible to miss. Its opening differs from the download page's.** |
| D · Questions | A short opening, then answers to what a careful visitor asks, with an index that stays in view, like the guide. | Easiest to skim; least visual. |

**Ariel picked C** (2026-12-01). Recommended because it shows the product most, which serves users, and puts the honest
limits where an evaluator notices them.

Two changes from the drawing as first shown, made before this document (**my call**, to match what was agreed): the first
tour step was about keys but showed a login, so it is now about logins; and the agreed outline's everyday points
(auto-lock, separate vaults, the recovery key, `.env` files) had dropped out, so they return as a row of four, "Made for
every day", under the tour. The board was redrawn with both.

**Then C's sections were redrawn** (2026-12-01). With the design approved, Ariel asked for different directions ("too
plain, I think") and freed the look from the blue-and-cream family. Round 2 drew four richer directions: E Holographic
foil (dark, an iridescent rosette), F Banknote (mint security paper, a guilloché frame and seal), G Stencil poster (a huge
line-filled wordmark, teal and pink) and H Petal wallpaper (the mark as plum and lilac wallpaper). Ariel then kept C's
opening ("I like the hero section but from there, it's kind of bland") and asked for the sections below it to change.
Round 3 drew three treatments under C's opening: C1 Bento (a mosaic of tiles), C2 Engraved plates (framed screens with a
round magnifier, seals, a certificate) and **C3 Bands in depth** (full-width cream, blue and navy bands; each screen
leaning back with a close-up of its detail in front). **Ariel picked C3** ("C3"). Recommended was C2, for carrying the
opening's engraved idea down the page; C3 has the most depth and movement. The opening is C's as approved.

## The look

The site's existing system, unchanged: the same colours (light by default, dark from the visitor's setting), Geist and
Geist Mono from the site's own files, the engraved three-petal picture, the same buttons, the same widths (content up to
1180 px, 48 px side margins; 16 px on a phone). What is new:

- **The opening** is all blue (`--hero`), centred: the preview pill, the headline in two lines, the lead line, two buttons
  side by side, and a meta line. Below them **the stage**: the video "A day of client work" in the browser's own player
  (`<video controls preload="none">`, 16:9, its cover a frame of the video, see "The video"), up to 1024 px wide inside
  1120 px with 48 px sides, rounded only at the top (14 px), its foot meeting the end of the blue, so the window seems to
  rise out of the opening. (Before Task 13x the stage showed the app screenshot `vault.png`; that picture is now the
  README's alone.) No band under the opening: the window's foot is the edge. **No engraving in the opening**
  (**my call**, from the re-check): the drawing set a large faint engraving behind the window, but redrawn at 1280, 1536
  and 390 wide it cannot be seen. The window covers its middle, and the mark's two lower petals fall below the end of
  the blue. Making it show would mean putting it behind the headline or turning the logo upside down. So the opening is
  plain blue with the window, as the drawing actually looked when it was picked. The engraved picture stays the
  download, guide and not-found pages' own, and the petal mark is in the top bar and the footer.
- **Bands:** under the opening the page runs in full-width bands: the tour on the paper (`--bg`), one blue band
  (`--hero`) holding "Made for every day" and the fine print, and a deep navy band (`--deep`: `#0c1633` light, `#060912`
  dark, so it still differs from the dark theme's blue) holding "How it's built" and the maker line. Bands are 104 px
  top and bottom (64 px on a phone).
- **The tour (three scenes in depth):** each scene is a text block (heading 36 px, one paragraph at 17 px) beside its
  screen, 4 : 8, the image side alternating (the middle scene mirrored). The screen leans back in perspective
  (`perspective: 1600px`; `rotateY(-14deg) rotateX(4deg)`, origin 70 % 50 %; mirrored: `rotateY(14deg)`, origin 30 %),
  rounded 12 px, with a long soft shadow. In front of it, at its lower outer corner, stands a **close-up card**: the
  same screenshot cropped to the detail the scene talks about, 38 % of the scene's image width, rounded 14 px, with a
  4 px white ring and a deeper shadow, so the detail reads at a glance. The close-ups, in the screenshot's own pixels
  (x, y, width, height): passwords `item.png` 896, 180, 368, 184 (the username, the hidden password, Copy password and
  Reveal); files `files.png` 896, 445, 368, 345 (the attached files with Open, Save a copy, Replace file); backups
  `backup.png` 896, 120, 368, 330 (Back up, Test a backup, Open a backup, Restore a backup). Each close-up is its own
  `<img>` of the same file inside a box that crops it, sized and placed by a class per close-up in `styles.css` (no
  inline style: the Content Security Policy forbids it). At 800 px and below the scenes stack (text first), nothing
  tilts, and the close-up no longer overlaps: it sits under its full screenshot, as wide as the column allows up to
  368 px (its own pixel width), so its buttons stay readable on a phone. Each scene's heading is an `<h2>` (the tour has
  no heading of its own), styled by class, and the text comes before the images in the page's order in every scene,
  the mirrored one included.
- **The band into blue:** after the tour, the download page's dotted band, turned over (paper dots dissolving into the
  blue), joins the paper to the blue band. Not drawn in a contrast theme.
- **"Made for every day"** on the blue band: four cream tiles (`--hink`, rounded 20 px, 26 px padding), each a drawn line
  icon (36 px, `--hero` stroke 1.6: a key, a padlock, two stacked vaults, a page of words), the heading in `#1f2a44` and
  the paragraph in `#545e75` in both themes (the light theme's `--ink` and `--dim`; the dark theme's `--ink` and
  `--dim` are light colours and would vanish on the cream tile).
- **The fine print** on the same blue band, under its own heading: three columns (Protects against, Doesn't protect
  against, Not in this preview) in `--hdim` with `--hink` sub-heads and bold words, then the link to the full list. No
  closing line under it (see "No stop line" below).
- **"How it's built"** on the navy band: four cells divided by 1 px lines (`--hink` at 14 %) in a 20 px rounded block,
  cream text, "Costs: …" at 75 %, the links in `--hink`; then "Made by Ariel Maningas". The footer follows with no rule.
- **Focus on the bands:** links on the blue and navy bands take the light focus ring (`--focus-blue`), as the opening's
  do; in the light theme the shared `--focus` is the same blue as the band.
- **No motion**, as on the rest of the site; the depth is drawn, not animated.

### The top bar, on every page

`Petalock` (the mark and name, linking to `/`), then Download (`/download/`), Guide (`/guide/`), Source code (the
repository). On a phone today "Source code" is hidden (`.hide-s`); Ariel saw it missing (parked 2026-12-01). From 640 px
down the bar becomes two rows: the mark and name on the first, the three links on the second (gap 22 px, 15 px type).
All three links show at every width on all four pages; `.hide-s` is removed. The current page's link is underlined
(`aria-current="page"`); on the landing page that is the brand link, which is not underlined (the brand is never
underlined).

## The landing page, top to bottom

1. **Skip link** ("Skip to content"), then the top bar.
2. **The opening:** pill, headline, lead, buttons, meta line, then the stage. On a phone the headline's line break is
   dropped, and the buttons go full width and stack.
3. **The caption** under the window, centred, small, `--dim`, and under it "What happens in the video": a disclosure
   holding the video's text alternative (see "The video").
4. **The tour,** on the paper: passwords (`item.png`), files (`files.png`, image left), backups (`backup.png`), each with
   its close-up. At 800 px and below each scene stacks, text first, flat, the close-up under its screenshot.
5. **The band into blue.**
6. **"Made for every day",** on the blue: four tiles (two at 1000 px and below, one at 640 px and below).
7. **"The fine print, up front",** on the same blue. At 1000 px and below its three columns stack.
8. **"How it's built",** on the navy: four cells (two at 1000 px and below, one at 640 px), each a heading, a paragraph,
   "Costs: …", and a link to the section of SECURITY.md that backs it. Then "Made by Ariel Maningas".
9. **Footer:** the mark and name; links Download, Guide, Source code, Security policy (the download page's name for the
   same SECURITY.md link); the licence line, the maker, and the site note.

**Where things point:** every download button on this page goes to `/download/` (the download page, with its warnings
and its file check), in both release states; since 2026-12-03 nothing on the site starts a download by itself (see "2026-12-03: the
start page removed, the tab icon", below). Nothing on this page links the installer itself: the download page's own
button is the only way to it, after its warnings. "Read the guide" goes to `/guide/`. The "How it's built" links go to
`https://github.com/sumguywhowantstobuild/petalock/blob/main/SECURITY.md#<anchor>` for the anchors named below; the
site's tests check each anchor exists in SECURITY.md as a heading.

**Before the first release** (`site/release.json` is exactly `{"tag": null}`): the meta line ends "The first preview
isn't out yet." and the download button links to `/download/`, whose own page shows "Coming soon". With a release: "Free and
open source · Version {{version}} · Windows 11, 64-bit", the version from the same verified release the download page
uses. Nothing else changes.

### The words

Word for word; the site's tests check them. `·` is the middle dot the site already uses.

- **Title:** Petalock: password manager and file vault for Windows
- **Description** (`<meta name="description">`): A password manager and file vault for Windows that keeps logins, keys,
  notes and files encrypted on your own PC. Early preview, free and open source.
- **Pill:** Early preview · Unsigned · Not independently audited
- **Headline:** Passwords, keys and files. / On your PC, encrypted.
- **Lead:** A password manager and file vault for Windows. No server, no account, no cloud.
- **Buttons:** Download for Windows · Read the guide
- **Video link** (under the meta line, added 2026-12-15; Ariel: "As long as they can see that there is a video, it's not
  visible on petalock when you open the website"): ▶ Watch the video 45 sec, a plain link to the stage (`#film`), so a
  visitor sees there is a video without scrolling. A plain link, because the site runs no scripts.
- **Meta, before the first release:** Free and open source · Windows 11, 64-bit · The first preview isn't out yet.
- **Meta, with a release:** Free and open source · Version {{version}} · Windows 11, 64-bit
- **Caption** (the stage is a `<figure>`, this the first paragraph of its `<figcaption>`; the player's name says what it
  is): A day of client work: a 45-second video, music and no voice. The client names, client addresses and demo keys in
  the video and these pictures are made up.
- **The video's player name** (`aria-label`): Video: A day of client work
- **The video's text alternative** (a `<details>` under the caption, inside the `<figcaption>`; summary): What happens
  in the video. An ordered list of five items: (1) 9:00, sign in to the Acme portal. Quick search finds the Acme client
  portal login and its password is copied; Petalock shows it clears from the clipboard in 30 seconds. The portal says
  "Signed in." (2) 11:30, a new API key for Acme. A dashboard shows the key once and it is copied. Ctrl+Shift+L opens
  Petalock's "Save what you copied" box, with the folder Acme Co picked, and Petalock says "ACME_LIVE_API_KEY saved in
  Acme Co. Clipboard cleared." (3) 15:00, Acme's brand files. Globex and Initech are each one click away, and the Acme
  Co folder keeps its files next to its logins. (4) 18:00, done for the day. Petalock switches to its dark look, then the
  vault is locked: "Locked. Kept on your PC." (5) The end: Petalock. Every client. Every key. One place.
  petalock.arielmaningas.com
- **Tour, passwords: "Passwords, hidden until you ask":** Passwords stay hidden until you ask. Copy one and it clears from the
  clipboard after 30 seconds (you can change it), and it stays out of Windows clipboard history.
- **Tour, files: "Real files, next to the logins":** Real files next to the logins: contracts, designs, archives, encrypted in
  pieces. Open one or save a copy.
- **Tour, backups: "Backups you can test":** Back up a vault to one encrypted file, test it without restoring, and restore it when
  you need it. The vault it replaces is kept.
- **Made for every day:**
  - Keys and .env files: API keys grouped by project. Paste in a project's whole .env, or take it out again. A shortcut
    saves a key you just copied.
  - Locks itself: After 5 minutes without keyboard or mouse use anywhere in Windows (you can change it; long jobs
    such as adding files or a backup pause the count while they run), and when Windows locks or sleeps.
  - Separate vaults: Each with its own password: one for work, one for home. Keep several open and switch between them.
  - A way back in: A 24-word recovery key, shown once, opens a vault if you forget its password.
- **The fine print, up front:**
  - Protects against: A stolen copy of a vault folder: without the password or the recovery key it shows no titles,
    usernames, file names or contents, only the vault's name, its password-guessing settings, counts, sizes and dates. / Changed bytes: a changed byte in
    a vault's items, files or header is detected, then refused or warned about. / Guessing: each guess takes about a
    second on the PC that made the vault, and at least 64 MiB of memory.
  - Doesn't protect against: Malware on your PC while a vault is open: it can read what Petalock can. / Someone who has
    your password or recovery key. / A weak password: it makes guessing slow, not impossible. / Someone with an old copy of
    the vault and its old password or recovery key: changing them doesn't lock that person out, and they can read current
    and future items and files too if they get copies of them. / Someone who can write to the vault folder
    putting back an older copy of an item, or deleting one. / Copies Windows makes of memory, such as the page file. Turn
    on BitLocker or Device encryption.
  - Not in this preview: **Unsigned.** Windows can't tell who made the file, so it may warn you before it runs. / **Not
    independently audited.** No independent security expert has audited the code, and no audit is planned. The code is
    public. / **No
    automatic updates.** Install a new version over the old one; your vaults stay. / **Windows 11 only.** 64-bit.
    Windows 10 should work but hasn't been tested.
  - Link under the three columns: Everything it doesn't protect against → SECURITY.md
    (`#what-petalock-does-not-protect-against`)
- **How it's built** (heading, paragraph, cost, link text → SECURITY.md anchor):
  - No home-made encryption. Argon2id and XChaCha20-Poly1305 from well-reviewed Rust libraries; only the small encoding
    around them is ours. Costs: Fewer choices: the format follows what those libraries do. → How it encrypts
    (`#how-petalock-encrypts`)
  - The window never holds a vault or file key. The screens talk to Rust through a locked-down bridge: every command is
    checked there, vault and file keys never cross it, and the screens can't hand Rust a file path. Costs: More code at
    the bridge, written once. → How the app is locked down (`#how-the-app-is-locked-down`)
  - Tested on the real app. Every change runs the tests on Windows and Linux, a security scan, end-to-end tests that drive
    the release app, and the installer on a fresh test machine. Costs: Slow checks: minutes on every change. → How this
    is checked (`#how-this-is-checked`)
  - Honest instead of audited. Before each release the security notes are walked through against the code, and the
    known limits are written down. Costs: It is not an audit, and says so. → Honest limits (`#honest-limits`)
- **Maker:** Made by Ariel Maningas (the name links to `https://github.com/sumguywhowantstobuild`)
- **Footer line:** Free and open source (MIT). Made by Ariel Maningas. This site runs no scripts and loads nothing from
  other sites; the installer itself downloads from GitHub.

Every claim above is from README.md or SECURITY.md as they stand on 2026-12-01 (protections R1 to R3, "does not protect
against", "Honest limits", "How this is checked"); a change to those documents that contradicts a line here changes the
line in the same pull request.

**Alt text:** each tour screenshot's alt is its README description: "A login open, its password hidden", "A login with
its attached files", "Settings: back up, test a backup, restore, export" (the README's opening picture, "A vault with
keys from a project's .env, logins and a note", is the README's alone now; the video is named by its `aria-label`, not an
alt). Each close-up's alt says what it shows: "Close-up: the password field, hidden, with Copy and
Reveal", "Close-up: a login's attached files, each with Open and Save a copy", "Close-up: Back up, Test a backup and
Restore in Settings". The tour headings' wording carries the meaning, so the close-ups add detail, not new claims. The
icons, the band and the petal marks are decorative (`aria-hidden`).

## The start page (`/download/start/`): removed

Task 13j added a short page here that started the download by itself (one `<meta http-equiv="refresh">` to the verified
installer address, in the release state) with the warnings on screen. It was removed on 2026-12-03: see "2026-12-03:
the start page removed, the tab icon", below, for why and for what replaced it. Its text, drawn page and tests are in the
repository's history (the commit before the removal).

## The other pages

- **Download page:** moves from `site/index.html` to `site/download/index.html`, served at `/download/`. Its steps and
  checks stay as they are, and so do its words but one; its links change: the top bar (above; "Download" is its current
  page) and the brand link to `/`. Its title stays "Petalock: download for Windows". Its own in-page links (`#open`,
  `#check`) still work, now under `/download/`. **The one word change:** "Not independently audited" reads "No outside
  security firm has checked Petalock's code, and none is planned. The code is public, so anyone can read it." in place
  of "… Petalock's code yet. …": "yet" suggests an audit is coming, which SECURITY.md ("none is planned", spec 11) and
  the landing page say it isn't, and the two pages are one click apart (**my call**, from the builder check; its word
  test changes with it).
- **Guide:** "download page" links go to `/download/`; the top bar as above; its install section (and the same section
  of `docs/GUIDE.md`) says "If GitHub shows an error instead of downloading, try the download page's button again in a
  few minutes, or get it from Petalock's releases on GitHub." ("Petalock's releases on GitHub" links
  `https://github.com/sumguywhowantstobuild/petalock/releases`), in the guide's word test. (It first sent the reader
  back to the download page, which suited the start page; it changed with the start page's removal, 2026-12-03.)
- **Not-found page:** its first button reads "Go to the download page" and goes to `/download/`; the second stays "Read the
  guide". The top bar as above.
- **Outside the site:** `docs/GUIDE.md`'s four "download page" links and the README's link become
  `https://petalock.arielmaningas.com/download/`. Sentences naming the site's address as the official place
  ("Get Petalock only from petalock.arielmaningas.com …") stay: the address is still official. The sentence in
  README.md and SECURITY.md that sends a copy from elsewhere to be checked "against the fingerprint on
  petalock.arielmaningas.com for the version it offers" names the address as where the fingerprint is, which after the
  move is the download page: it reads "against the fingerprint on petalock.arielmaningas.com/download/ for the version
  it offers", and the test that pins it (`COPY_CHECK` in `scripts/site.test.mjs`) changes with it (**my call**, from the
  builder check: a security instruction must point at the page that holds what it describes). The app's Help opens
  `/guide/`, which does not move, so the app does not change.
- **No stop line, anywhere:** the sentence "Don't store real passwords in it yet." (and the guide's "Please don't keep
  your real passwords in it yet.") is removed from the landing page and from README.md's status line, CHANGELOG.md's
  unreleased entry, SECURITY.md's opening, `docs/GUIDE.md` and `site/guide/index.html`; the facts beside it stay in each
  (unsigned, not independently audited), and each that ends at those two facts gains "No independent audit is
  planned." (CHANGELOG.md, both guides and SECURITY.md's opening; README.md already says "none is planned"). Why (Ariel, 2026-12-01: "We should encourage them to
  use it … What's the purpose if we are scaring them off?"): the sentence told every visitor not to use the app, and its
  "yet" promised an outside check nobody has planned. The disclosures carry the honesty; the tests, the security
  walk-through before each release and "How it's built" carry the evidence, shown as how it was built, never as an
  audit. The guide's word test (`"Petalock is an early preview: it is unsigned and has not been independently
  audited."`) still holds and gains "No independent audit is planned."; a new test checks that neither "Don't store
  real passwords in it yet" nor "Please don't keep your real passwords in it yet" appears, in whitespace-collapsed text,
  on any of the five built pages in both release states or in README.md, CHANGELOG.md, SECURITY.md and `docs/GUIDE.md`
  (design documents, which quote it, are not checked).
- **Documents that describe the site:** SECURITY.md "How this is checked" ("The site's tests check the download page's
  and the guide's words …") names the landing page too; RELEASING.md's step that opens the live page, and the live
  checks in `docs/releases/TEMPLATE.md`, name the landing page and `/download/` beside the guide and the not-found page,
  and the template gains a by-hand try of the landing page's button in Edge, Chrome and Firefox;
  the header comments of `scripts/site-build.mjs` ("Only the three templates …") and `site/styles.css` say the four pages
  and the images.
- **No old links break:** no release has been published, so nothing outside this repository points at the download page
  except the address itself, which now opens the landing page, one click from the download page. No redirect file is
  added (the deploy check refuses routing files).

## Build and files

- **Templates:** `site/index.html` becomes the landing page; `site/download/index.html` is the download page;
  `site/guide/index.html` and `site/404.html` stay. The build's page list grows from three to four (it was five from Task
  13j to Task 13y, with the start page).
- **Screenshots:** the build copies the three named files `{item,files,backup}.png` from the images folder to `img/`
  in the output (Task 13x: `vault.png` is no longer one of them; no page shows it, and it stays in `docs/images/` for the
  README). One source for the README and the site, so the two can't drift (**my call**). The images folder is
  `<site>/../docs/images` (with the default `--site site/`, the repository's `docs/images/`); the build applies to it
  and to each of the three files the same checks it applies to `--site` and its files (a real folder, no link or
  junction on the way, each a regular file). The tests' temporary copy of the repository copies `docs/images/` beside
  `site/`, the test's list of expected output files gains the three images, and `site.yml`'s push `paths` gain
  `docs/images/**`, so a changed screenshot redeploys the site. Each `<img>` has its `width="1280" height="800"`, so nothing jumps while
  it loads; the tour's images and close-ups all load lazily (`loading="lazy"`: the opening is the video now). A close-up
  is the same file, so it costs no extra download.
- **The video and its cover:** the build reads `site/media/a-day-of-client-work.mp4` and `.jpg` (as regular files in real
  folders, before any page is made) and publishes them, byte for byte, under `media/`; nothing else in `site/media/`
  is copied. See "The video".
- **Styles:** the landing page's rules go into the one `styles.css`, as for every page (no inline style: the Content
  Security Policy allows the site's own style sheet only). The board's option CSS is the starting point, scoped to the
  landing page (a `landing` class on its `<body>`), media queries and its footer rule included: the download page already
  uses `.g4` and must not change. The drawing's `style` attributes (crop numbers, spacing) become classes. The site's
  tests check the built pages have no `<style>` element and no `style` attribute.
- **Headers:** the policy gains one source, `media-src 'self'` (Task 13x), after `img-src 'self'`; nothing else in
  `_headers` changes. `img-src 'self'` already allows the screenshots and the video's cover.
- **Contrast themes** (`forced-colors`): the band into blue is not drawn; each band gets a 1 px `CanvasText` top border;
  the screenshots and the video keep a 1 px border and the close-ups 2 px, so they still stand apart from their screen;
  text takes the system colours.

## The video

(Task 13x. This section was "The video, later": the launch video exists now and takes the stage's place.) The video
"A day of client work", 45.5 s, 1920×1080, H.264 and AAC, music and a few effects, no voice, 9,245,777 bytes (SHA-256
`56f8a1287985f12c2cb9c055561ea93f4cef2085e5c474213f9f09b511ecbecb`, which a test pins). Public words say "video".

- **The player:** the browser's own, `<video class="film" controls preload="none" width="1920" height="1080" poster=…
  aria-label="Video: A day of client work">` with one `<source type="video/mp4">`, inside the stage's window. No `src` on
  the `<video>`, no `autoplay`, `loop` or `muted`, no fallback content: it plays only when pressed, and before that only
  its cover is fetched. The video is hosted on this site (`/media/a-day-of-client-work.mp4`), which is why the policy
  gains `media-src 'self'`; the README plays the same video through GitHub's own upload instead.
- **The cover** is a frame of the video, the Acme Co folder in the light theme at 4.3 s (`site/media/a-day-of-client-work.jpg`,
  1920×1080), not `vault.png`: that picture is 16:10 and the video 16:9, so it would show bars until pressed and then
  jump to another picture.
- **Versioned addresses:** the pages name each file by its content, as the style sheet is (Cloudflare Pages lets browsers
  keep files for 4 hours): `/media/a-day-of-client-work.mp4?v=<12 hex>` and `.jpg?v=<12 hex>`, the first 12 hex digits of
  each file's SHA-256, worked out by the build from the very bytes it writes.
- **The text alternative** is the caption plus "What happens in the video", a `<details>` (the summary centred in the
  caption's colour and size, the list left-aligned up to 640 px wide, the summary with the site's focus ring), both inside
  the `<figcaption>`, which stays the figure's last child. No script is needed. The video has music, a few effects and
  on-screen words, and no voice; the list meets WCAG 2.2 1.2.3 (level A). Level AA's 1.2.5 asks for an audio-described
  version as well: parked for Ariel's decision (another render with a voice; the same information is in the list).
  Captions (1.2.2) are not needed: for each sound the picture alone shows what the sound signals at that moment.
- **The focus ring** of the player is drawn inside the window (the window clips what is outside it), 3 px in the brand
  blue, which stands out on the cover's light frame in both themes (a test measures it against the cover's own edge).
- **Not under the MIT licence:** `THIRD-PARTY-NOTICES.md` says so and names the music's and the effects' terms; the
  README's licence section points there.

## Testing

The task that builds this owns the tests, in the site's existing test files:

- **Words:** every line in "The words" checked word for word on the built landing page, in both release states.
- **Links:** every link on the four pages resolves: internal ones to a file in the built folder (`/download/`,
  `/guide/`, each in-page anchor), the five SECURITY.md anchors to headings that exist, no `href` on the landing page
  contains `/releases` (so nothing on it reaches an installer); its download button links `/download/` in both
  release states. The download page's existing tests run against `/download/`.
- **No start page (since 2026-12-03):** the installer address appears on no page but the download page; no built page
  links `/download/start/`, and the build's output has no `download/start/` (a start page left in `site/` is not
  published); the download page's "Open it" step is checked against the pinned approved paragraphs.
- **Nothing from elsewhere, and the headers:** as today, now including the landing page and `img/`. The static guard is
  given the state and the resolved release (for the addresses a page may carry) and allows no `<meta
  http-equiv="refresh">` anywhere, in either state. Planted faults that must fail: a refresh on any page, however
  written. The guard's existing assertions follow the four pages: all four output paths pinned in both states, and its
  download-page drawing check reads `download/index.html`. Its `<link>` rule allows exactly the style sheet and the
  three icon links (see the amendment below).
- **In a real browser** (the site browser test), on all four pages at 1280×800 and 390×844, light and dark: no
  sideways scroll, all three top-bar links visible (the phone fix), and the axe check passing with its skipped count
  recorded.
- **The video** (Task 13x), on the built pages in both states: the policy exactly as written (with `media-src 'self'`,
  nothing else new); exactly one `<video>` in the build, in the landing page's stage, with an allow-list of its
  attributes (so `src`, `autoplay`, `loop`, `muted` in any spelling each fail), its `poster` and the one `<source>`
  (a direct child of the `<video>`) at their versioned addresses, worked out independently from the source files; no
  `<audio>`, `<track>`, `<embed>`, `<object>` or `<iframe>` anywhere; the caption, the player's name, the summary and the
  five list items at their places, word for word; the pinned video, the cover a 1920×1080 JPEG, each built file equal to
  its source, each version changing with its own file alone; the two files read as regular files, before any page is
  made; the README's upload line directly under its status box, followed by the template's own caption and list.
  Each planted fault is alone in an otherwise valid build, and the same build unchanged is clean.
- **In a real browser, the video**, a cold profile per case at 1280×800 and 390×844, light and dark: no sideways
  scroll; before any press the cover is requested at its exact versioned address, answers 200 and decodes, the player is
  paused at 0 and the video is not requested; then a press on the native control's play button requests the video at its
  exact address (`currentSrc` agrees) and its clock passes 1 s within 10 s; by keyboard Tab reaches the player and the
  summary, each with a visible ring not clipped by the window, Space plays and pauses, and the details open and read the
  five items in order; the ring is at least 3:1 against the cover's edge; axe passes with the details open (its
  `video-caption` "needs review" is recorded); in a contrast theme the video keeps a 1 px `CanvasText` border. The
  browser's own icons for the player's controls arrive as `data:` requests and are told from a request elsewhere by
  reading each.
- **In a real browser, the landing page only** (`/`), light and dark: the six tour images, all with `loading="lazy"`;
  each of those six images scrolled into view and waited for, then `naturalWidth` 1280;
  each close-up's box showing its stated region (its image's offset and scale match the design's numbers); at 801 wide
  the scenes side by side and tilted, at 800 and 390 stacked and flat (no transform); at 1001 wide the tiles and "How
  it's built" in four columns and the fine print in three, at 1000 two, two and one; at 390 each close-up under its
  screenshot and at least 300 px wide; the tiles' heading and paragraph colours `#1f2a44` and `#545e75` in dark as in
  light; every link on the blue and navy bands showing the `--focus-blue` ring when tabbed to. One more case at 1280
  wide with `forced-colors: active`: the band into blue hidden, each band's 1 px top border, the screenshots' and the
  video's 1 px and the close-up boxes' 2 px borders. Whether each close-up shows its named buttons readably is looked at by eye on the
  built landing page at 390 wide, when it is built and whenever a screenshot is replaced, since matching numbers can't
  tell.
- **In a real browser, the landing page's button** (2026-12-03): a real press of "Download for Windows" ends on `/download/`,
  in both release states. On the live site after each release the same is tried by hand once each in Edge, Chrome and
  Firefox on Windows, and written in the release record: a prompt the browser shows (where to save, keep or discard)
  noted apart from a failure; and once in Edge with Narrator and the keyboard only: the title is read out, and the stop
  rules and the check link can be reached. The existing browser load that records every request
  (`site_loads_nothing_from_elsewhere (browser load …)`) visits the landing and download pages in both states and the
  guide and the not-found page in the release state, and ignores no console message about a favicon.
- **After it goes live:** the landing page, `/download/` and `/guide/` answer 200 on petalock.arielmaningas.com with the
  four headers exact; `/download/start/` answers 404 (the not-found page); the three icon files answer 200;
  `/download` (no slash) reaches the download page, through Cloudflare Pages' own redirect to `/download/` or directly.

## Drawings

The drawn files are with the project's private design notes, like the download page's: `plan5-landing/build3.mjs` draws
the pick, `out/c3.html` (light; C's opening from `build.mjs`, which must run first), with C1 and C2 beside it and the
board `out/round3.html`; `build.mjs` draws round 1 (A to D, board `out/index.html`) and `build2.mjs` round 2 (E to H,
board `out/round2.html`). Full-page captures are in `plan5-landing/shots/`. No dark drawing of C3 was made: dark mode
follows the tokens above. Where this document and the drawings differ, this document wins.

## Review

Reviewed before approval by a fresh Opus 5.5 at high (Codex had reached its usage limit), 2026-12-01: 2 high, 5 medium,
5 low, all fixed in this document (two claims that were false against SECURITY.md, an overstated integrity line, missing
limits and a link to the full list, "Not done yet" over "none is planned", where the screenshots come from, the stop
line's contrast on blue, and test and document details). One re-check by a fresh Opus 5.5 at high closed all twelve and
raised one medium and two low, fixed here: the engraving behind the window could not be seen (dropped, see The look), a
heading that could be read as covering the recovery key, and two fine-print lines that said less than SECURITY.md.
After approval Ariel moved the sections below the opening to C3 and dropped the stop line (above); those changes are
reviewed as a set before re-approval. `out/c3.html` is redrawn without the stop line. That review, by Codex
(GPT-6.2 Astra at high), 2026-12-01: 2 high, 7 medium, 2 low, all fixed here: the tiles' text unreadable in dark, the
auto-lock line saying less than SECURITY.md (what idle means, long jobs pausing it), the focus ring lost on the blue
and navy bands, the audit-plan fact where the sentence goes, a removal test that covers both wordings, the option CSS
scoped so the download page can't change, the phone close-ups too small to read, a contrast-theme check, files named
in the old-copy line, the tour's heading level, and exact breakpoints and lazy-loading checks. One re-check (Astra at
high) closed eight and left three partly open, with one new medium and two low; all fixed here with the reviewer's own
smallest fixes, without a further round: the audit line matches SECURITY.md's words, the browser checks split into
all pages and the landing page alone, all seven images are checked to load, both breakpoints are checked on each side,
and the phone close-ups are judged on the built page. Ariel re-approved the design as it stands, 2026-12-01. Ariel then
added the start page (one click starts the download, the help on screen while it downloads); its review by Codex
(Astra at high), 2026-12-01: 1 high, 4 medium, 2 low, all fixed here: the refresh at delay 0 so the accessibility check
passes, the heading and fallback inside `<main>`, the file-check line naming the official sources again, a test path
through GitHub's redirect and a by-hand try in Firefox too, the static guard pinned to the one verified address, the
search-engine and footer lines saying exactly what they do, the guard's five-page details, and the before-release
title and `aria-current`. One re-check (Astra at high) closed five and left two partly open, with one new medium and
two low. Fixed here without a further round: "when the browser accepts the download", what happens if GitHub shows an
error and the guide's line for it, the title and heading tested as written, and a by-hand Narrator and keyboard try.
Parked, by weighing: a line beside the landing button saying the download starts by itself (the start page opens and
says so at once; small gain, and it would change the approved opening words), and an HTTPS second origin in the test
(the local test origins count as secure in the browser, and the by-hand tries on the live site cover real HTTPS;
certificates in the test cost more than they catch). Ariel approved the start page, 2026-12-01 ("Approve start page").

## Out of scope

A second video ("The reel"), caption or subtitle files, an audio-described version of the video (parked for Ariel's
decision), a portfolio site at arielmaningas.com, app changes, translations, visitor counts or analytics of any kind,
forms, a newsletter, testimonials, and any script.

## 2026-12-03: the start page removed, the tab icon

Ariel's two picks on 2026-12-03 ("Go, A and B"): the tab icon (option A) and the landing button (option B). Plan 5, Task 13y.

**The button and the start page.** The landing page's "Download for Windows" opens `/download/` in both release states,
where the warnings and the file check are; it never links an installer (`landing_never_links_an_installer` stays). The
start page (`/download/start/`, above) is removed: its template, its entry in the build's page list (five pages became
four), its styles, its tests and its words in the documents (RELEASING.md, `docs/releases/TEMPLATE.md`, SECURITY.md, the
build's header comment). Why (the independent reviewer's advice of 2026-12-03, which Ariel took as his pick B): the
download page is where the warnings and the file check are, and it keeps its warnings before its own button, while the
start page began the download before the visitor had read any of them. Nothing on the site now starts a download by itself, so
the site's pass mark (RELEASING.md, the record's section 9) says that no page requests another site by itself, and the
static guard allows no `<meta http-equiv="refresh">` anywhere. The download page's opening line gains, after "Which
warnings mean stop?", ` · Check the file matches`, a link to `#check` (the check's own step; the heading there reads
"Check the file matches (optional)", and the check stays optional everywhere). No redirect file is added (the deploy refuses
routing files): an old link to `/download/start/` gets the not-found page, which links home and to `/download/`.

**The tab icon.** Three files in `site/`, made by `scripts/make-icon.mjs` (whose `--check` compares them, by pixels for the two
rasters, by text for the SVG) from the app icon's own small solid trefoil, so the tab, the taskbar and the top bar show one
mark:

- `icon.svg`: standalone (`xmlns`, `viewBox`, the path of `icon()` in `scripts/site-picture.mjs`, no script and no reference
  to anything else). The colour is on the path itself (`fill="#5B7BA8"`, the app icon's slate blue: 4.3 to 1 on a white tab,
  3.7 to 1 on a dark one, so it reads with no style at all). One `<style>` rule, `@media (prefers-color-scheme: dark)`,
  lightens it to `#BCD0EC` (the dark taskbar's colour, 10 to 1 on a dark tab).
- `favicon.ico`: 16, 32 and 48 pixel frames, each drawn at its own size, transparent, slate blue.
- `apple-touch-icon.png`: 180 by 180, the mark in white on an opaque slate blue square, a fifth of the square as padding
  above the mark (iOS rounds the corners and puts black behind transparency).

Every page's `<head>` names them after the style sheet, in this order: `<link rel="icon" href="/favicon.ico?v=…"
sizes="32x32">`, `<link rel="icon" href="/icon.svg?v=…" type="image/svg+xml">`, `<link rel="apple-touch-icon"
href="/apple-touch-icon.png?v=…">`, each version the first 12 hex digits of the file's SHA-256, as the style sheet's. (The
ICO's `sizes="32x32"` keeps Chromium on the SVG.) The static guard's `<link>` rule allows exactly the style sheet and these
three, and the test server types `.ico`. A web app manifest and its 192 and 512 icons are not made (no install-as-app use).

**What was seen in a browser (Edge 158.0.4370.45, Windows 11, headed, a fresh profile, the built release-state site served
with the real `_headers`; Firefox is not installed on the PC that built this, so it was not looked at).** Headless Edge asks for
`/icon.svg?v=…` on a page load (and not for the ICO or the touch icon), and it is answered 200. The SVG loaded as an `<img>`
under the policy has a non-zero width. In a headed window the tab shows the mark: with the light tab strip the mark's
pixels measure `#5D7DA9`, the slate blue (anti-aliased); with the dark one `#BBCFEB`, the lightened colour, so the dark
`<style>` applies although the policy is `style-src 'self'` (the favicon is not a page of the site, and its inline style is
not blocked). Where a browser or version does block it, the mark still shows in slate blue, which is what the colour on
the path is for. Firefox and Chrome are for the by-hand try after the deploy (the browser line of `docs/releases/TEMPLATE.md`, section 9, which
records whether the tab shows the mark and, on a dark tab, which colour); the Firefox result is written here after the deploy.
