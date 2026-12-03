import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createAppleMusicAdapter } from "../src/apple-music.ts";
import { importLibrarySnapshot } from "../src/library.ts";
import { readMatchEvidence } from "../src/match-evidence.ts";
import type { Candidate } from "../src/matcher.ts";
import type { LadderQuery } from "../src/query.ts";
import { chargesFor, quotaUsed } from "../src/quota.ts";
import type { RescueState } from "../src/ledger.ts";
import type { Recap, ScanCandidate, SessionOptions } from "../src/session.ts";
import {
  planSession,
  recapSession,
  reconcileSession,
  resumeSession,
  writeSession,
} from "../src/session.ts";
import { listRescues } from "../src/ledger.ts";
import { openMemoryLedger } from "../src/sqlite.ts";
import { liftTombstone, rejectRescue, tombstoneFor } from "../src/tombstone.ts";
import { MockAppleMusicTransport } from "./support/apple-music-mock.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const SETTLE_MS = 10 * MINUTE;
const DAY = 24 * 60 * MINUTE;

const scope = { provider: "apple_music", playlistRef: "liberaudio" };

let candidateSequence = 0;

function shot(title: string, artist: string, extra: Partial<ScanCandidate> = {}): ScanCandidate {
  candidateSequence += 1;
  return { candidateId: `cand-${candidateSequence}`, artist, title, ...extra };
}

interface Harness {
  readonly ledger: ReturnType<typeof openMemoryLedger>;
  readonly mock: MockAppleMusicTransport;
  readonly adapter: ReturnType<typeof createAppleMusicAdapter>;
  readonly advance: (ms?: number) => void;
  readonly options: (overrides?: Partial<SessionOptions>) => SessionOptions;
}

function harness(init: {
  readonly catalogue?: readonly Candidate[];
  readonly respond?: (query: LadderQuery) => readonly Candidate[] | undefined;
} = {}): Harness {
  let time = NOW;
  let attempts = 0;
  const mock = new MockAppleMusicTransport({
    now: () => time,
    propagationMs: MINUTE,
    catalogue: init.catalogue,
    respond: init.respond,
  });
  const adapter = createAppleMusicAdapter(mock);
  const ledger = openMemoryLedger();

  return {
    ledger,
    mock,
    adapter,
    advance: (ms = MINUTE) => {
      time += ms;
    },
    options: (overrides = {}) => ({
      scope,
      now: () => time,
      newAttemptId: () => `attempt-${(attempts += 1)}`,
      ...overrides,
    }),
  };
}

function assertBalanced(recap: Recap): void {
  assert.equal(
    recap.written + recap.skipped + recap.blocked + recap.unresolved,
    recap.candidates,
    "written + skipped + blocked + unresolved must equal candidates",
  );
  assert.equal(recap.balances, true);
}

function stateOfRows(ledger: Harness["ledger"]): RescueState[] {
  return listRescues(ledger.db, scope).map((row) => row.state);
}

function getLuckyCatalogue(): Candidate[] {
  return [
    { id: "trk-get-lucky", title: "Get Lucky", artist: "Daft Punk", album: "Random Access Memories" },
  ];
}

test("§5.1 — four titles, one song: exactly one write and three visible skips", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  const candidates = [
    shot("Get Lucky", "Daft Punk"),
    shot("Get Lucky (feat. Pharrell Williams)", "Daft Punk"),
    shot("Get Lucky - Remastered", "Daft Punk"),
    shot("get lucky (radio edit)", "daft punk"),
  ];

  const plan = await planSession(h.ledger.db, h.adapter, candidates, h.options());
  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());

  assert.equal(summary.report.written, 1);
  assert.equal(h.mock.adds.length, 1, "one provider call for four screenshots");
  assert.equal(h.mock.playlist.size, 1);
  assert.equal(summary.recap.written, 1);
  assert.equal(summary.recap.candidates, 4);
  assert.equal(summary.recap.skipped, 3);
  assert.deepEqual(
    summary.recap.skips.map((skip) => skip.reason),
    ["duplicate", "duplicate", "duplicate"],
  );
  assertBalanced(summary.recap);
});

