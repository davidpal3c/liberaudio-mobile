import { test } from "node:test";
import assert from "node:assert/strict";

import type { Ledger, NewRescue, RescueRow } from "../src/ledger.ts";
import type { Candidate } from "../src/matcher.ts";
import type { LadderQuery } from "../src/query.ts";
import { resolve } from "../src/query.ts";
import { CorruptMatchEvidenceError, readMatchEvidence, saveMatchEvidence } from "../src/match-evidence.ts";
import { chargesFor, chargeAttempt, quotaUsed, refundAttempt } from "../src/quota.ts";
import type { LedgerErrorKind } from "../src/ledger.ts";
import {
  DEFAULT_MAX_TRANSIENT_ATTEMPTS,
  beginAttempt,
  confirmAttempt,
  failAttempt,
  listAttempts,
  recoverInFlight,
  reconcileWithRefunds,
  runQueue,
  writeOne,
  writeTimesFor,
  lastWriteAt,
  type Membership,
  type ProviderWriteResult,
  type QueueOptions,
  type RescueProvider,
  type WriteRequest,
} from "../src/queue.ts";
import { DEFAULT_SETTLE_MS } from "../src/reconcile.ts";
import { openMemoryLedger } from "../src/sqlite.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const DAY = 86_400_000;

const scope = { provider: "apple_music", playlistRef: "liberaudio" };

function clock(): { options: QueueOptions; advance: (ms?: number) => void } {
  let time = NOW;
  let sequence = 0;
  return {
    options: { now: () => time, newAttemptId: () => `attempt-${++sequence}` },
    advance: (ms = 1_000) => {
      time += ms;
    },
  };
}

function seed(ledger: Ledger, overrides: Partial<NewRescue> = {}): RescueRow {
  return ledger.insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    provider: "apple_music",
    playlistRef: "liberaudio",
    firstSeenAt: NOW - DAY,
    ...overrides,
  });
}

type Behaviour =
  | { mode: "ok" }
  | { mode: "throw-before" }
  | { mode: "throw-after" }
  | { mode: "fail"; kind: LedgerErrorKind; message?: string };

/** A provider that records what actually happened on its side of the wire. */
class FakeProvider implements RescueProvider {
  /** Provider calls that were attempted, including ones that died mid-flight. */
  readonly calls: string[] = [];
  /** Tracks the provider actually holds: the thing a duplicate would show up in. */
  readonly library = new Set<string>();
  readonly isrcToId = new Map<string, string>();
  behaviour: Behaviour = { mode: "ok" };
  private next = 1;

  async addToPlaylist(request: WriteRequest): Promise<ProviderWriteResult> {
    this.calls.push(request.title ?? "");
    if (this.behaviour.mode === "throw-before") throw new Error("network died before the call landed");
    if (this.behaviour.mode === "fail") {
      return { ok: false, kind: this.behaviour.kind, message: this.behaviour.message ?? "provider said no" };
    }

    const providerTrackId = `prov-${this.next++}`;
    this.library.add(providerTrackId);
    if (request.isrc !== null) this.isrcToId.set(request.isrc, providerTrackId);
    if (this.behaviour.mode === "throw-after") throw new Error("the response never arrived");
    return { ok: true, providerTrackId };
  }

  async membership(): Promise<Membership> {
    return {
      has: (providerTrackId) => this.library.has(providerTrackId),
      trackIdForIsrc: (isrc) => this.isrcToId.get(isrc) ?? null,
    };
  }
}

function rowCount(ledger: Ledger): number {
  const row = ledger.db.prepare("select count(*) as n from rescue").get() as { n: number };
  return Number(row.n);
}

