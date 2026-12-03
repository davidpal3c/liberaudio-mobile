import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppleMusicAdapter } from "../src/apple-music.ts";
import { recordingIdentity } from "../src/identity.ts";
import { getRescue, listRescues } from "../src/ledger.ts";
import type { Candidate } from "../src/matcher.ts";
import { MockAppleMusicTransport } from "../src/mock/apple-music.ts";
import type { LadderQuery } from "../src/query.ts";
import { openFileLedger, openMemoryLedger } from "../src/sqlite.ts";
import type { Recap, ScanCandidate, SessionOptions } from "../src/session.ts";
import {
  UnknownReviewChoiceError,
  decideReview,
  latestScanId,
  listSkips,
  planSession,
  recapScope,
  recordSkips,
  resumeSession,
  undoSkip,
  writeSession,
} from "../src/session.ts";
import { rejectRescue, tombstoneFor } from "../src/tombstone.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const SETTLE_MS = 10 * MINUTE;
const scope = { provider: "apple_music", playlistRef: "liberaudio" };

let sequence = 0;

function shot(title: string, artist: string, extra: Partial<ScanCandidate> = {}): ScanCandidate {
  sequence += 1;
  return { candidateId: `skip-cand-${sequence}`, artist, title, ...extra };
}

function harness(
  catalogue: readonly Candidate[] = [],
  respond?: (query: LadderQuery) => readonly Candidate[] | undefined,
) {
  let time = NOW;
  let attempts = 0;
  const mock = new MockAppleMusicTransport({
    now: () => time,
    propagationMs: MINUTE,
    catalogue,
    respond,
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
    options: (overrides: Partial<SessionOptions> = {}): SessionOptions => ({
      scope,
      now: () => time,
      newAttemptId: () => `skip-attempt-${(attempts += 1)}`,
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

function contentKeyOf(skip: { readonly artist: string; readonly title: string; readonly isrc: string | null }): string {
  return recordingIdentity({ title: skip.title, artist: skip.artist, isrc: skip.isrc }).contentKey;
}

test("a relaunched recap lists the scan's skips and still balances", async () => {
  const h = harness([
    { id: "trk-alpha", title: "Alpha", artist: "A" },
    { id: "trk-charlie", title: "Charlie", artist: "C" },
  ]);
  const owned = {
    size: 1,
    has: ({ artist, title }: { artist: string; title: string; isrc: string | null }) =>
      artist === "B" && title === "Bravo",
  };
  const candidates = [shot("Alpha", "A"), shot("Alpha", "A"), shot("Bravo", "B"), shot("Charlie", "C")];

  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    candidates,
    h.options({ scanId: "scan-1", owned }),
  );
  await writeSession(h.ledger.db, h.adapter, plan, h.options());

  // The process is gone: no `plan.skips` survives. The ledger is the only source.
  const recap = recapScope(h.ledger.db, scope);
  assert.equal(recap.candidates, 4);
  assert.equal(recap.written, 2);
  assert.equal(recap.skipped, 2);
  assert.deepEqual(
    recap.skips.map((skip) => skip.reason).sort(),
    ["already_owned", "duplicate"],
  );
  assertBalanced(recap);

  assert.equal(latestScanId(h.ledger.db, scope), "scan-1");
  assert.equal(listSkips(h.ledger.db, "scan-1").length, 2);

  // Recording the same scan again is a no-op, not a second row.
  recordSkips(h.ledger.db, "scan-1", scope, plan.skips, candidates, NOW);
  assert.equal(listSkips(h.ledger.db, "scan-1").length, 2);
});

test("the recap survives closing and reopening the ledger file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "liberaudio-sr13-"));
  const path = join(dir, "ledger.db");
  try {
    const ledger = openFileLedger(path);
    let time = NOW;
    let attempts = 0;
    const mock = new MockAppleMusicTransport({
      now: () => time,
      propagationMs: MINUTE,
      catalogue: [{ id: "trk-alpha", title: "Alpha", artist: "A" }],
    });
    const adapter = createAppleMusicAdapter(mock);
    const owned = { size: 1, has: () => true };
    const options: SessionOptions = {
      scope,
      scanId: "scan-file",
      now: () => time,
      newAttemptId: () => `file-attempt-${(attempts += 1)}`,
    };

    const plan = await planSession(
      ledger.db,
      adapter,
      [shot("Alpha", "A")],
      { ...options, owned },
    );
    await writeSession(ledger.db, adapter, plan, options);
    ledger.close();

    // A new process, a new connection, no plan object: only the file.
    const reopened = openFileLedger(path);
    const recap = recapScope(reopened.db, scope);
    assert.equal(recap.candidates, 1);
    assert.equal(recap.skipped, 1);
    assert.equal(recap.skips[0]?.reason, "already_owned");
    assertBalanced(recap);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the recap is the scope's ledger: a later scan neither erases nor double-counts the earlier one", async () => {
  const h = harness([{ id: "trk-delta", title: "Delta", artist: "D" }]);
  const owned = { size: 1, has: () => true };

  const first = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Alpha", "A")],
    h.options({ scanId: "scan-1", owned }),
  );
  await writeSession(h.ledger.db, h.adapter, first, h.options());
  assert.equal(recapScope(h.ledger.db, scope).skipped, 1);

  const second = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Delta", "D")],
    h.options({ scanId: "scan-2" }),
  );
  await writeSession(h.ledger.db, h.adapter, second, h.options());

  // D21 settled this as cumulative: one bucket per candidate in the scope, and
  // scan-2's write neither hides scan-1's skip nor counts it twice. The batch's
  // own numbers are `second`, never the recap.
  const recap = recapScope(h.ledger.db, scope);
  assert.equal(recap.candidates, 2, "one candidate per scan");
  assert.equal(recap.written, 1);
  assert.equal(recap.skipped, 1);
  assert.deepEqual(
    recap.skips.map((skip) => skip.reason),
    ["already_owned"],
    "scan-1's skip is still listed after scan-2",
  );
  assertBalanced(recap);
});

test("a retry consults the owned index before searching", async () => {
  const catalogue: Candidate[] = [];
  const h = harness(catalogue, () => catalogue);
  const candidate = shot("Alpha", "A");

  const first = await planSession(h.ledger.db, h.adapter, [candidate], h.options({ scanId: "scan-1" }));
  assert.equal(first.unresolved.length, 1, "the catalogue had nothing to offer yet");
  const rowId = first.unresolved[0]?.rowId;
  assert.ok(rowId !== undefined);

  // The snapshot is imported between the two scans.
  catalogue.push({ id: "trk-alpha", title: "Alpha", artist: "A" });
  const owned = { size: 1, has: () => true };
  const retry = await planSession(
    h.ledger.db,
    h.adapter,
    [candidate],
    h.options({ scanId: "scan-2", owned }),
  );

  assert.equal(retry.unresolved.length, 0, "the unresolved row is not searched again");
  assert.deepEqual(retry.skips.map((skip) => skip.reason), ["already_owned"]);
  assert.equal(retry.skips[0]?.rowId, rowId, "the skip accounts for the existing row");
  assert.equal(h.mock.adds.length, 0);
  assert.equal(getRescue(h.ledger.db, rowId)?.state, "proposed", "kept, so the retry survives the snapshot");

  const recap = recapScope(h.ledger.db, scope);
  assert.equal(recap.skipped, 1, "the skip is the candidate's one visible place");
  assert.equal(recap.unresolved, 0, "so the row is not counted a second time");
  assertBalanced(recap);

  // Undo hands it back: without the snapshot the row is searchable again.
  const skip = listSkips(h.ledger.db, "scan-2")[0];
  assert.ok(skip !== undefined);
  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "replan");
  const again = await planSession(
    h.ledger.db,
    h.adapter,
    [undo.candidate],
    h.options({ scanId: "scan-3" }),
  );
  assert.equal(again.accepted.length, 1, "the row was never lost");
});

test("a runner-up choice persists an approved row and writes only that track", async () => {
  const h = harness([
    { id: "trk-top", title: "Twin", artist: "The Same" },
    { id: "trk-runner", title: "Twin", artist: "The Same", album: "Other Pressing" },
  ]);
  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Twin", "The Same")],
    h.options({ scanId: "scan-1" }),
  );

  assert.equal(plan.review.length, 1, "the tie is a question, not a write");
  const review = plan.review[0];
  assert.ok(review !== undefined);
  assert.ok(review.runnerUp !== null);
  const chosen = review.runnerUp.candidate;
  const rejected = review.top.candidate;

  const rowId = decideReview(h.ledger.db, review, chosen, { scope, now: NOW });
  assert.equal(getRescue(h.ledger.db, rowId)?.state, "approved");
  assert.equal(getRescue(h.ledger.db, rowId)?.providerTrackId, chosen.id);

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 1);
  assert.deepEqual(h.mock.landed(), [chosen.id], `only ${chosen.id}; ${rejected.id} was not chosen`);

  const recap = recapScope(h.ledger.db, scope);
  assert.equal(recap.written, 1);
  assert.equal(recap.skipped, 0, "the answered pair is no longer a skip");
  assertBalanced(recap);
});