test("§5.2 — a kill at three points in the batch duplicates nothing, drops nothing, and the recap balances", async () => {
  const titles = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];
  const catalogue: Candidate[] = titles.map((title, index) => ({
    id: `trk-${index + 1}`,
    title,
    artist: "Test Artist",
  }));
  const candidates = titles.map((title) => shot(title, "Test Artist"));

  // (a) the response is lost after the third add landed.
  {
    const h = harness({ catalogue });
    h.mock.killAt = 3;
    h.mock.killMode = "after";
    const options = h.options();
    const plan = await planSession(h.ledger.db, h.adapter, candidates, options);
    await assert.rejects(() => writeSession(h.ledger.db, h.adapter, plan, options));

    const interrupted = recapSession(h.ledger.db, scope, plan.skips);
    assert.equal(interrupted.candidates, 5);
    assert.deepEqual(stateOfRows(h.ledger), [
      "written",
      "written",
      "writing",
      "approved",
      "approved",
    ]);
    assert.equal(interrupted.written, 2);
    assert.equal(interrupted.unresolved, 3);
    assertBalanced(interrupted);

    h.advance(SETTLE_MS);
    const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
    assert.equal(resumed.recap.written, 5);
    assertBalanced(resumed.recap);
    assert.equal(h.mock.playlist.size, 5, "the lost add was proven, not repeated");
    assert.equal(h.mock.adds.length, 5);
  }

  // (b) the connection dies before the add lands.
  {
    const h = harness({ catalogue });
    h.mock.killAt = 1;
    h.mock.killMode = "before";
    const options = h.options();
    const plan = await planSession(h.ledger.db, h.adapter, candidates, options);
    await assert.rejects(() => writeSession(h.ledger.db, h.adapter, plan, options));

    const interrupted = recapSession(h.ledger.db, scope, plan.skips);
    assert.equal(interrupted.written, 0);
    assert.equal(interrupted.unresolved, 5);
    assertBalanced(interrupted);

    h.advance(SETTLE_MS);
    const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
    assert.equal(resumed.report.written, 5, "the batch that never started is written in full");
    assert.equal(resumed.recap.written, 5);
    assertBalanced(resumed.recap);
    assert.equal(h.mock.playlist.size, 5);
  }

  // (c) the process dies after a committed row, before the next one starts.
  {
    const h = harness({ catalogue });
    const options = h.options();
    const plan = await planSession(h.ledger.db, h.adapter, candidates, options);
    const firstThree = { ...plan, approved: plan.approved.slice(0, 3) };
    await writeSession(h.ledger.db, h.adapter, firstThree, options);

    const interrupted = recapSession(h.ledger.db, scope, plan.skips);
    assert.equal(interrupted.written, 3);
    assert.equal(interrupted.unresolved, 2);
    assertBalanced(interrupted);

    const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
    assert.equal(resumed.report.written, 2, "only the rows that never started");
    assert.equal(resumed.report.skipped, 0, "committed rows are not even listed, let alone retried");
    assert.equal(h.mock.playlist.size, 5);
    assertBalanced(resumed.recap);
  }
});

test("§5.3 — a track deleted by hand is reported as the user's removal, refunded, and never re-added", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  const plan = await planSession(h.ledger.db, h.adapter, [shot("Get Lucky", "Daft Punk")], h.options());
  const written = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(written.recap.written, 1);
  assert.equal(quotaUsed(h.ledger.db), 1);

  const row = listRescues(h.ledger.db, scope)[0];
  const trackId = row?.providerTrackId ?? "";
  assert.ok(h.mock.removeFromPlaylist(trackId), "the user deleted it in Apple Music");

  h.advance(SETTLE_MS + MINUTE);
  const drift = await reconcileSession(h.ledger.db, h.adapter, h.options());
  const verdict = drift.report.outcomes.find((outcome) => outcome.rowId === row?.id);
  assert.equal(verdict?.outcome, "user_removed");
  assert.equal(drift.refunded, 1, "a write that is gone refunds the rescue");
  assert.equal(quotaUsed(h.ledger.db), 0);
  assert.equal(listRescues(h.ledger.db, scope)[0]?.state, "removed_by_user");

  h.advance(MINUTE);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 0, "a deletion is respected, not repaired");
  assert.equal(h.mock.adds.length, 1);
  assert.equal(resumed.recap.skipped, 1);
  assertBalanced(resumed.recap);
});

