# LiberAudio — Project Spec v1
_Prepared: July 5, 2026. Author: David Palacios (product owner) + Claude (research/spec). This document is self-contained: an implementing agent (Claude Code, Fable 5, or a human dev) should be able to start building from this file alone, without needing prior chat context._

> **Status — reviewed 1 December 2026.** `DESIGN_REVIEW_v2.md` (same folder) contains the failure-mode
> review and the stack decision, and supersedes §5–§7 here. Three facts below are out of date: §1.1
> says Spotify Development Mode allows 25 users (it is **5**, and the owner must hold Premium);
> §1.2/§5.2 call Deezer open and self-serve (**new app registration is closed; access is selective**),
> so Deezer is not a v1 auto-add provider; and §11 scopes Stage 0 around an accelerated-build window
> that closed in July 2026. Read the review before implementing the ledger, matcher or providers.

**One-line pitch:** LiberAudio scans the song-ID screenshots piling up in your camera roll (Shazam and similar), matches them against real music catalogs, and turns your screenshot backlog into playlists — without ever adding the same song twice.

**Tagline (working):** *"Free the songs you already found."*

---

## 0. Quick orientation for the implementing agent

- This is a **React Native (Expo), cross-platform (iOS + Android) mobile app.**
- The hard part is not the UI — it's the **ledger/state machine** (§6) that guarantees no duplicate adds and no silent drops. Build and test that against mocked providers *before* touching real OAuth. This was true in the original concept and remains the single most important engineering constraint in this spec.
- **Three provider adapters ship in v1:** Apple Music (auto-add), Deezer (auto-add), Spotify (manual export only — no API integration). See §5.
- **One feature is explicitly cut from v1** and documented only as a v2 placeholder: the local-ownership/affiliate-purchase feature (§8.3). Do not build it in v1. Do not stub UI for it in v1 beyond a disabled "coming soon" row, if that.
- **Pay-per-song retail is permanently discarded** — not deferred, not a v2 item. Do not design around it. See §1.3 for why.
- Read §1 (decision log) before writing any code — it explains *why* the architecture looks the way it does, which will save you from re-litigating settled questions.

---

## 1. Decision log

This project went through two rounds of research before this spec was written (competitive/technical validation, then a platform-and-monetization deep dive). The findings below are locked decisions, not open questions.

### 1.1 Platform — cross-platform confirmed, with one deliberate asymmetry

| Layer | Decision | Why |
|---|---|---|
| Framework | React Native (Expo) | Single codebase, both platforms |
| OCR | Google ML Kit Text Recognition (on-device) | Genuinely cross-platform, equivalent accuracy on iOS and Android, no cloud cost, several maintained RN wrappers exist |
| iOS photo access | Full photo library permission, scan runs opportunistically (foreground + best-effort background refresh) | iOS has real precedent for screenshot-organizer apps requesting full library access for a narrow, declared purpose |
| Android photo access | **Photo Picker, batch/session-based — not continuous background scanning** | Google Play policy (tightened 2023–2025) restricts broad `READ_MEDIA_IMAGES` access to apps whose *core function* is gallery management; a picker-based flow is the compliant, zero-review-risk path. This is a genuine platform divergence, not a shortcut — see §4. |
| Primary export targets | **Apple Music + Deezer** (auto-add via official SDKs/API) | Both offer real programmatic playlist writes with no user-count gate. See 1.2. |
| Spotify | **Manual export only in v1** (copyable list / deep links) — no live API integration | Spotify's Web API access model changed materially in the last year: Development Mode is capped at 25 allow-listed users and (as of a Feb 2026 policy update) requires the app owner to hold an active Premium subscription or the app stops functioning; Extended Quota Mode (the only path past 25 users) now requires a registered business and, per developer community reports on the new criteria, a minimum of 250,000 monthly active users — a threshold a new app cannot reach without the access it's gated behind. This is a closed door right now, not a delay. Do not build a live Spotify adapter for v1. |

### 1.2 Why Apple Music works for both platforms

Apple ships an official **Apple Music Android MusicKit SDK** alongside the native iOS MusicKit framework and MusicKit JS for web — this is genuinely first-party, cross-platform tooling, not a workaround. No minimum-user threshold, no business registration requirement. The only real user-facing requirement is that the person has (or starts) an Apple Music subscription. Deezer's API is fully open, self-serve, standard OAuth, no MAU gate — smaller catalog reach than Spotify but zero approval friction, which makes it an excellent secondary target and a good demo/testing surface with no waiting period.

