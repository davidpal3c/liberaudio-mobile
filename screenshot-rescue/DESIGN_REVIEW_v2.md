# screenshot-rescue — Design Review v2: failure modes, liber-lib leverage, stack

_Prepared 1 December 2026. Companion to `LiberAudio_Project_Spec_v1.md` and to
`../liber-lib/SPEC.md`. This document supersedes the v1 review on §5–§7 of the spec (ledger,
matching, providers) and settles the stack question. It changes no code: there is none yet._

**Scope of this pass.** The first review asked "is this buildable, and what is blocked?". This one
asks a narrower and more useful question: **where does this design produce a duplicate, and where
does it lose a song the user actually wanted?** Then: what a `liber-lib` snapshot is genuinely worth
to this app, and what to build it with.

---

## 0. What changed since the first review

| | First review (rev 3) | This one |
|---|---|---|
| Focus | Blockers, scope, delivery plan | The two failure modes the product promises never to have |
| Provider finding | Deezer is gated (F1) | Same, plus: with Deezer out, **the only auto-add provider needs an Apple Music subscription** — a product problem, not a schedule problem |
| Stack finding | "Expo Go cannot run this app" | Same, plus a concrete module shortlist, and a new Android MusicKit risk that changes the sequencing |
| New input | — | `liber-lib` now exists and emits a versioned `library.json`. Four uses of it are load-bearing, not cosmetic |
| Naming | `library-liberator` | Renamed to `liber-lib` (folder, package, docs). Env vars keep the `LIBERATOR_` prefix |

---

## 1. What "wrong" means here

The owner's shorthand is the right way to think about it, and it is worth writing down because it
inverts the usual machine-learning naming:

- **false negative → a duplicate.** The dedupe check failed to catch a song that was already there.
- **false positive → a wrong drop.** The check fired on an innocent song, and it was withheld.

Both are the *same* classifier — "is this song already handled?" — making opposite mistakes. Which
means they cannot be fixed by tuning independent parts of the app. They need one authoritative
answer, and the current design has three partial ones (OCR text, a ledger, the provider).

The decision, per candidate per provider: **add it, or don't.** Against what the user actually
wanted:

|  | user wanted this recording | user did not |
|---|---|---|
| **added** | correct rescue | **duplicate** (same recording again) · **wrong song** (a different recording) |
| **not added** | **wrong drop** — invisible forever | correct skip |

**The asymmetry is the whole design.** A duplicate is visible, cheap to fix (remove it, two taps) and
slightly embarrassing. A wrong drop is **unobservable**: the user never learns the song existed. So
the system must be deliberately biased:

1. When in doubt, **propose**; when certain it is already handled, **say why** — never skip silently.
2. Every skip must be **visible in the recap and reversible**. "Already in your playlist (12 Aug)" is
   a decision the user can audit. Nothing is.
3. A duplicate is an acceptable failure; a silent drop is not.

v1 breaks rule 1 and rule 2 in one specific place — the `deduping` stage removes candidates from
further processing and keeps no user-visible record. That is the highest-severity design bug in the
spec, and it is not the one the first review found.

---

## 2. Ten root causes

### R1 — Identity is provisional and never finalised *(produces duplicates)*

v1's ledger key is "hash(providerId + providerTrackId) **or** normalized(artist+title)". Two
different keys for one song, and nothing reconciles them. A track first written under the fallback
key is invisible to the lookup that matches on provider id, and vice versa — so the same song gets a
second write, with a clean record, and nothing looks wrong.

**Fix:** never key on a choice. One row per recording, carrying `isrc`, `content_key` and
`(provider, provider_track_id)` *together*, plus an alias table. A hit on any alias resolves to the
same row. Identity is promoted, not replaced.

### R2 — Dedupe runs before the authoritative identity exists *(duplicates + wrong drops)*

Already established as F2: pre-match the only identity is OCR-derived text, which is exactly what
OCR gets wrong. Two screenshots of one song with different noise produce two keys, both survive, both
match the same provider track, both are written. Providers will not stop you (§F5).