test("§5.4 — a lost 204 is confirmed from membership on relaunch, with no second write", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  h.mock.killAt = 1;
  h.mock.killMode = "after";

  const options = h.options();
  const plan = await planSession(h.ledger.db, h.adapter, [shot("Get Lucky", "Daft Punk")], options);
  await assert.rejects(() => writeSession(h.ledger.db, h.adapter, plan, options));
  assert.equal(quotaUsed(h.ledger.db), 0, "a crash window is not charged");

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  const row = listRescues(h.ledger.db, scope)[0];

  assert.equal(row?.state, "written");
  assert.ok(row?.verifiedAt !== null, "presence is proven, not claimed");
  assert.equal(quotaUsed(h.ledger.db), 1, "the confirmed write charges exactly once");
  assert.equal(h.mock.adds.length, 1, "never a second add");
  assert.equal(resumed.recap.written, 1);
  assertBalanced(resumed.recap);
});

test("§5.5 — two candidates within 0.02 go to review with both shown, never auto-written", async () => {
  // Two distinct provider ids for the same recording (single and album cut):
  // identical text, so the top two are exactly level and the margin decides.
  const close: Candidate[] = [
    { id: "trk-creep-single", title: "Creep", artist: "Radiohead", album: "Creep" },
    { id: "trk-creep-album", title: "Creep", artist: "Radiohead", album: "Pablo Honey" },
  ];
  const h = harness({ respond: () => close });

  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Creep", "Radiohead")],
    h.options(),
  );

  assert.equal(plan.accepted.length, 0);
  assert.equal(plan.review.length, 1);
  const review = plan.review[0];
  assert.ok(review !== undefined);
  assert.equal(review.reason, "margin");
  assert.equal(review.top.score.total, 1);
  assert.deepEqual(
    [review.top.candidate.id, review.runnerUp?.candidate.id].sort(),
    ["trk-creep-album", "trk-creep-single"],
  );

  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(summary.report.written, 0);
  assert.equal(h.mock.adds.length, 0, "ambiguity is never written");
  assert.equal(summary.recap.skipped, 1);
  assert.equal(summary.recap.skips[0]?.reason, "needs_review");
  assertBalanced(summary.recap);
});

test("§5.6 — the karaoke trap is vetoed and the next candidate is considered", async () => {
  const karaoke: Candidate[] = [
    { id: "trk-karaoke", title: "Creep (Karaoke Version)", artist: "Radiohead" },
    { id: "trk-creep", title: "Creep", artist: "Radiohead" },
  ];
  const h = harness({ respond: () => karaoke });

  const plan = await planSession(h.ledger.db, h.adapter, [shot("Creep", "Radiohead")], h.options());
  assert.equal(plan.accepted.length, 1);
  assert.equal(plan.accepted[0]?.candidate.id, "trk-creep", "the karaoke copy never wins");

  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(summary.recap.written, 1);
  assert.deepEqual(h.mock.landed(), ["trk-creep"]);

  const row = listRescues(h.ledger.db, scope)[0];
  const evidence = readMatchEvidence(h.ledger.db, row?.id ?? -1);
  assert.equal(evidence?.eliminated.length, 1);
  assert.equal(evidence?.eliminated[0]?.veto, "karaoke", "the skip is explainable, not silent");
  assertBalanced(summary.recap);
});

test("§5.7 — shapes 1 and 2 returning nothing does not make the track unresolved", async () => {
  const real: Candidate = { id: "trk-creep", title: "Creep", artist: "Radiohead" };
  const h = harness({
    respond: (query) => (query.shape === 3 ? [real] : []),
  });

  const plan = await planSession(h.ledger.db, h.adapter, [shot("Creep", "Radiohead")], h.options());
  assert.equal(plan.unresolved.length, 0, "a later shape resolved it");
  assert.equal(plan.accepted.length, 1);
  assert.deepEqual(
    plan.accepted[0]?.attempts.map((attempt) => attempt.outcome),
    ["no_candidates", "no_candidates", "accepted"],
  );

  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(summary.recap.written, 1);
  assertBalanced(summary.recap);
});