### 1.3 Why pay-per-song retail is discarded, permanently

David raised converting rescued songs into owned local files via a pay-per-song purchase flow. Researched and ruled out:

- The one real B2B catalog-with-purchasing API (7digital, now part of Songtradr) is enterprise-oriented (clients like Triller, Samsung) with no visible self-serve signup or published pricing for an indie developer — this reads as a sales-and-contract relationship, not a $0-capital integration.
- More fundamentally: reselling individual commercial tracks means becoming a **licensed digital music retailer** — direct mechanical/master licensing deals with major labels, typically with minimum guarantees. This is a different, heavily regulated business, not a feature.
- **This is a closed door, not a "later."** Do not revisit unless the entire business model changes (e.g., David decides to raise capital and pursue music licensing as a real business, which is out of scope for this project).

What *is* legitimate and cheap to build later (v2, not v1): purchased digital downloads (iTunes Store since 2009, Amazon MP3 store) are DRM-free and legally playable by any third-party app once a user owns them. That supports an **affiliate-link-to-purchase + local player for files the user already owns** feature — see §8.3. This is a feature bolt-on, not a business model, and it is explicitly deferred out of v1.

### 1.4 What's green, red, and deferred — at a glance

| | Status |
|---|---|
| Apple Music export (auto-add) | 🟢 v1 |
| Deezer export (auto-add) | 🟢 v1 |
| Spotify export (manual list/deep-links, no API) | 🟢 v1 |
| Cross-platform (iOS + Android) | 🟢 v1 |
| Ledger/dedupe/idempotent state machine | 🟢 v1 — this is the core |
| Freemium gate + lifetime unlock | 🟢 v1 |
| Live Spotify API integration | 🟡 deferred indefinitely — revisit only if Spotify's access policy changes |
| Local ownership feature (affiliate buy-link + local player) | 🟡 v2 — not in initial release, spec'd in §8.3 for later |
| Multi-source screenshot recognition (SoundHound, IG/TikTok captions) | 🟡 v1.1 |
| Pay-per-song retail / becoming a licensed music reseller | 🔴 permanently discarded |

---

## 2. Problem & vision

People Shazam songs constantly and the results pile up as unused screenshots — a "digital drawer" of music they meant to listen to and never did. Existing tools (TuneMyMusic, Soundiiz, SongShift, FreeYourMusic) transfer playlists *between* streaming services; none of them solve *this* specific problem — turning a photo-library backlog of song-ID screenshots into a real playlist, safely, without duplicating songs across repeated scans.

LiberAudio's differentiator is not the OCR or the matching — it's the **guarantee**: nothing gets silently dropped (unmatched tracks go to an actionable bucket, not the void), and nothing gets silently duplicated (a persistent ledger makes every scan idempotent, so re-scanning the same photo library is always safe).

---

## 3. Scope — what "v1" actually means

### In scope for v1
- iOS + Android apps (React Native/Expo), single codebase
- Screenshot OCR + song/artist extraction (Shazam-format screenshots as the primary target; format is extensible)
- Matching against Apple Music and Deezer catalogs
- Auto-add to Apple Music and/or Deezer playlists, idempotent, resumable
- Spotify as a **manual export path** (see §5.3)
- Persistent ledger preventing duplicate adds across sessions, app restarts, and repeated scans
- "Unresolved" bucket with retry / manual search / discard actions
- Freemium gate: free discovery, capped adds, paid tiers unlock volume (§7)
- Basic onboarding, permissions flow (platform-differentiated per §4), settings, account/subscription management

### Explicitly out of scope for v1 (see §1.4 for status of each)
- Live Spotify API integration
- The local-ownership / affiliate-purchase / built-in player feature
- Pay-per-song retail of any kind
- Multi-source screenshot recognition beyond Shazam-format (SoundHound, social media captions) — v1.1
- Social sharing of rescued playlists — v1.1
- Family/multi-account support
- Desktop app (mobile-first per original brief; desktop not requested for this pivot)

---

## 4. Platform divergence: iOS vs. Android photo access

This is a deliberate design difference, not a bug to reconcile later.