test("§5.2 — a kill between call and commit, at three points, duplicates nothing and drops nothing", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();

  // A real row is created from a matched candidate, so it carries that id even
  // though nothing was written yet: that is what lets recovery prove absence.
  const diedBeforeCall = seed(ledger, { title: "Before", providerTrackId: "prov-before", state: "approved" });
  const diedAfterCall = seed(ledger, { title: "After", isrc: "USUM71300002", state: "approved" });
  const committedThenDied = seed(ledger, { title: "Committed", state: "approved" });

  // (a) the attempt is durable, the process dies before the provider call.
  beginAttempt(ledger.db, diedBeforeCall.id, options);

  // (b) the provider took it; the response never arrives.
  provider.behaviour = { mode: "throw-after" };
  await assert.rejects(() => writeOne(ledger.db, diedAfterCall.id, provider, options));
  provider.behaviour = { mode: "ok" };

  // (c) confirmed and charged, then the process dies before the next row.
  const third = await writeOne(ledger.db, committedThenDied.id, provider, options);
  assert.equal(third.kind, "written");

  assert.equal(ledger.getRescue(diedAfterCall.id)?.state, "writing", "the crash window is visible as in_flight");

  const recovery = await recoverInFlight(ledger.db, scope, provider, options);
  assert.deepEqual(recovery, { inFlight: 2, confirmed: 1, returnedToQueue: 1, blocked: 0 });

  const report = await runQueue(ledger.db, scope, provider, options);
  assert.equal(report.written, 1, "only the row whose call never landed is written again");
  assert.equal(report.skipped, 2, "confirmed rows are not rewritten");

  const rows = ledger.listRescues(scope);
  assert.equal(rows.length, 3, "no duplicate rows");
  assert.equal(rowCount(ledger), 3);
  assert.ok(rows.every((row) => row.state === "written"), "every candidate ends in a visible place");
  assert.ok(rows.every((row) => row.verifiedAt !== null), "written is proven, not claimed");
  assert.equal(new Set(rows.map((row) => row.providerTrackId)).size, 3, "three distinct provider tracks");
  assert.equal(provider.library.size, 3, "one add per candidate, never a duplicate");
  assert.equal(
    rows.filter((row) => row.state === "written").length +
      rows.filter((row) => row.state === "blocked").length +
      rows.filter((row) => row.state === "proposed" || row.state === "approved").length,
    3,
    "written + blocked + unresolved accounts for every candidate",
  );
});

test("§5.4 — a 204 that never arrives is confirmed from membership, with no second write", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();
  const row = seed(ledger, { title: "Lost Response", isrc: "USUM71300077", state: "approved" });

  provider.behaviour = { mode: "throw-after" };
  await assert.rejects(() => writeOne(ledger.db, row.id, provider, options));
  provider.behaviour = { mode: "ok" };

  const added = provider.library.size;
  const onFirstLaunch = await recoverInFlight(ledger.db, scope, provider, options);

  assert.deepEqual(onFirstLaunch, { inFlight: 1, confirmed: 1, returnedToQueue: 0, blocked: 0 });
  const after = ledger.getRescue(row.id);
  assert.equal(after?.state, "written");
  assert.ok(after?.verifiedAt !== null, "presence is a fact");
  assert.equal(after?.providerTrackId, "prov-1", "the ISRC mapped to the id the provider assigned");
  assert.equal(provider.library.size, added, "no second add");
  assert.equal(provider.calls.length, 1);
});

test("a crash window with no id and no ISRC is blocked, not retried into a duplicate", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();
  // No ISRC: nothing the adapter can map, and no provider id until a confirm.
  const row = seed(ledger, { title: "Unidentifiable", isrc: null, state: "approved" });

  provider.behaviour = { mode: "throw-after" };
  await assert.rejects(() => writeOne(ledger.db, row.id, provider, options));
  provider.behaviour = { mode: "ok" };
  assert.equal(provider.library.size, 1, "the provider took it; only the response was lost");

  const recovery = await recoverInFlight(ledger.db, scope, provider, options);
  assert.deepEqual(recovery, { inFlight: 1, confirmed: 0, returnedToQueue: 0, blocked: 1 });

  const after = ledger.getRescue(row.id);
  assert.equal(after?.state, "blocked", "surfaced where the recap can explain it");
  assert.equal(after?.errorKind, null, "no invented error kind");
  assert.match(after?.lastError ?? "", /could add it twice/);
  assert.equal(quotaUsed(ledger.db), 0, "an unresolved write is not charged");

  await runQueue(ledger.db, scope, provider, options);
  assert.equal(provider.calls.length, 1, "never a second add");
  assert.equal(provider.library.size, 1);
});

test("§5.9 — interrupting at 150 of 300 resumes exactly the missing 150 calls", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();

  const candidates = 300;
  const interruptedAt = 150;
  const rows: RescueRow[] = [];
  for (let index = 0; index < candidates; index += 1) {
    rows.push(seed(ledger, { title: `Song ${index}`, state: "approved" }));
  }

  for (let index = 0; index < interruptedAt; index += 1) {
    const row = rows[index];
    if (row === undefined) throw new Error("test fixture is short");
    const outcome = await writeOne(ledger.db, row.id, provider, options);
    assert.equal(outcome.kind, "written");
  }
  assert.equal(provider.calls.length, interruptedAt);

  const resumed = await runQueue(ledger.db, scope, provider, options);

  assert.equal(resumed.attempted, candidates - interruptedAt, "the resumed run touches only the missing rows");
  assert.equal(resumed.written, candidates - interruptedAt);
  assert.equal(resumed.skipped, interruptedAt);
  assert.equal(provider.calls.length, candidates, "300 candidates, 300 calls, none repeated");
  assert.equal(provider.library.size, candidates);
  assert.equal(quotaUsed(ledger.db), candidates);
});