test("§5.8 — a genuinely absent track is unresolved with all four queries persisted", async () => {
  const h = harness({ respond: () => [] });
  const plan = await planSession(h.ledger.db, h.adapter, [shot("Nowhere", "Nobody")], h.options());

  assert.equal(plan.unresolved.length, 1);
  assert.equal(plan.unresolved[0]?.reason, "no_candidates");
  assert.equal(h.mock.adds.length, 0);

  const row = listRescues(h.ledger.db, scope)[0];
  assert.equal(row?.state, "proposed");
  assert.equal(row?.providerTrackId, null, "no id to write");

  const evidence = readMatchEvidence(h.ledger.db, row?.id ?? -1);
  assert.equal(evidence?.attempts.length, 4);
  assert.deepEqual(
    evidence?.attempts.map((attempt) => attempt.query.shape),
    [1, 2, 3, 4],
  );

  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(summary.report.written, 0);
  assert.equal(summary.recap.unresolved, 1);
  assertBalanced(summary.recap);
});

test("§5.9 — interrupting at 150 of 300 resumes exactly the missing calls", async () => {
  const total = 300;
  const catalogue: Candidate[] = Array.from({ length: total }, (_, index) => ({
    id: `trk-${index}`,
    title: `Song ${index}`,
    artist: "Bulk Artist",
  }));
  const candidates = Array.from({ length: total }, (_, index) => shot(`Song ${index}`, "Bulk Artist"));

  const h = harness({ catalogue });
  h.mock.killAt = 151;
  h.mock.killMode = "before";

  const options = h.options();
  const plan = await planSession(h.ledger.db, h.adapter, candidates, options);
  await assert.rejects(() => writeSession(h.ledger.db, h.adapter, plan, options));

  const interrupted = recapSession(h.ledger.db, scope, plan.skips);
  assert.equal(interrupted.candidates, total);
  assert.equal(interrupted.written, 150);
  assertBalanced(interrupted);

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());

  assert.equal(resumed.report.attempted, total - 150, "only the rows still missing");
  assert.equal(resumed.report.written, total - 150);
  assert.equal(resumed.recap.written, total);
  assertBalanced(resumed.recap);
  assert.equal(h.mock.playlist.size, total, "300 tracks, each landed once");
  assert.equal(new Set(h.mock.adds.map((call) => call.trackId)).size, total);
});

test("§5.10 — a crash-retry charges once; a reconciled-away write refunds", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  h.mock.killAt = 1;
  h.mock.killMode = "after";

  const lostOptions = h.options();
  const lostPlan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Get Lucky", "Daft Punk")],
    lostOptions,
  );
  await assert.rejects(() => writeSession(h.ledger.db, h.adapter, lostPlan, lostOptions));
  assert.equal(quotaUsed(h.ledger.db), 0, "an interrupted attempt costs nothing");

  h.advance(SETTLE_MS);
  await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(quotaUsed(h.ledger.db), 1, "one rescue, one charge");

  // A second track, then the user deletes it: reconcile refunds it.
  const secondCatalogue = [
    ...getLuckyCatalogue(),
    { id: "trk-instant-crush", title: "Instant Crush", artist: "Daft Punk" },
  ];
  const late = harness({ catalogue: secondCatalogue });
  const latePlan = await planSession(
    late.ledger.db,
    late.adapter,
    [shot("Instant Crush", "Daft Punk")],
    late.options(),
  );
  await writeSession(late.ledger.db, late.adapter, latePlan, late.options());
  assert.equal(quotaUsed(late.ledger.db), 1);

  const row = listRescues(late.ledger.db, scope)[0];
  late.mock.removeFromPlaylist(row?.providerTrackId ?? "");
  late.advance(SETTLE_MS + MINUTE);
  const drift = await reconcileSession(late.ledger.db, late.adapter, late.options());

  assert.equal(drift.refunded, 1);
  assert.equal(quotaUsed(late.ledger.db), 0);
  const charges = chargesFor(late.ledger.db, row?.id ?? -1);
  assert.equal(charges.length, 1, "the charge row stays, with a refund timestamp");
  assert.ok(charges[0]?.refundedAt !== null);
});

