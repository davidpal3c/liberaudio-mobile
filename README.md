# LiberAudio

Two adjacent but deliberately separate projects. They overlap in theme ("free your music from the
places it is trapped"), not in code. Do not merge them without a decision to do so.

| Folder | What it is | State |
|---|---|---|
| `screenshot-rescue/` | The original product: OCR the Shazam screenshots in your camera roll, match them against Apple Music / Deezer, and write them into playlists without ever duplicating a song. | Specified (`LiberAudio_Project_Spec_v1.md`), plus a failure-mode review and stack decision (`DESIGN_REVIEW_v2.md`). No code yet. |
| `liber-lib/` | The new one: export your entire streaming library — liked songs, playlists, albums, followed artists — as portable, open data you own. Spotify first. | Working CLI, verified against a fixture library. Not yet run against a real account. |

`liber-lib` was previously called `library-liberator`; the folder, the package name and the docs were
renamed on 1 December 2026. Environment variables keep the `LIBERATOR_` prefix on purpose, so an
existing `.env` and any script using it keep working.

## Why they stay apart

`liber-lib` is useful on its own, today, by one person, with no app-store review, no subscriptions and
no native modules. `screenshot-rescue` is a mobile product with a paywall and two platform review
processes. Coupling them now would slow the first down to the speed of the second.

## The one sanctioned link

`liber-lib` writes `library.json` (`schemaVersion: 1`: tracks with ISRCs, likes, playlists with
ordered items). `screenshot-rescue` may *optionally* read a copy of that file to seed its matcher, as
described in `screenshot-rescue/DESIGN_REVIEW_v2.md` §6.

That link is a file, one direction, read-only, and optional at runtime:

- no shared code, no shared repository, no network call, no new dependency between the two folders;
- the app works exactly as specified if the user never imports a snapshot;
- either project can be deleted without breaking the other.

That is the only convergence permitted until a deliberate decision says otherwise.

## How work happens here

Decisions, order and current state live in files, not in chat — a compacted conversation must not
change what the project is doing.

| File | What it is for |
|---|---|
| `AGENTS.md` | Read order, work-item protocol, who does what, verification gate |
| `ROADMAP.md` | Every item with an ID, an acceptance criterion and a status |
| `DECISIONS.md` | Append-only registry of rulings (D1–D13) |
| `STATE.md` | The only mutable file: current goal, in flight, blocked, last verified |

Start with `AGENTS.md`. `/goal <ID>` makes one roadmap item the whole session.