**Fix:** `content_key` pre-match is a *filter*, not a decision. The decision runs post-match, on
`(isrc | provider_track_id) × provider × target playlist`. Note the scope: "already handled" is a
property of a **playlist**, not of a song. Writing a song to Apple's playlist says nothing about
Deezer's, or about a second Apple playlist if the playlist model changes (D2).

### R3 — The ledger never reads the provider *(duplicates and permanent wrong drops)*

`written` is set from a 204 response. Reality can diverge three ways, and all three are silent:

| Divergence | What the ledger believes | What the user experiences |
|---|---|---|
| Crash between the API call and the ledger commit | "not written" | duplicate on resume |
| User deletes the track by hand, later | "written" | **permanently dropped** — it will never be re-offered |
| Response lost, write never landed | "written" | **permanently dropped** — worse, it is counted as rescued |

This is the finding I would fix first. It is also the one v1 cannot detect: a write log with no
read-back is a self-report, and the product's entire promise rests on it being a fact.

**Fix — reconcile, and distinguish a claim from a fact.** Add `verified_at`. A row with
`state = 'written'` and `verified_at = null` is a claim; with a timestamp it is a fact. Reconcile by
reading the target playlist's track ids into a membership set:

- on launch if the last reconcile is older than N hours,
- immediately before each writing batch,
- on demand from Settings ("check my playlist").

Then classify: `written` + present → confirmed. `written` + absent → **drift**, and the two causes
must be separated, because they deserve opposite treatment:

- if the write was confirmed earlier and has since disappeared, the **user removed it** → mark
  `removed_by_user`, never re-add silently (that would be a *worse* bug: resurrecting a deletion);
- if it was never verified, the write **probably never landed** → offer to retry.

Two constraints keep this honest. Never reconcile in the seconds after a write — Apple documents a
propagation delay, so an immediate read-back can be stale and would produce a false "drift". And
reconcile is read-only; it may never write.

### R4 — OCR text is allowed to decide things *(duplicates)*

Text is a fine filter and a terrible identity. v1 uses it in two decision points (dedupe, and "have we
seen this"), and the second one is what makes a rejected match come back forever.

**Fix:** OCR text may only *propose*. After a match exists, the ledger records the recording, not the
screenshot. The screenshot is evidence, kept for audit and for re-parsing when the parser improves.

### R5 — One absolute threshold, no margin *(produces wrong songs)*

0.71 against 0.70 is not a decision, it is a coin flip laundered through a float. A single global
threshold also cannot express "the title is right but this is a karaoke cover", which is the dominant
false positive in this domain — not misspellings.

**Fix:** three decision variables instead of one:

```
accept  ⟺  score(top1) ≥ T_hard
        ∧  score(top1) − score(top2) ≥ M          (margin, per field)
        ∧  no disqualifying marker in top1's title/album that is absent from the OCR
           (karaoke, cover, "in the style of", live, 8-bit, remix without "remix" in the OCR)
```

Everything in the band between "certain" and "hopeless" goes to the review screen with the top two
candidates shown side by side. That is a four-second decision for the user and a far better outcome
than either a guess or a drop.

### R6 — "Unresolved" is three different failures wearing one label *(produces wrong drops)*

`no_match` means "the search returned nothing", and that is usually a **recall** failure, not a
catalog fact. The current design reports it as if the song does not exist.

**Fix — an escalation ladder before anything is declared unresolved:**

1. `title + artist`, as parsed.
2. Same, with features/remaster/live suffixes stripped and the artist's primary name only.
3. `title` alone, accepted only if the candidate's artist still scores ≥ 0.8.
4. The artist's own top tracks, if the artist matched but the title did not (catches remixes, edits
   and alternate titles).

Only after all four: `unresolved`, **and show which queries were tried**. That is what makes the
bucket actionable instead of a graveyard, and it is where most of the "dropped" songs actually go.

### R7 — No negative memory *(repeats bad proposals, erodes the review screen)*

The ledger records what the app did, not what the user refused. A wrong match returns on every scan;
a user who discards it gets no relief.