**iOS:**
- Request full Photo Library access (`PHPhotoLibrary`), with a clear, specific permission-prompt string (e.g., "LiberAudio scans your photos for song-ID screenshots like Shazam results — nothing else is read or uploaded").
- Scan runs when the app is foregrounded, plus a best-effort `BGAppRefreshTask`/`BGProcessingTask` for periodic background checks. **Do not promise or design around guaranteed continuous background scanning** — iOS background execution is opportunistic and rate-limited by the OS; treat background scans as a bonus, not a reliability guarantee. The foreground scan-on-open is the reliable path and should be the one the UX is built around.
- Store a checkpoint (last-scanned asset timestamp/identifier) so each scan only processes new screenshots since last run.

**Android:**
- Use the **system Photo Picker**, not a broad `READ_MEDIA_IMAGES` permission request. Default the picker to the device's "Screenshots" album if the OS exposes it, to minimize friction.
- Each scan session is a discrete user action: "Check for new screenshots" opens the picker, user selects (or the picker pre-filters to) recent screenshots, app processes the batch.
- This is less automatic than iOS by design. Do not attempt to work around it with `READ_MEDIA_IMAGES` broad access — Google Play's Photo and Video Permissions policy restricts that permission to apps whose *core function* is gallery management, and enforcement has been active since 2025. A rejected submission costs more time than the UX compromise does.
- If Play policy or the Photo Picker's capabilities change materially, revisit — but design for the current, documented restriction.

Both platforms feed the same OCR pipeline and the same ledger/state machine (§6) — only the *acquisition* step differs.

---

## 5. Provider adapters

All providers implement a common interface so the ledger/state machine never needs to know which service it's talking to.

```typescript
interface MusicProviderAdapter {
  id: 'apple_music' | 'deezer' | 'spotify_manual';
  capabilities: {
    canAutoAdd: boolean;          // false for spotify_manual
    requiresSubscription: boolean; // true for apple_music
  };

  authenticate(): Promise<AuthResult>;
  isAuthenticated(): boolean;

  searchTrack(query: {
    rawText: string;
    artistGuess?: string;
    titleGuess?: string;
  }): Promise<TrackCandidate[]>;

  // Idempotent: finds existing playlist by name or creates it. Never creates duplicates.
  ensurePlaylist(name: string): Promise<PlaylistRef>;

  // Idempotent: if track already in playlist, returns alreadyPresent: true instead of erroring or duplicating.
  addTrackToPlaylist(
    playlist: PlaylistRef,
    track: TrackCandidate
  ): Promise<{ success: boolean; alreadyPresent: boolean }>;
}
```

### 5.1 Apple Music adapter
- iOS: native `MusicKit` framework.
- Android: official **Apple Music Android MusicKit SDK**.
- Auth: `MusicKit` Music User Token flow (deep-links to the Apple Music app or prompts subscription upsell if not installed/subscribed).
- **Developer Token requirement:** Apple's server-to-server developer token must be signed with your private key (ES256 JWT, Team ID + Key ID). This **cannot be safely generated on-device** — build a tiny stateless endpoint (see §9) that mints and returns short-lived developer tokens to the app. Do not embed the private key in the client.
- `ensurePlaylist` / `addTrackToPlaylist`: use the Apple Music API's library playlist endpoints (`/me/library/playlists`), authenticated with both the Developer Token and the Music User Token.

### 5.2 Deezer adapter
- REST API (`api.deezer.com`), OAuth 2.0 for user-level actions (creating/modifying playlists).
- No MAU gate, no extended-access approval process — usable immediately after registering an app with Deezer.
- Client secret exchange should happen server-side (same lightweight backend as §9), not embedded in the client binary.
- Rate limits exist (429 responses) — implement standard backoff; batch requests where Deezer's API supports it.

### 5.3 Spotify — manual export adapter
- `capabilities.canAutoAdd = false`.
- No OAuth, no API calls to Spotify at all in v1 — this avoids the Development Mode 25-user ceiling entirely, since the app never authenticates against Spotify's API.
- Instead, `addTrackToPlaylist` (or an equivalently-named manual-export method) produces a **shareable, ledger-tracked list**: for each resolved track, generate a Spotify search deep link (`spotify:search:<artist>%20<title>` / `https://open.spotify.com/search/...`) or a plain "Artist – Title" line. Present as a copyable list or a simple share-sheet export (text or `.txt`/`.csv`).
- The ledger still marks these tracks as `surfaced_manual` (distinct from `written`) — this prevents the same track from being re-surfaced on every scan, while being honest that LiberAudio can't confirm the user actually added it to Spotify.
- UI framing: "Spotify auto-add isn't available yet — here's your list, ready to paste in." Not an apology, just a clear feature boundary.
- If Spotify's API policy changes in the future, this adapter can be swapped for a real one without touching the ledger/state machine.