test("a vetoed candidate can be admitted with show-anyway and written", async () => {
  const catalogue: Candidate[] = [
    { id: "trk-karaoke", title: "Creep (Karaoke Version)", artist: "Radiohead" },
    { id: "trk-original", title: "Creep", artist: "Radiohead" },
    { id: "trk-pressing", title: "Creep", artist: "Radiohead", album: "Pablo Honey" },
  ];
  // The real search would rank the karaoke pressing below its own filter; this
  // test is about the review admitting a candidate the matcher vetoed.
  const h = harness([], (query) => (query.shape <= 2 ? catalogue : []));
  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Creep", "Radiohead")],
    h.options({ scanId: "scan-1" }),
  );

  const review = plan.review[0];
  assert.ok(review !== undefined);
  const karaoke = review.eliminated.find((entry) => entry.veto === "karaoke");
  assert.ok(karaoke !== undefined, "the karaoke pressing is eliminated, not dropped");

  const rowId = decideReview(h.ledger.db, review, karaoke.candidate, { scope, now: NOW });
  assert.equal(getRescue(h.ledger.db, rowId)?.providerTrackId, "trk-karaoke");

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 1);
  assert.deepEqual(h.mock.landed(), ["trk-karaoke"]);
});

test("a review cannot write a candidate it did not surface", async () => {
  const h = harness([
    { id: "trk-top", title: "Twin", artist: "The Same" },
    { id: "trk-runner", title: "Twin", artist: "The Same", album: "Other Pressing" },
  ]);
  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Twin", "The Same")],
    h.options({ scanId: "scan-1" }),
  );
  const review = plan.review[0];
  assert.ok(review !== undefined);

  assert.throws(
    () =>
      decideReview(
        h.ledger.db,
        review,
        { id: "trk-elsewhere", title: "Twin", artist: "The Same" },
        { scope, now: NOW },
      ),
    UnknownReviewChoiceError,
  );
});