**Fix:** `tombstone(content_key → reason, expires_at)` for `rejected`, `already_owned` and
`wrong_version`, with a 90-day expiry (catalogs change) and a settings screen to review and clear
them. Tombstones are advisory: they suppress the *proposal*, never the record, and a tombstoned song
that reappears with a materially better match (different ISRC) is allowed through once.

### R8 — Serial writes with no in-flight state *(duplicates, and a bad cost curve)*

Serial writes are the right instinct — they make resume trivial — but a 300-item rescue is 300
sequential round trips, and the state between "call sent" and "ledger committed" exists only in
memory. That window is exactly where duplicates are born.

**Fix:** persist the attempt *before* the call. `attempts[]` with a UUID, `in_flight` → `confirmed` /
`failed`. On launch, any `in_flight` attempt is resolved by reconcile: present → confirmed, absent →
retry. With that, concurrency 2–3 is safe, and 300 items is 300 requests but not 300 round-trip
latencies in series. Keep per-provider ordering if it makes reasoning easier; the safety comes from
the persisted attempt, not the serialization.

### R9 — Failures have no types *(wrong drops, and a summary that lies)*

A region-locked track, a removed catalog item and a 503 all become `failed`, and the recap counts
them separately from `written` but not from each other. A permanent failure retried forever burns
quota and never resolves.