test("§5.11 — a rejected match stays rejected until its tombstone expires", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  const candidate = shot("Get Lucky", "Daft Punk");

  const reviewOnly = await planSession(h.ledger.db, h.adapter, [candidate], h.options({ approve: false }));
  assert.equal(reviewOnly.accepted.length, 1);
  assert.equal(reviewOnly.approved.length, 0, "nothing is approved for writing in review mode");

  const options = h.options();
  const quiet = await writeSession(h.ledger.db, h.adapter, reviewOnly, options);
  assert.equal(quiet.report.written, 0);
  assert.equal(h.mock.adds.length, 0);

  const rejected = rejectRescue(h.ledger.db, {
    artist: "Daft Punk",
    title: "Get Lucky",
    now: NOW,
    provider: scope.provider,
    playlistRef: scope.playlistRef,
  });
  assert.equal(listRescues(h.ledger.db, scope)[0]?.state, "rejected");

  const rescan = await planSession(h.ledger.db, h.adapter, [candidate], h.options());
  assert.equal(rescan.accepted.length, 0);
  assert.equal(rescan.skips[0]?.reason, "rejected");
  assert.equal(listRescues(h.ledger.db, scope).length, 1, "one recording, one row");

  h.advance(DAY);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 0, "a rejection is not undone by a relaunch");
  assert.equal(h.mock.adds.length, 0);

  h.advance(31 * DAY);
  assert.equal(tombstoneFor(h.ledger.db, rejected.contentKey, NOW + 32 * DAY), undefined);
  const afterExpiry = await planSession(h.ledger.db, h.adapter, [candidate], h.options({ approve: false }));
  assert.equal(afterExpiry.accepted.length, 1, "an expired refusal is a question again");
  assert.equal(listRescues(h.ledger.db, scope).length, 1);
  assert.equal(listRescues(h.ledger.db, scope)[0]?.state, "proposed");

  assert.equal(liftTombstone(h.ledger.db, rejected.contentKey), true);
  assert.equal(liftTombstone(h.ledger.db, rejected.contentKey), false, "a lift is idempotent");
});

test("§5.12 — a first scan with a liber-lib import defaults owned tracks to skip", async () => {
  // The real import, over a fixture shaped like liber-lib's export. This is
  // the wiring the app will use; there is no stub index left to drift from it.
  const imported = importLibrarySnapshot(
    readFileSync(new URL("./fixtures/library.json", import.meta.url), "utf8"),
  );
  const owned = imported.index;
  assert.equal(imported.summary.trackCount, 3);
  assert.equal(imported.summary.isrcCount, 2, "one fixture track deliberately has no ISRC");
  assert.equal(imported.summary.snapshotAt, "2026-12-01T04:57:59.985Z");

  const h = harness({
    catalogue: [
      ...getLuckyCatalogue(),
      { id: "trk-creep", title: "Creep", artist: "Radiohead" },
      { id: "trk-midnight-city", title: "Midnight City", artist: "M83" },
      { id: "trk-new-1", title: "New One", artist: "Someone" },
      { id: "trk-new-2", title: "New Two", artist: "Someone Else" },
    ],
  });

  // No ISRCs: the screenshots are just text, and ownership still has to hold.
  const candidates = [
    shot("Get Lucky", "Daft Punk"),
    shot("Creep", "Radiohead"),
    shot("Midnight City", "M83"),
    shot("New One", "Someone"),
    shot("New Two", "Someone Else"),
  ];

  const plan = await planSession(h.ledger.db, h.adapter, candidates, h.options({ owned }));
  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());

  assert.equal(owned.size, 3, "the fixture index");
  assert.equal(summary.recap.skipped, owned.size, "the count matches the index");
  assert.deepEqual(
    summary.recap.skips.filter((skip) => skip.reason === "already_owned").length,
    3,
  );
  assert.equal(summary.recap.written, 2, "only the new tracks are rescued");
  assert.equal(summary.recap.candidates, 5);
  assert.equal(h.mock.searches.length, 2, "an owned track is never searched");
  assertBalanced(summary.recap);
});

test("§5.12 — with no import the same scan searches and writes every candidate", async () => {
  const h = harness({
    catalogue: [
      ...getLuckyCatalogue(),
      { id: "trk-creep", title: "Creep", artist: "Radiohead" },
      { id: "trk-midnight-city", title: "Midnight City", artist: "M83" },
      { id: "trk-new-1", title: "New One", artist: "Someone" },
      { id: "trk-new-2", title: "New Two", artist: "Someone Else" },
    ],
  });

  const candidates = [
    shot("Get Lucky", "Daft Punk"),
    shot("Creep", "Radiohead"),
    shot("Midnight City", "M83"),
    shot("New One", "Someone"),
    shot("New Two", "Someone Else"),
  ];

  const plan = await planSession(h.ledger.db, h.adapter, candidates, h.options());
  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());

  assert.equal(summary.recap.skipped, 0, "nothing is owned when nothing was imported");
  assert.equal(summary.recap.skips.filter((skip) => skip.reason === "already_owned").length, 0);
  assert.equal(summary.recap.written, 5);
  assert.equal(h.mock.searches.length, 5, "every candidate is searched");
  assertBalanced(summary.recap);
});