---

## 6. Ledger & state machine — the core of the product

### 6.1 Data model

```typescript
type ScanJobState =
  | 'collecting'   // gathering screenshot assets for this batch
  | 'resolving'    // OCR + text parsing
  | 'deduping'     // check against ledger + within-batch duplicates
  | 'matching'     // provider catalog search
  | 'review'       // user confirms/edits before writing
  | 'writing'      // per-track, idempotent writes to provider(s)
  | 'complete';

interface ScanJob {
  id: string;
  platform: 'ios' | 'android';
  state: ScanJobState;
  createdAt: number;
  updatedAt: number;
  assetRefs: string[];              // photo library asset identifiers in this batch
  candidates: ExtractedCandidate[];
  resolvedTracks: ResolvedTrack[];
  unresolvedItems: UnresolvedItem[];
}

interface ExtractedCandidate {
  id: string;
  assetRef: string;
  rawOcrText: string;
  parsedArtist?: string;
  parsedTitle?: string;
  ocrConfidence: number;            // 0-1
  screenshotSource: 'shazam' | 'unknown'; // extensible in v1.1
}

// Permanent, cross-job record. This is the single source of truth for "have we handled this before."
interface LedgerEntry {
  key: string;                      // hash of (providerId + providerTrackId) OR normalized (artist+title) fallback
  providerId: 'apple_music' | 'deezer' | 'spotify_manual';
  providerTrackId?: string;
  normalizedArtist: string;
  normalizedTitle: string;
  state: 'written' | 'surfaced_manual' | 'failed' | 'skipped_quota' | 'skipped_user';
  playlistRef?: string;
  firstSeenJobId: string;
  writtenAt?: number;
  attempts: number;
}

interface ResolvedTrack {
  candidateId: string;
  providerId: string;
  providerTrackId: string;
  matchConfidence: number;
  ledgerKey: string;                // links to LedgerEntry
}

interface UnresolvedItem {
  candidateId: string;
  reason: 'no_match' | 'low_confidence' | 'ocr_failed';
  userAction?: 'retry' | 'manual_search' | 'discarded';
}
```

### 6.2 State machine flow

```
collecting → resolving → deduping → matching → review → writing → complete
```

- **collecting:** iOS pulls new assets since last checkpoint; Android receives the Photo Picker selection for this session.
- **resolving:** run ML Kit OCR on each asset → `ExtractedCandidate`. Parse Shazam-format layout (see §6.3) into artist/title guesses with a confidence score.
- **deduping:** for each candidate, compute a normalized key (lowercased, punctuation-stripped artist+title) and check (a) the permanent `LedgerEntry` table for a prior match, and (b) other candidates in the *same* batch (duplicate screenshots of the same song). Anything already `written` or `surfaced_manual` is dropped from further processing here — this is what makes re-scanning safe.
- **matching:** for surviving candidates, call `searchTrack` on each connected provider adapter. Rank results by string-similarity (see §6.3) against the OCR guess. Below a confidence threshold → `UnresolvedItem` instead of a silent drop.
- **review:** present resolved tracks (pre-selected for auto-add) and unresolved items (retry / manual search / discard) to the user before anything is written. High-confidence matches can be pre-approved for one-tap "add all."
- **writing:** **the critical idempotency step.** Process one track at a time. For each: check freemium quota (§7) → call `addTrackToPlaylist` → **on success, immediately persist the `LedgerEntry` update to local storage before moving to the next track.** A crash, force-quit, or dropped network connection mid-export means the *next* app launch resumes writing from the first not-yet-`written` track — never re-attempts an already-confirmed write, never skips one that wasn't confirmed.
- **complete:** summary screen — "N added, M already had these, P ready but need Pro, Q unresolved."

### 6.3 OCR parsing & matching notes (Shazam-format v1)