test("undoing a rejection lifts the tombstone, re-proposes the row, and re-plans", async () => {
  const h = harness([{ id: "trk-alpha", title: "Alpha", artist: "A" }]);
  const candidate = shot("Alpha", "A");

  await planSession(
    h.ledger.db,
    h.adapter,
    [candidate],
    h.options({ approve: false, scanId: "scan-1" }),
  );
  const row = listRescues(h.ledger.db, scope)[0];
  assert.ok(row !== undefined);
  rejectRescue(h.ledger.db, {
    artist: "A",
    title: "Alpha",
    now: NOW,
    provider: scope.provider,
    playlistRef: scope.playlistRef,
  });

  const rejected = await planSession(
    h.ledger.db,
    h.adapter,
    [candidate],
    h.options({ scanId: "scan-2" }),
  );
  assert.equal(rejected.skips[0]?.reason, "rejected");
  const skip = listSkips(h.ledger.db, "scan-2")[0];
  assert.ok(skip !== undefined);

  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "replan");
  assert.equal(tombstoneFor(h.ledger.db, contentKeyOf(skip), NOW), undefined);
  assert.equal(getRescue(h.ledger.db, row.id)?.state, "proposed");
  assert.equal(listSkips(h.ledger.db, "scan-2")[0]?.undoneAt, NOW);
  assert.equal(undoSkip(h.ledger.db, skip.id, NOW).action, "already_undone");

  const again = await planSession(
    h.ledger.db,
    h.adapter,
    [undo.candidate],
    h.options({ scanId: "scan-3" }),
  );
  assert.equal(again.accepted.length, 1, "the lifted rejection is a question again");
  await writeSession(h.ledger.db, h.adapter, again, h.options());
  assert.deepEqual(h.mock.landed(), ["trk-alpha"]);
});

