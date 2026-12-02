import { test } from "node:test";
import assert from "node:assert/strict";

import type { Ledger, NewRescue, RescueRow } from "../src/ledger.ts";
import { DEFAULT_SETTLE_MS, classifyDrift, isRescueEligible, reconcile } from "../src/reconcile.ts";
import { openMemoryLedger } from "../src/sqlite.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function seed(overrides: Partial<NewRescue> = {}): { ledger: Ledger; row: RescueRow } {
  const ledger = openMemoryLedger();
  const row = ledger.insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    provider: "apple_music",
    providerTrackId: "track-1",
    playlistRef: "liberaudio",
    firstSeenAt: NOW - DAY,
    ...overrides,
  });
  return { ledger, row };
}

function later(ledger: Ledger, id: number): RescueRow | undefined {
  return ledger.getRescue(id);
}

function rowCount(ledger: Ledger): number {
  const row = ledger.db.prepare("select count(*) as n from rescue").get() as { n: number };
  return row.n;
}

test("written and present is confirmed, and the confirmation time is kept", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: 1_700_000_000 });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  assert.equal(report.outcomes[0]?.outcome, "confirmed");
  assert.equal(report.outcomes[0]?.confirm, false, "a fact is not re-dated");
  assert.equal(later(ledger, row.id)?.state, "written");
  assert.equal(later(ledger, row.id)?.verifiedAt, 1_700_000_000, "the original evidence survives");
  assert.equal(report.summary.counts.confirmed, 1);
  assert.equal(report.summary.rowsInScope, 1);
});

test("written, confirmed and now absent is a user removal, never a retry", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: 1_700_000_000 });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-2"]),
    now: NOW,
  });

  assert.equal(report.outcomes[0]?.outcome, "user_removed");
  const after = later(ledger, row.id);
  assert.equal(after?.state, "removed_by_user");
  assert.equal(after?.providerTrackId, "track-1", "the id stays as evidence");
  assert.equal(report.summary.counts.retry, 0);
});

test("written but never verified and absent is a retry, not a drop", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: null });

  const first = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set<string>(),
    now: NOW,
  });

  assert.equal(first.outcomes[0]?.outcome, "retry");
  assert.equal(later(ledger, row.id)?.state, "proposed");
  assert.equal(later(ledger, row.id)?.verifiedAt, null);
  assert.equal(later(ledger, row.id)?.attempts, 0, "the pass does not invent an attempt");

  // The retry is re-offered, and it is the same row: the queue cannot write a
  // second copy of a recording it already has (write-once, per playlist).
  const retried = later(ledger, row.id)!;
  assert.equal(isRescueEligible(retried), true);
  assert.equal(
    ledger.findRescue({ artist: "Daft Punk", title: "Get Lucky", provider: "apple_music", playlistRef: "liberaudio" })
      ?.id,
    row.id,
  );
  assert.equal(rowCount(ledger), 1, "a retry reuses the row, it does not add one");
});

test("written, never verified and present proves a lost response", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: null });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  assert.equal(report.outcomes[0]?.outcome, "confirmed");
  assert.equal(report.outcomes[0]?.confirm, true);
  assert.equal(later(ledger, row.id)?.state, "written");
  assert.equal(later(ledger, row.id)?.verifiedAt, NOW, "the pass is what makes it a fact");
  assert.equal(rowCount(ledger), 1);
});

test("a removed track stays removed across passes and is not write-eligible", () => {
  const { ledger, row } = seed({ state: "removed_by_user", verifiedAt: 1_700_000_000 });

  for (const now of [NOW, NOW + DAY]) {
    const report = reconcile(ledger.db, {
      provider: "apple_music",
      playlistRef: "liberaudio",
      members: new Set<string>(),
      now,
    });
    assert.equal(report.outcomes[0]?.outcome, "kept_removed");
    assert.equal(report.outcomes[0]?.nextState, null, "nothing is written for a removal");
  }

  const after = later(ledger, row.id);
  assert.equal(after?.state, "removed_by_user");
  assert.equal(isRescueEligible(after!), false, "a deletion must never enter a write batch");
  assert.equal(rowCount(ledger), 1);
});

test("a track the user put back is confirmed again, not written twice", () => {
  const { ledger, row } = seed({ state: "removed_by_user", verifiedAt: null });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  assert.equal(report.outcomes[0]?.outcome, "restored");
  const after = later(ledger, row.id);
  assert.equal(after?.state, "written");
  assert.equal(after?.verifiedAt, NOW);
  assert.equal(rowCount(ledger), 1, "the unique index still holds one row");

  const again = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW + 1000,
  });
  assert.equal(again.outcomes[0]?.outcome, "confirmed");
  assert.equal(later(ledger, row.id)?.verifiedAt, NOW, "the second pass does not re-date it");
});