**Fix:** `transient` (retry with backoff, up to N), `rate_limited` (wait, do not count an attempt),
`auth_expired` (pause the whole job, prompt reconnect), `unavailable` (permanent; visible as "not
available in your store"), `not_found` (the match was stale; re-match). Only `transient` and
`rate_limited` may be retried automatically.

### R10 — Quota is not idempotent *(charges the user for the app's crashes)*

If a retried write counts twice against 15, a crash costs the user a rescue. The paywall then
punishes exactly the failure the product is built to survive.

**Fix:** decrement on **confirmed** writes only, keyed by attempt id, in the same transaction that
sets `verified_at`. Reconciliation that un-confirms a write refunds it.

---

## 3. Fixes ranked by leverage

| # | Fix | Kills | Effort (core) | When |
|---|---|---|---|---|
| 1 | Reconcile + membership set + `verified_at` (R3) | duplicates after crash/retry; permanent wrong drops | 2–3 d | **before any real write** |
| 2 | Gateway identity: ISRC + aliases, per (provider, playlist) (R1, R2) | most duplicates | 1 d | Stage 0 |
| 3 | Margin + disqualifier vetoes (R5) | wrong songs | 1 d | Stage 0 |
| 4 | Query escalation ladder (R6) | false "unresolved" drops | 1 d | Stage 0 |
| 5 | Durable queue + attempt UUIDs (R8, F3) | crash duplicates; quota double-charge | 2 d | Stage 0 |
| 6 | Tombstones (R7) | repeat bad proposals | 0.5 d | Stage 0 |
| 7 | Typed failures (R9) | silent permanence | 0.5 d | Stage 0 |
| 8 | Recap lists every skip with its reason (R1 rule 2) | the invisible drop | 1 d | Stage 0 |

Items 1–8 are all mock-testable. None of them needs a provider account, which is why Stage 0 can
still be the whole core.

---

## 4. Ledger schema, v2

SQLite (expo-sqlite), WAL, everything in transactions. This replaces §6.1 of the spec.

```sql
-- One row per (recording x provider x playlist). The single source of truth.
create table rescue (
  id              integer primary key,
  content_key     text not null,          -- normalize(artist)||'|'||normalize(title)
  isrc            text,                   -- the only identity that survives a provider change
  artist          text, title text, album text, duration_ms integer,
  first_seen_at   integer not null,
  last_seen_at    integer not null,
  times_seen      integer not null default 1,
  provider        text not null,          -- apple_music | deezer | spotify_manual
  provider_track_id text,
  playlist_ref    text,
  state           text not null,          -- proposed|approved|writing|written|failed|blocked
  verified_at     integer,                -- null = claim, set = fact  (R3)
  attempts        integer not null default 0,
  last_error      text,
  error_kind      text,                   -- transient|rate_limited|auth_expired|unavailable|not_found
  quota_charged   integer not null default 0
);
create unique index rescue_identity
  on rescue (ifnull(isrc, content_key), provider, ifnull(playlist_ref, ''));
create index rescue_seen on rescue (content_key);

-- Extra ways to recognise the same recording: ISRC, provider ids, title variants.
create table rescue_alias (
  rescue_id integer not null references rescue(id),
  kind      text not null,                -- isrc | provider_id | title_variant | ocr_fingerprint
  value     text not null,
  primary key (kind, value)
);

-- Per-asset progress. Survives force-quit; replaces "last scanned timestamp".
create table scan_asset (
  asset_ref    text primary key,
  platform     text not null,
  captured_at  integer,
  fingerprint  text,                      -- hash(normalized text + block layout)
  ocr_text     text,
  scan_id      text,
  processed_at integer
);

-- Negative memory (R7).
create table tombstone (
  content_key text primary key,
  reason      text not null,              -- rejected | already_owned | wrong_version
  created_at  integer not null,
  expires_at  integer not null
);
```

Four rules that matter more than the columns:

1. **Never delete a row.** Every skip stays queryable, so the recap can always explain itself.
2. **`verified_at` is the trust boundary.** Anything that reads `state='written'` must also check it.
3. **Scope is `(provider, playlist)`.** A change to D2 (playlist model) changes rows, not logic.
4. **Ledger write and quota decrement are one transaction.** Anything else will drift under crashes.

---

## 5. Test suite v2 — adversarial, not happy-path

Replaces the twelve checks in the first review. These are the ones that would have caught the design
bugs above, written as fixtures:

1. **Four titles, one song.** `Get Lucky` / `Get Lucky (feat. Pharrell Williams)` / `Get Lucky -
   Remastered` / `daft punk — get lucky (radio edit)` → exactly one write, three visible skips.
2. **Kill between call and commit**, at three different points in the batch → no duplicate, no drop,
   and the recap counts reconcile (`written + skipped + blocked + unresolved = candidates`).
3. **Deleted by hand.** Write a track, remove it in the provider, rescan → detected as drift,
   reported as "you removed this", **not** silently re-added and **not** dropped forever.
4. **Lost response.** Simulate a 204 that never arrives; relaunch → reconcile proves presence →
   confirmed, no second write.
5. **Two candidates within 0.02** → routed to review with both shown; never auto-written.
6. **Karaoke trap.** OCR "Creep" / Radiohead, top result "Creep (Karaoke Version)" → vetoed, next
   candidate considered, not added, not dropped.
7. **Query ladder.** Shapes 1 and 2 return zero, shape 3 returns the real track → resolved, no
   "unresolved".
8. **Genuinely absent** → unresolved after four shapes, with the attempted queries persisted.
9. **Resume.** Interrupt at 150 of 300 → the resumed run issues exactly the missing calls.
10. **Quota.** A crash-retry does not double-charge; a reconciled-away write refunds.
11. **Rejected stays rejected.** Scan, reject a match, rescan → not proposed again until the
    tombstone expires.
12. **First scan on a fresh install with a liber-lib import** → owned tracks default to skip, and the
    number matches the index.

---

## 6. `liber-lib`: what the metadata is actually worth

`liber-lib` collects something no public API will give this app: **the user's own library, spelled
the way they will actually Shazam it, with ISRCs and history.** That is not a feature to bolt on at
the end. In four places it changes the answer rather than decorating it.

### U1 — Closed-vocabulary OCR repair *(the highest-value use)*

Shazam screenshots are clean, high-contrast UI text; the errors that remain are exactly the ones a
lexicon fixes: `l`/`I`, `0`/`O`, dropped diacritics, an artist split across two lines, a title
truncated by the screenshot crop.

Build a small index over the snapshot (`tracks[].title`, `tracks[].artists[]`, album names) and use
it to (a) repair the OCR guess *before* searching, and (b) score provider candidates against a known
correct spelling instead of against OCR noise.

What it buys, mapped to the failures above:

- duplicates collapse, because two noisy variants normalise onto the same library title (R1/R4);
- wrong songs drop, because the tie-break is against a real string rather than a guess (R5);
- "unresolved" drops reduce, because a repaired query succeeds on the first shape (R6).

**The honest limit:** it only helps for artists and tracks the user already has. New discoveries get
nothing. So it must be a **prior, never a filter** — if the OCR text is not in the index, the app
behaves exactly as before. That is also why it cannot be a paywall feature: it degrades gracefully.

### U2 — Pre-write truth *(the only fix for F12 that needs no backend)*

"Already in your library" is a stronger and kinder statement than "already in our ledger", and it is
the one thing that survives a reinstall. The free quota is device-local (F12), and so is the ledger;
an imported snapshot is a durable, user-owned copy of what they had. Concretely: import → index → tag
every candidate `owned | not owned` at review time → default the owned ones to skip, visibly and
undoably.

This is not cosmetic. It means a user who reinstalls does not get 200 duplicate adds on the first
rescan, which is the single most likely way this app loses a paying customer.

### U3 — Tie-breaking with provenance *(catalogue quality, not taste)*

When two candidates are inside the margin, prefer: the artist already in the library → the album
already in the library → an artist with many library tracks over one with none. This is not a
recommender. It is a ten-year-old vote about what this user means when they Shazam, and it is the
cheapest precision win available. It also lets the review queue be **ordered** by confidence, so the
user's attention goes to the genuinely ambiguous tail instead of the obvious matches.

### U4 — "You found this in 2019 and never saved it" *(retention, and the honest v1.1 discovery mode)*

`liber-lib` keeps `added_at` on likes and playlist items. Cross-referencing a rescued song against it
answers a question no other app can: *you Shazamed this three years ago and never did anything about
it.* One line on the recap screen. That is the emotional reason to scan again, and it gives a real
metric — rescue → save conversion — that §12 currently lacks.

Do not turn this into a stats dashboard in v1. One line.

### U5 — Owned-elsewhere awareness *(a cheap seed for v2, build nothing)*

An imported track with an ISRC tells you the recording exists somewhere in the user's world. Pair it
with a provider mapping later and it becomes "you already own this on Apple Music" — exactly the
precondition §8.3's local-ownership feature needs, with none of §8.3 built.

### What to refuse

Popularity or "discovery" ranking (the field is gone from the API, §2 of the liber-lib spec),
recommendations (different product, needs a model and data this app does not have), social features
(no accounts, by design), and "auto-build a playlist from my listening history" (that is a different
app and it breaks the rescue premise).

### The contract, concretely

Keep the projects separate. The link is a **file, one direction, read-only, optional at runtime**:

- **Producer contract:** `library.json` with `schemaVersion` and, per track: `id`, `isrc`, `title`,
  `artists[]`, `album.name`, `durationMs`; `likes[]` with `addedAt`; `playlists[]` with ordered
  `items[]`. `liber-lib` already emits every one of these under `schemaVersion: 1` — so **U1–U3 need
  no change to `liber-lib` at all**. The two additions worth requesting later are a `providerIds`
  map (for U5) and an `artists[].genres` list (it currently only exists on `following[]`).
- **Consumer behaviour:** Settings → "Add my library index" → file picker → copy into the app
  sandbox → build index → "indexed 4,182 tracks, snapshot of 1 Dec 2026". Re-import when the user
  pulls again. No login, no API, no server, no shared code.
- **Hard rules:** never required for the pipeline; never read from a shared/ambient location (Android
  sandboxing makes that impossible anyway, and auto-reading a file would be a privacy surprise);
  never write back to the snapshot; reject a `schemaVersion` the app does not know, with a readable
  message rather than a crash.

If the user never imports anything, the app works exactly as v1 specifies. That property is what
keeps this a shared *format* rather than a merged product.

---

## 7. Stack: the verdict

**Expo (dev builds, not Expo Go) + TypeScript + a pure-TS core package + expo-sqlite + one OCR module
over Apple Vision / ML Kit + Apple Music first + Spotify manual + no Deezer in v1.**

| Layer | Choice | Why | Risk to watch |
|---|---|---|---|
| Shell | Expo + `expo-dev-client` + EAS Build | one codebase, config plugins, managed signing; the only sane way to carry three native deps | native module churn across SDK upgrades |
| Language | TypeScript, strict | a six-state machine with money attached is the one place types earn their keep; there is an unavoidable build chain here, unlike `liber-lib` | — |
| **Core** | `packages/core`, pure TS, **zero RN imports** | ledger, identity, matching, reconcile, quota are testable with `node --test` in milliseconds on a laptop. This is the same move that made `liber-lib` verifiable offline, and it is the single biggest schedule lever | discipline: no `react-native` import leaks in |
| Storage | `expo-sqlite` (WAL, transactions) | reconcile and dedupe are joins; MMKV is a KV store and would force you to reimplement indexing | migrations from the first commit |
| Tokens | `expo-secure-store` | Keychain / Keystore | — |
| OCR | **One module, two engines:** Apple Vision on iOS, ML Kit on Android | avoids shipping ML Kit pods on iOS (AAR/pod size, and the iOS deployment-target bump ML Kit forces); both are on-device, free, and excellent on clean UI text | one native module instead of two dependencies |
| Photos | iOS: `expo-media-library` (full library) · Android: `expo-image-picker` (system picker) | matches the spec's deliberate platform split | picker cannot preselect an album (F9) |
| Apple Music | `@wwdrew/expo-apple-music` (iOS/Android/Web, Expo SDK 56, config plugin) **if the spike passes** | a maintained Expo module already solves the bridge problem | Android needs Apple's proprietary `.aar`s, downloaded by you; see below |
| Billing | RevenueCat | still the right call for three SKUs across both stores | — |
| Backend | Cloudflare Worker, 1–2 stateless endpoints, cached developer token | unchanged from §9 of the spec | keep it out of the iOS path |
| UI | Expo Router + Zustand | no Redux, no design system | — |
| Tests | `node --test` for core; Maestro for three flows (onboarding, review→write, kill/resume) | the core is where the bugs are | do not chase coverage |
| Analytics | Sentry + RevenueCat only | D6 unchanged | — |

**On OCR, concretely.** Two maintained-looking options exist right now: `expo-ocr-kit` (Expo Modules
API, ML Kit on Android, Vision on iOS, blocks + bounding boxes — the shape this app needs) and
`expo-text-extractor` (same split, older, widely used). Either is a reasonable starting point; check
commit activity on the day you install. If both stall, a ~150-line Expo module around
`VNRecognizeTextRequest` and ML Kit's `TextRecognition.getClient()` is a day of work, and it is a
better long-term dependency than a wrapper you do not control. **Do not** reach for the
VisionCamera-based OCR plugins: this app reads the photo library, not a camera, and they drag in
Nitro plus a camera dependency you will never use.

**On Apple Music on Android — the new risk, and it changes the order of work.** Apple's own docs are
clear that automatic Music User Token management does not exist on Android: the app must obtain the
token itself and send it as `Music-User-Token`. That is survivable. What is not yet settled is
whether Apple's Android SDK still works: an actively maintained third-party port says the native
Android MusicKit has not been updated since December 2021 and is broken on current Android versions,
and builds its own MusicKit JS-in-a-WebView bridge instead. Meanwhile `@wwdrew/expo-apple-music`
claims Android support with Apple's authentication AAR. **Both can be true for different call
paths.** Do not plan around either: run the spike in week one, on a real device with an active
subscription.

If Android Apple Music turns out to be a multi-week bridge, the fallback is MusicKit JS in a hidden
WebView — the same API surface, no DRM playback needed, since this app only creates playlists and
searches the catalog. And the fallback of the fallback is honest: **ship iOS-first for Apple Music**,
give Android the Spotify-manual path plus "export to an Apple Music list", and let the ledger not
care. Nothing in the core depends on which provider is live first.

**What I would not use:** Expo Go (cannot load the native modules), bare React Native CLI (buys
nothing over prebuild), Supabase/Firebase (no accounts, no server state — the ledger is the product),
MMKV (wrong shape for joins), Redux (overkill), plain JS (the state machine is exactly where types
pay).

**One stack decision that is really a product decision.** With Deezer gated (F1), Apple Music is the
only auto-add target — and it requires the user to hold an Apple Music subscription. That leaves a
Spotify-only user with no auto-add path at all. The recommendation is not to chase a provider but to
make the free path excellent: **Apple Music auto-add where it exists, and a universal, well-made
copy-out (text / CSV / deep links) everywhere else, with the ledger tracking both honestly.** The
"surfaced, not confirmed" state already exists in the spec; using it as a first-class outcome rather
than a consolation prize is what keeps the app useful to everyone who is not an Apple subscriber.

---

## 8. Changes to fold into the spec

| Spec section | Change |
|---|---|
| §1.1 | Development Mode is **5** users, Premium-owner only (not 25). Correct the number; the conclusion is unchanged. |
| §1.2, §5.2 | Deezer is **not** open and self-serve. New app registration is closed and access is selective. Move it out of v1 auto-add. |
| §5 | Add `syncPlaylistMembership`, `disconnect()`, an error taxonomy, and make `alreadyPresent` an adapter-owned claim from a membership set (F5). |
| §6.1 | Replace `LedgerEntry` with the §4 schema: aliases, per-(provider, playlist) rows, `verified_at`, attempts, error kinds. |
| §6.2 | Dedupe happens **post-match**; pre-match filtering is an optimisation. No stage may drop a candidate without a visible, reasoned record. Add `reconcile` to the state machine. |
| §6.3 | Margin + disqualifier vetoes instead of one threshold; add the four-shape query ladder; define `ocrConfidence` as a parser heuristic (ML Kit does not return one). |
| §7.1–7.2 | Quota decrements on confirmed writes only; per rescued track (D3); one accumulating playlist per provider (D2). |
| §9 | Backend is Android-only for Apple tokens; add per-install rate limiting to both endpoints. |
| §11 | Stage 0 = core + adversarial suite against mocks. Add a **week-one native spike** before any UI. |
| §13 | New risk: single auto-add provider, gated behind an Apple Music subscription. |
| §14 | New entities: `ProviderConnection`, `QuotaUsage`, `ScanAsset`, `PendingWrite`, `Tombstone`. |

---

## 9. Decisions still open

| # | Decision | Recommendation |
|---|---|---|
| **D9** | Does the `liber-lib` import ship in v1? | **Yes, behind Settings.** U2 is the anti-duplicate story and it needs no backend, no new dependency and no `liber-lib` change. |
| **D10** | If the Android Apple Music spike fails, is iOS-first acceptable? | **Yes.** Ship iOS Apple Music, Android manual export, and revisit when the bridge is proven. A blocked bridge must not block the ledger. |
| **D11** | Karaoke/cover vetoes: always on, or a setting? | **Always on**, with a "show anyway" affordance on the review screen. Silent auto-add of a cover is the most damaging single mistake the app can make. |

---

_Sources for the new external claims: Apple, "User Authentication for MusicKit" (automatic token
management unavailable on Android) <https://developer.apple.com/documentation/applemusicapi/user-authentication-for-musickit>;
`@wwdrew/expo-apple-music` (Expo SDK 56, Android requires Apple's `.aar`s)
<https://github.com/wwdrew/expo-apple-music>; Druware `MusicKit.android` (Apple's native Android SDK
unmaintained since Dec 2021; WebView fallback) <https://github.com/Druware/MusicKit.android>;
`expo-ocr-kit` <https://github.com/ManojKanth/expo-ocr-kit> and `expo-text-extractor`
<https://github.com/pchalupa/expo-text-extractor> (Vision on iOS, ML Kit on Android); ML Kit's iOS
deployment-target requirement as documented by `expo-mlkit-ocr`
<https://github.com/rbayuokt/expo-mlkit-ocr>. Deezer and Spotify facts are unchanged from the v1
review's §15._