test("§5.10 — a crash-retry charges once; a reconciled-away write refunds", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();

  // The call never landed: recover returns it to the queue, then it is written once.
  const retried = seed(ledger, { title: "Retried", providerTrackId: "prov-retried", state: "approved" });
  beginAttempt(ledger.db, retried.id, options);
  await recoverInFlight(ledger.db, scope, provider, options);
  assert.equal(quotaUsed(ledger.db), 0, "an abandoned attempt costs nothing");
  await runQueue(ledger.db, scope, provider, options);
  assert.equal(quotaUsed(ledger.db), 1, "one confirmed write, one charge");

  // A confirmed write that reconcile un-confirms is refunded, not deleted.
  const removed = seed(ledger, { title: "Removed By Hand", isrc: "USUM71300099", state: "approved" });
  const written = await writeOne(ledger.db, removed.id, provider, options);
  assert.equal(written.kind, "written");
  assert.equal(quotaUsed(ledger.db), 2);

  const before = quotaUsed(ledger.db);
  const stillPresent = ledger.getRescue(retried.id)?.providerTrackId ?? "";
  const { report, refunded } = reconcileWithRefunds(ledger.db, {
    ...scope,
    // The first row is still there; only the one taken out by hand is drift.
    members: new Set([stillPresent]),
    now: NOW + 2 * DEFAULT_SETTLE_MS,
    settleMs: 0,
  });

  const verdict = report.outcomes.find((outcome) => outcome.rowId === removed.id);
  assert.equal(verdict?.outcome, "user_removed");
  assert.equal(refunded, 1);
  assert.equal(quotaUsed(ledger.db), before - 1);
  assert.equal(ledger.getRescue(removed.id)?.quotaCharged, 0);

  const charges = chargesFor(ledger.db, removed.id);
  assert.equal(charges.length, 1, "the charge row stays, with a refund timestamp");
  assert.ok(charges[0]?.refundedAt !== null);
  assert.equal(refundAttempt(ledger.db, charges[0]?.attemptId ?? "", "again", NOW), false, "a refund is idempotent");

  // A refunded write is not charged twice: the next confirmation nets one live charge.
  assert.equal(chargeAttempt(ledger.db, "attempt-later", removed.id, NOW + MINUTE), true);
  assert.equal(quotaUsed(ledger.db), before, "refunded + recharged nets the same as before");
  assert.equal(chargesFor(ledger.db, removed.id).length, 2, "history is kept, never rewritten");
});

test("confirming one attempt twice charges once and never duplicates the attempt", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const row = seed(ledger, { title: "Double Confirm", state: "approved" });

  const attempt = beginAttempt(ledger.db, row.id, options);
  confirmAttempt(ledger.db, attempt.attemptId, "prov-9", options);
  confirmAttempt(ledger.db, attempt.attemptId, "prov-9", options);

  assert.equal(listAttempts(ledger.db, row.id).length, 1);
  assert.equal(quotaUsed(ledger.db), 1);
  assert.equal(chargesFor(ledger.db, row.id).length, 1);
  assert.equal(ledger.getRescue(row.id)?.quotaCharged, 1);
});

test("the write timestamp is persisted, and reconcile defers the read-back it enables", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();
  const row = seed(ledger, { title: "Fresh Write", state: "approved" });

  const outcome = await writeOne(ledger.db, row.id, provider, options);
  assert.equal(outcome.kind, "written");
  assert.equal(ledger.getRescue(row.id)?.writtenAt, NOW, "the enqueue time is on the row");

  const times = writeTimesFor(ledger.db, scope);
  assert.equal(times.get(row.id), NOW);
  assert.equal(lastWriteAt(ledger.db, scope), NOW);

  const { report } = reconcileWithRefunds(ledger.db, {
    ...scope,
    members: new Set<string>(),
    now: NOW + MINUTE,
    writeTimes: times,
    lastWriteAt: lastWriteAt(ledger.db, scope) ?? undefined,
  });

  assert.equal(report.outcomes[0]?.outcome, "too_recent", "a claim read back in flight is not drift");
  assert.equal(ledger.getRescue(row.id)?.state, "written");
});