test("a write inside the propagation window is left alone", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: null });

  const fresh = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set<string>(),
    now: NOW,
    writeTimes: new Map([[row.id, NOW - 1000]]),
  });

  assert.equal(fresh.outcomes[0]?.outcome, "too_recent");
  assert.equal(later(ledger, row.id)?.state, "written", "a stale read-back must not become drift");
  assert.equal(later(ledger, row.id)?.verifiedAt, null);

  const settled = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set<string>(),
    now: NOW,
    writeTimes: new Map([[row.id, NOW - DEFAULT_SETTLE_MS]]),
  });

  assert.equal(settled.outcomes[0]?.outcome, "retry", "at the boundary the guard no longer applies");
  assert.equal(later(ledger, row.id)?.state, "proposed");
});

test("a whole pass seconds after a write is deferred, not classified", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: 1_700_000_000 });

  const fresh = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set<string>(),
    now: NOW,
    lastWriteAt: NOW - 1000,
  });

  assert.equal(fresh.outcomes[0]?.outcome, "too_recent");
  assert.equal(later(ledger, row.id)?.state, "written", "a stale read must not invent a removal");
  assert.equal(later(ledger, row.id)?.verifiedAt, 1_700_000_000);

  const settled = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set<string>(),
    now: NOW,
    lastWriteAt: NOW - DEFAULT_SETTLE_MS,
  });
  assert.equal(settled.outcomes[0]?.outcome, "user_removed");
});

test("reconcile only touches its own provider and playlist", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: 1 });

  const otherPlaylist = ledger.insertRescue({
    artist: "Radiohead",
    title: "Creep",
    provider: "apple_music",
    providerTrackId: "track-9",
    playlistRef: "road trip",
    state: "written",
    verifiedAt: 1,
    firstSeenAt: NOW - DAY,
  });
  const otherProvider = ledger.insertRescue({
    artist: "Radiohead",
    title: "Creep",
    provider: "deezer",
    providerTrackId: "track-9",
    playlistRef: "liberaudio",
    state: "written",
    verifiedAt: 1,
    firstSeenAt: NOW - DAY,
  });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  assert.equal(report.summary.rowsInScope, 1);
  assert.equal(later(ledger, row.id)?.state, "written");
  assert.equal(later(ledger, otherPlaylist.id)?.state, "written");
  assert.equal(later(ledger, otherProvider.id)?.state, "written");
});

test("every row in scope is counted, including the ones left alone", () => {
  const { ledger } = seed({ state: "written", verifiedAt: null, playlistRef: "liberaudio" });
  ledger.insertRescue({
    artist: "Radiohead",
    title: "High and Dry",
    provider: "apple_music",
    providerTrackId: "track-2",
    playlistRef: "liberaudio",
    state: "proposed",
    firstSeenAt: NOW - DAY,
  });
  ledger.insertRescue({
    artist: "Radiohead",
    title: "Karma Police",
    provider: "apple_music",
    providerTrackId: "track-3",
    playlistRef: "liberaudio",
    state: "failed",
    errorKind: "transient",
    firstSeenAt: NOW - DAY,
  });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  const counted = Object.values(report.summary.counts).reduce((sum, n) => sum + n, 0);
  assert.equal(counted, report.summary.rowsInScope, "no row leaves the pass unaccounted for");
  assert.equal(report.summary.rowsInScope, 3);
  assert.equal(report.summary.counts.confirmed, 1);
  assert.equal(report.summary.counts.out_of_scope, 2);
});

test("a claim with no provider track id is reported, not guessed at", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: null, providerTrackId: null });

  const report = reconcile(ledger.db, {
    provider: "apple_music",
    playlistRef: "liberaudio",
    members: new Set(["track-1"]),
    now: NOW,
  });

  assert.equal(report.outcomes[0]?.outcome, "unverifiable");
  assert.equal(later(ledger, row.id)?.state, "written");
  assert.equal(later(ledger, row.id)?.verifiedAt, null);
});

test("the matrix is a pure function of the row and the membership fact", () => {
  const { ledger, row } = seed({ state: "written", verifiedAt: 1 });

  const present = classifyDrift(row, true, { now: NOW });
  const absent = classifyDrift(row, false, { now: NOW });

  assert.deepEqual(present, {
    rowId: row.id,
    outcome: "confirmed",
    previousState: "written",
    nextState: null,
    confirm: false,
  });
  assert.equal(absent.outcome, "user_removed");
  assert.equal(absent.nextState, "removed_by_user");
  assert.equal(later(ledger, row.id)?.state, "written", "classifying writes nothing");
});