- Shazam screenshots typically present the track title and artist name as the two largest text elements, often with a timestamp and Shazam branding elsewhere on the screen. Build a heuristic parser: take the largest/most prominent text blocks from ML Kit's structural output (it returns blocks/lines, not just flat text), treat the top two as title/artist candidates, and discard boilerplate text via a small denylist (e.g., "Shazam", "Tap to open", timestamps).
- Matching against provider search results: use a fuzzy string-similarity function (e.g., Levenshtein-based ratio, or a token-sort ratio to handle word-order differences) comparing the OCR guess against each candidate's returned artist+title. Normalize both sides: lowercase, strip punctuation, strip common suffixes like "(feat. X)", "- Remastered", "(Live)" before the primary comparison, but keep the original for tie-breaking if multiple close matches exist.
- Confidence thresholds (tune empirically, start conservative): below ~0.6 similarity → unresolved rather than a guessed add. This is a "nothing silently dropped" product promise — err toward asking the user rather than guessing wrong.
- Architecture should make the parser/matcher swappable per `screenshotSource`, since v1.1 adds other formats.

---

## 7. Monetization

### 7.1 Freemium gate mechanic

- **Always free, no gate:** scanning, discovery, seeing what would be added, the entire "review" screen, the unresolved bucket and its retry/manual-search tools. The "aha moment" — seeing your lost songs surface — is never paywalled.
- **Metered:** track-adds. Free tier: **15 track-adds per month, combined across all connected providers**, plus **1 active playlist per connected provider** (i.e., 1 Apple Music playlist + 1 Deezer playlist, not 1 total).
- **Paywall moment:** when a scan resolves more tracks than the remaining free quota allows, those tracks land in a visible "ready but paywalled" state — distinct from "unresolved" — with copy like *"12 more ready to rescue — go unlimited."* This is a upgrade prompt at the point of maximum motivation, not an upfront block.
- Quota resets monthly for free-tier users; paid tiers remove the quota entirely (unlimited adds, unlimited playlists).

### 7.2 Pricing ladder (recommended)

| Tier | Price | What it unlocks |
|---|---|---|
| Free | $0 | Unlimited scanning/discovery, 15 adds/month, 1 playlist per provider |
| Monthly | $3.99/mo | Unlimited adds, unlimited playlists, both providers |
| Annual | $24.99/yr (~$2.08/mo, ~48% off monthly) | Same as monthly, better per-month value — standard subscription-app anchor pattern |
| **Lifetime** | **Launch price $39.99** (first 500 users or first 60 days, whichever comes first) → **$59.99 standard** thereafter | Unlimited everything, forever, including v1.1 features when they ship |

**Reasoning for the lifetime price point (requested range was $25–250):** Priced at roughly 1.6–2.4x the annual price, which is the typical multiple for indie utility apps offering a genuine one-time-purchase option — enough to protect subscription revenue from being obviously worse value, low enough to convert impulsively for a narrow, "set it up once" utility like this one. 2026 industry benchmarking on freemium mobile monetization shows meaningfully higher conversion rates for harder, clearer paywalls versus soft/ambiguous freemium gates — this app's user base (people who care enough about music to Shazam constantly) skews toward exactly the kind of engaged, subscription-fatigued user who over-indexes on lifetime options when offered one clearly. Avoid pricing it near the top of the requested range ($150–250): this is a narrow single-feature utility, not a platform, and an inflated lifetime price would suppress the impulse-purchase behavior that makes lifetime tiers valuable in this category. A founding-user discount (launch $39.99 → standard $59.99) also creates urgency and rewards early adopters without needing time-limited coupon gymnastics.

### 7.3 Billing implementation

- Use **RevenueCat** (or native StoreKit 2 / Google Play Billing directly if avoiding a third-party SDK is preferred) to manage the three SKUs (monthly, annual, lifetime/non-consumable) across both stores from one integration point.
- Paywall triggers: (a) the "ready but paywalled" moment in the review/writing flow, (b) an optional settings-screen entry point, (c) an optional soft prompt after the first successful free-tier scan showing the format ("you have X songs waiting").

---

## 8. Feature set

### 8.1 v1 (core, described above in §3/§5/§6/§7)