test("typed failures put the row in the right place, and rate_limited costs no attempt", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();

  const rateLimited = seed(ledger, { title: "Busy", state: "approved" });
  const attempt = beginAttempt(ledger.db, rateLimited.id, options);
  failAttempt(ledger.db, attempt.attemptId, "rate_limited", "509", options);
  const afterRate = ledger.getRescue(rateLimited.id);
  assert.equal(afterRate?.state, "approved");
  assert.equal(afterRate?.attempts, 0, "a wait is not an attempt");
  assert.equal(afterRate?.errorKind, "rate_limited");

  const transient = seed(ledger, { title: "Flaky", state: "approved" });
  for (let index = 0; index < DEFAULT_MAX_TRANSIENT_ATTEMPTS; index += 1) {
    const transientAttempt = beginAttempt(ledger.db, transient.id, options);
    failAttempt(ledger.db, transientAttempt.attemptId, "transient", "timeout", options);
  }
  assert.equal(ledger.getRescue(transient.id)?.state, "failed", "bounded retries end visible, not forever");

  const auth = seed(ledger, { title: "Expired", state: "approved" });
  const authAttempt = beginAttempt(ledger.db, auth.id, options);
  failAttempt(ledger.db, authAttempt.attemptId, "auth_expired", "401", options);
  assert.equal(ledger.getRescue(auth.id)?.state, "blocked");

  const unavailable = seed(ledger, { title: "Region Locked", state: "approved" });
  const regionAttempt = beginAttempt(ledger.db, unavailable.id, options);
  failAttempt(ledger.db, regionAttempt.attemptId, "unavailable", "not in store", options);
  assert.equal(ledger.getRescue(unavailable.id)?.state, "failed");

  const stale = seed(ledger, { title: "Stale Match", state: "approved" });
  const staleAttempt = beginAttempt(ledger.db, stale.id, options);
  failAttempt(ledger.db, staleAttempt.attemptId, "not_found", "catalogue changed", options);
  assert.equal(ledger.getRescue(stale.id)?.state, "proposed", "the match is stale, not the row");
});

test("auth_expired pauses the batch instead of burning the rest of it", async () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const provider = new FakeProvider();
  seed(ledger, { title: "One", state: "approved" });
  seed(ledger, { title: "Two", state: "approved" });
  seed(ledger, { title: "Three", state: "approved" });

  provider.behaviour = { mode: "fail", kind: "auth_expired", message: "401" };
  const report = await runQueue(ledger.db, scope, provider, options);

  assert.equal(report.pausedForAuth, true);
  assert.equal(report.blocked, 1);
  assert.equal(report.attempted, 1, "the batch stops at the first revoked token");
  assert.equal(provider.calls.length, 1);
});

test("an unresolved row persists all four ladder attempts and its vetoed candidates", async () => {
  const ledger = openMemoryLedger();
  const row = seed(ledger, {
    artist: "Radiohead",
    title: "Creep",
    isrc: null,
    state: "proposed",
  });

  const search = (query: LadderQuery): Candidate[] =>
    query.shape === 1
      ? [{ id: "karaoke-1", title: "Creep (Karaoke Version)", artist: "Karaoke Hits" }]
      : [];

  const ladder = await resolve({ title: "Creep", artist: "Radiohead" }, search);
  assert.equal(ladder.decision.kind, "unresolved");
  if (ladder.decision.kind !== "unresolved") return;

  saveMatchEvidence(ledger.db, row.id, { attempts: ladder.attempts, eliminated: ladder.decision.eliminated });
  const stored = readMatchEvidence(ledger.db, row.id);

  assert.deepEqual(stored?.attempts, ladder.attempts, "every query is inspectable after a restart");
  assert.deepEqual(stored?.attempts.map((attempt) => attempt.query.shape), [1, 2, 3, 4]);
  assert.deepEqual(
    stored?.eliminated.map((entry) => [entry.candidate.id, entry.veto]),
    [["karaoke-1", "karaoke"]],
    "the vetoed candidate, not just a count",
  );
});

test("corrupt match evidence is refused rather than half-read", () => {
  const ledger = openMemoryLedger();
  const row = seed(ledger, { title: "Corrupt", state: "proposed" });

  assert.equal(readMatchEvidence(ledger.db, row.id), null, "a fresh row has no evidence");

  ledger.db
    .prepare("update rescue set match_attempts = ?, match_eliminated = ? where id = ?")
    .run("{not json", "[]", row.id);
  assert.throws(
    () => readMatchEvidence(ledger.db, row.id),
    (error: unknown) => error instanceof CorruptMatchEvidenceError && error.message.includes("does not parse"),
  );

  ledger.db
    .prepare("update rescue set match_attempts = ?, match_eliminated = null where id = ?")
    .run("[]", row.id);
  assert.throws(
    () => readMatchEvidence(ledger.db, row.id),
    (error: unknown) => error instanceof CorruptMatchEvidenceError && error.message.includes("no eliminated list"),
  );
});

test("an attempt is refused for a row that is already written or already in flight", () => {
  const ledger = openMemoryLedger();
  const { options } = clock();
  const row = seed(ledger, { title: "Write Once", state: "approved" });

  beginAttempt(ledger.db, row.id, options);
  assert.throws(() => beginAttempt(ledger.db, row.id, options), /in-flight attempt/);

  const attempt = listAttempts(ledger.db, row.id)[0];
  assert.ok(attempt);
  confirmAttempt(ledger.db, attempt.attemptId, "prov-1", options);
  assert.throws(() => beginAttempt(ledger.db, row.id, options), /refusing a second write/);
});