test("undoing an owned skip re-plans that candidate and can write it", async () => {
  const h = harness([{ id: "trk-alpha", title: "Alpha", artist: "A" }]);
  const owned = { size: 1, has: () => true };

  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Alpha", "A")],
    h.options({ scanId: "scan-1", owned }),
  );
  assert.equal(plan.skips[0]?.reason, "already_owned");
  const skip = listSkips(h.ledger.db, "scan-1")[0];
  assert.ok(skip !== undefined);

  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "replan");
  assert.equal(listSkips(h.ledger.db, "scan-1")[0]?.undoneAt, NOW);
  assert.equal(recapScope(h.ledger.db, scope).skipped, 0, "the skip is reversed");

  const again = await planSession(
    h.ledger.db,
    h.adapter,
    [undo.candidate],
    h.options({ scanId: "scan-2" }),
  );
  assert.equal(again.accepted.length, 1, "without the owned index the track is searchable");
  await writeSession(h.ledger.db, h.adapter, again, h.options());
  assert.deepEqual(h.mock.landed(), ["trk-alpha"]);
});

test("undoing a duplicate re-plans it instead of dropping it", async () => {
  const h = harness([]);
  const owned = { size: 1, has: () => true };
  const candidates = [shot("Ghost", "Nobody"), shot("Ghost", "Nobody")];

  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    candidates,
    h.options({ scanId: "scan-1", owned }),
  );
  assert.deepEqual(
    plan.skips.map((skip) => skip.reason),
    ["already_owned", "duplicate"],
  );
  const skip = listSkips(h.ledger.db, "scan-1").find((entry) => entry.reason === "duplicate");
  assert.ok(skip !== undefined);

  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "replan");

  const again = await planSession(
    h.ledger.db,
    h.adapter,
    [undo.candidate],
    h.options({ scanId: "scan-2" }),
  );
  assert.equal(again.unresolved.length, 1, "the duplicate becomes a row of its own");
  assert.equal(listRescues(h.ledger.db, scope).length, 1);
});

test("undoing a review skip asks for a choice, and the decision closes the skip", async () => {
  const h = harness([
    { id: "trk-top", title: "Twin", artist: "The Same" },
    { id: "trk-runner", title: "Twin", artist: "The Same", album: "Other Pressing" },
  ]);
  const plan = await planSession(
    h.ledger.db,
    h.adapter,
    [shot("Twin", "The Same")],
    h.options({ scanId: "scan-1" }),
  );
  const review = plan.review[0];
  assert.ok(review !== undefined);
  const skip = listSkips(h.ledger.db, "scan-1")[0];
  assert.ok(skip !== undefined);

  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "choose");
  assert.equal(listSkips(h.ledger.db, "scan-1")[0]?.undoneAt, null, "a question is not answered");

  decideReview(h.ledger.db, review, review.top.candidate, { scope, now: NOW });
  assert.equal(listSkips(h.ledger.db, "scan-1")[0]?.undoneAt, NOW);
});

test("an already-handled skip is inspectable but not re-addable", async () => {
  const h = harness([{ id: "trk-alpha", title: "Alpha", artist: "A" }]);
  const candidate = shot("Alpha", "A");

  const first = await planSession(
    h.ledger.db,
    h.adapter,
    [candidate],
    h.options({ scanId: "scan-1" }),
  );
  await writeSession(h.ledger.db, h.adapter, first, h.options());

  const second = await planSession(
    h.ledger.db,
    h.adapter,
    [candidate],
    h.options({ scanId: "scan-2" }),
  );
  assert.equal(second.skips[0]?.reason, "already_handled");
  const skip = listSkips(h.ledger.db, "scan-2")[0];
  assert.ok(skip !== undefined);

  const undo = undoSkip(h.ledger.db, skip.id, NOW);
  assert.equal(undo.action, "inspect_only", "a playlist fact has no undo (D19)");
  assert.equal(listSkips(h.ledger.db, "scan-2")[0]?.undoneAt, null);

  h.advance(SETTLE_MS);
  const resumed = await resumeSession(h.ledger.db, h.adapter, h.options());
  assert.equal(resumed.report.written, 0);
  assert.equal(h.mock.landed().length, 1, "still exactly one write");
});