test("the session hands reconcile the ledger's clocks and attaches evidence to every row", async () => {
  const h = harness({
    catalogue: getLuckyCatalogue(),
    respond: (query) => (query.text.includes("Ghost") ? [] : undefined),
  });

  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Get Lucky", "Daft Punk"), shot("Ghost", "Nobody")],
    h.options(),
  );

  const rows = listRescues(h.ledger.db, scope);
  assert.equal(rows.length, 2, "one accepted row, one unresolved row");
  for (const row of rows) {
    const evidence = readMatchEvidence(h.ledger.db, row.id);
    assert.ok(evidence !== null, `row ${row.id} carries its ladder evidence`);
    assert.ok(evidence.attempts.length >= 1);
  }

  const summary = await writeSession(h.ledger.db, h.adapter, plan, h.options());
  assert.equal(summary.report.written, 1);
  // The write just happened, so reconcile must defer rather than classify:
  // only the clocks from queue.ts can know that, and this proves they arrived.
  assert.equal(summary.reconcile.summary.counts.too_recent, 1);
  assert.equal(summary.reconcile.summary.counts.user_removed, 0);

  h.advance(SETTLE_MS);
  const later = await reconcileSession(h.ledger.db, h.adapter, h.options());
  assert.equal(later.report.summary.counts.confirmed, 1);
  assert.equal(later.report.summary.counts.too_recent, 0);
});

test("a relaunch never writes a match the user has not approved", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Get Lucky", "Daft Punk")],
    h.options({ approve: false }),
  );
  assert.equal(plan.approved.length, 0);
  assert.equal(listRescues(h.ledger.db, scope)[0]?.state, "proposed");

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());

  assert.equal(resumed.report.written, 0, "review mode is not a write queue");
  assert.equal(h.mock.adds.length, 0, "§5.5 survives a relaunch");
  assertBalanced(resumed.recap);
});

test("an ambiguous row is parked in needs_review, counted once, and re-derived on rescan", async () => {
  const h = harness({ catalogue: getLuckyCatalogue() });
  const candidate = shot("Get Lucky", "Daft Punk");
  await planSession(h.ledger.db, h.adapter, [candidate], h.options({ approve: false }));

  // The user said no; a month later the refusal has expired and a second,
  // equally good pressing has appeared — so the question is a coin flip.
  rejectRescue(h.ledger.db, {
    artist: "Daft Punk",
    title: "Get Lucky",
    now: NOW,
    provider: scope.provider,
    playlistRef: scope.playlistRef,
  });
  h.advance(31 * DAY);
  h.mock.catalogue.push({ id: "trk-get-lucky-album", title: "Get Lucky", artist: "Daft Punk", album: "Discovery" });
  const tied = await planSession(h.ledger.db, h.adapter, [candidate], h.options());

  assert.equal(tied.review.length, 1);
  assert.equal(tied.accepted.length, 0);
  const row = listRescues(h.ledger.db, scope)[0];
  assert.equal(row?.state, "needs_review", "not `rejected`: the user said nothing yet");
  assert.notEqual(readMatchEvidence(h.ledger.db, row?.id ?? -1), null, "the pair stays explainable");

  const recap = recapSession(h.ledger.db, scope, tied.skips);
  assert.equal(recap.candidates, 1, "one screenshot, one candidate");
  assert.equal(recap.skipped, 1);
  assertBalanced(recap);

  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 0, "an ambiguity is never written by a relaunch");
  assert.equal(h.mock.adds.length, 0);

  const again = await planSession(h.ledger.db, h.adapter, [candidate], h.options());
  assert.equal(again.review.length, 1, "re-derived, not swallowed as already handled");
  assert.equal(listRescues(h.ledger.db, scope).length, 1, "still one recording, one row");
});