### 8.2 v1.1 (near-term, after v1 ships and stabilizes)
- Additional screenshot source recognition: SoundHound, Instagram/TikTok/Reels caption-style screenshots, generic "artist – title" text screenshots.
- "Discovery mode": periodically resurface old `UnresolvedItem`s in case catalog availability has changed.
- Cross-playlist duplicate detection (if a track already exists in *any* of the user's playlists on a provider, not just the LiberAudio-managed one).
- Social share of a "rescued" playlist (image card: "I just rescued 23 songs from my camera roll").

### 8.3 v2 — Local ownership feature (deferred, NOT in initial release)

Documented here so a future agent can pick this up directly without re-researching it, but **do not build any part of this in v1**, including UI placeholders beyond perhaps a disabled/greyed row.

- **What it is:** for any rescued track, alongside "add to Apple Music/Deezer playlist," show a **"buy to own"** affiliate link (Amazon Associates as the first affiliate program — broader acceptance for new affiliates; Apple's Performance Partners program as a second option if/when accepted, since it currently limits new partner acceptance to those who can demonstrate volume/quality, which a pre-launch app can't yet show).
- Alongside the affiliate link, a **minimal built-in local player** — a thin native wrapper (`AVAudioPlayer` on iOS, `ExoPlayer` on Android) that plays whatever locally-downloaded files match tracks in the user's rescue list, if the user has legally purchased and downloaded them (e.g., from the iTunes Store or Amazon MP3 store, both of which sell DRM-free files).
- **Explicitly not:** LiberAudio never sells, hosts, streams, or distributes copyrighted audio itself. It only (a) links out to legitimate purchase points and (b) plays files the user already owns and has stored locally. This keeps the feature legally trivial — no licensing relationship needed with any label or distributor.
- **Why it's deferred, not cut:** unlike pay-per-song retail (§1.3), this is technically cheap and legally clean — it's deferred purely to keep v1 scope tight, not because it's infeasible.

---

## 9. Backend / infrastructure

LiberAudio is **local-first** — the ledger, state machine, and OCR all run on-device. The only backend need is a small, stateless service for two things that cannot safely live in the client binary:

1. **Apple Music Developer Token minting** — signs a short-lived JWT with the MusicKit private key (Team ID + Key ID). Must run server-side; the private key must never ship in the app.
2. **Deezer OAuth client-secret exchange** — completes the OAuth code exchange server-side so the app secret isn't embedded in the client.

Recommended: a **Cloudflare Worker** (consistent with the $0-cost, low-maintenance infra pattern already used elsewhere in David's projects) exposing two endpoints (`/apple/token`, `/deezer/exchange`), both stateless, both cheap enough to run indefinitely on Cloudflare's free tier at this scale. No database needed at this layer — the ledger lives entirely on-device (e.g., via `expo-sqlite` or `MMKV`), since there's no cross-device sync requirement in v1.

---

## 10. Non-functional requirements

- **Privacy copy:** be explicit and narrow in permission prompts — "LiberAudio scans your photos for song-ID screenshots (like Shazam results). It doesn't read, store, or upload any other photos." This framing also helps at App Store/Play Store review time.
- **Secrets:** OAuth tokens and Music User Tokens stored in platform secure storage (iOS Keychain, Android Keystore), never in plain AsyncStorage.
- **App Store review risk:** flag the full-photo-library permission request clearly in App Review notes with a short demo video/description of the narrow use case — this is an approvable pattern (screenshot-organizer apps exist and are approved) but reviewers need the context spelled out.
- **Play Store review risk:** do not request `READ_MEDIA_IMAGES` broad access; ship Photo-Picker-only on Android to avoid the policy conflict described in §4 entirely. This is a submission-blocking risk if ignored.
- **Offline resilience:** the ledger/state machine must be safe to interrupt at any point (app kill, lost connectivity, OS backgrounding) and resume exactly where it left off — this is the product's core promise, not a nice-to-have.

---

## 11. Development stages

**Note on timing:** this spec is being written July 5, 2026. Claude Fable 5's plan-included discount window closes July 7, 2026 — realistically only a day or two of accelerated agentic build time remain by the time work starts. Scope Stage 0 to the highest-leverage foundation work only; expect Stages 1 onward to proceed on standard models (Sonnet/Opus) at normal build speed. Do not plan around finishing the full app inside the Fable window.

| Stage | Goal | Key deliverables |
|---|---|---|
| **0 — Foundation** (Fable-5-accelerated, remaining window only) | Prove the hard part first | Expo project scaffolded; data models + ledger persistence (§6.1) implemented; full state machine (§6.2) working end-to-end against **mocked** provider adapters (mock Apple Music, mock Deezer, mock Spotify-manual); ML Kit OCR pipeline wired and parsing real Shazam screenshots into candidates; full review/writing UI flow demoable against mocks, including the "ready but paywalled" moment |
| **1 — Real provider integration** | Replace mocks with live services | Apple MusicKit real auth + playlist writes (iOS native + Android SDK); Deezer real OAuth + playlist writes; Spotify manual-export flow (deep links/copy list) implemented and ledger-tracked; Cloudflare Worker backend (§9) live |
| **2 — Platform-specific polish** | Make the iOS/Android divergence (§4) real, not theoretical | iOS full-library scan + best-effort background refresh; Android Photo Picker batch flow tuned to default to Screenshots album; permission copy finalized per platform; App Store / Play Store listings, privacy policy, review notes drafted |
| **3 — Monetization wiring** | Turn on the business model | RevenueCat (or native billing) integration for the three SKUs (§7.2); paywall UI at all trigger points (§7.3); receipt validation; founding-price lifetime logic (first 500 users / 60 days) |
| **4 — Beta + submission** | Get real users, safely | TestFlight + Play internal testing track; fix issues surfaced by real screenshot variety (lighting, cropped screenshots, non-Shazam formats accidentally included); submit to both stores with review notes addressing §10's flagged risks |
| **5 — v1.1** (post-launch) | Expand recognition, not scope | Multi-source screenshot recognition; discovery/resurfacing mode; cross-playlist dedupe; social share card |
| **v2** (deferred, separate future effort) | Local ownership feature | Full build per §8.3 — affiliate links + local player — only after v1 has real usage data justifying the investment |

---

## 12. Success metrics to track from day one

- Scan → resolved-track conversion rate (how many OCR candidates become confident matches)
- Unresolved rate (should trend down as matching heuristics improve)
- Free-tier monthly-quota hit rate (proxy for paywall exposure)
- Free-to-paid conversion rate, split by tier chosen (monthly / annual / lifetime)
- D1/D7/D30 retention
- iOS vs. Android engagement split (given the deliberately different acquisition UX, worth watching whether it creates a real retention gap)
- Which provider (Apple Music vs. Deezer vs. Spotify-manual) gets used most, to prioritize v1.1 catalog-coverage work

---

## 13. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Apple/Google photo-permission review rejection | Follow §10 exactly — narrow permission copy on iOS, Photo-Picker-only on Android; include reviewer notes |
| OCR misreads on stylized/cropped Shazam screenshots | Conservative confidence thresholds (§6.3); always route low-confidence to unresolved rather than guessing |
| Spotify users feel shortchanged by manual-only export | Clear, non-apologetic UI framing (§5.3); revisit if Spotify's API policy opens up |
| Apple Music subscription requirement limits addressable users | Deezer as a no-subscription-required alternative; framing in onboarding that lets users pick whichever provider fits them |
| Lifetime pricing cannibalizing subscription revenue | Founding-price window is time/volume-limited; monitor tier mix in metrics (§12) and adjust standard lifetime price if the mix skews too heavily lifetime early |
| Fable 5 window closes mid-Stage-0 | Stage 0 scope is intentionally the smallest complete slice (ledger + state machine + mocks); anything unfinished continues on standard models without re-planning |

---

## 14. Glossary

- **ScanJob** — one batch-processing run through the state machine (§6.2), from asset collection to completion.
- **Ledger** — the permanent, cross-job record of every track ever resolved, keyed by provider+track (or normalized artist/title as fallback). The source of truth for "have we handled this before."
- **Resolved track** — a candidate confidently matched to a real catalog track on a provider.
- **Unresolved item** — a candidate that couldn't be confidently matched; lives in an actionable bucket (retry / manual search / discard), never silently dropped.
- **Provider adapter** — the common interface (§5) each music service implements, so the core engine is provider-agnostic.
- **Surfaced manual** — the Spotify-specific ledger state meaning "shown to the user as a manual add," distinct from `written` (which means confirmed via a real API call).

---

## 15. Reference material (for the implementing agent to consult directly)

- Apple MusicKit (iOS + Android SDK + MusicKit JS): `developer.apple.com/musickit/`
- Apple Music API (REST, used underneath MusicKit): `developer.apple.com/documentation/applemusicapi`
- Deezer for Developers: `developers.deezer.com`
- Google ML Kit Text Recognition: `developers.google.com/ml-kit/vision/text-recognition`
- Android Photo Picker: `developer.android.com/training/data-storage/shared/photo-picker`
- Google Play Photo and Video Permissions policy: `support.google.com/googleplay/android-developer/answer/16935362`
- RevenueCat (cross-platform subscription billing): `revenuecat.com`

---

_End of spec. This document should be treated as the source of truth for LiberAudio v1 until superseded by an updated version._
