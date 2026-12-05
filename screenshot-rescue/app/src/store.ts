/**
 * The shell's single store. No state library (D20): one module holds the open
 * ledger, the provider seam, the imported index and the batch in flight, and
 * `useApp` subscribes React to it. Every action a screen can take is one
 * exported function here, so the screens stay dumb and the core stays the only
 * place that decides anything.
 */

import { useSyncExternalStore } from "react";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import {
  APPLE_MUSIC,
  createAppleMusicAdapter,
  decideReview,
  describeLibraryImport,
  importLibrarySnapshot,
  listSkips,
  migrateLedger,
  planSession,
  recapScope,
  undoSkip,
  writeSession,
  type Candidate,
  type LedgerDatabase,
  type OwnedIndex,
  type Recap,
  type RecordedSkip,
  type RescuePlan,
  type ReviewMatch,
  type SessionOptions,
  type WriteSummary,
} from "screenshot-rescue-core";
import { MockAppleMusicTransport } from "screenshot-rescue-core/mock";

import { openLedgerDatabase } from "./ledger-db";
import { SAMPLE_CATALOGUE, sampleCandidates } from "./sample";
import { ensureAppTables, loadLibrarySnapshot, saveLibrarySnapshot } from "./storage";

/** D2: one accumulating playlist per provider. */
const SCOPE = { provider: APPLE_MUSIC, playlistRef: "liberaudio" } as const;

/**
 * The sample transport is the mock, which reports a landed track immediately.
 * The real provider propagates, and SR-07 is where that clock gets measured.
 */
const SETTLE_MS = 0;

export interface AppState {
  readonly ready: boolean;
  readonly busy: boolean;
  /** Tracks the imported snapshot indexes; 0 means no snapshot was imported. */
  readonly ownedCount: number;
  /** `describeLibraryImport`'s exact line, or null before an import. */
  readonly ownedLine: string | null;
  readonly plan: RescuePlan | null;
  readonly skips: readonly RecordedSkip[];
  readonly summary: WriteSummary | null;
  readonly recap: Recap | null;
  readonly message: string | null;
  readonly error: string | null;
}

let state: AppState = {
  ready: false,
  busy: false,
  ownedCount: 0,
  ownedLine: null,
  plan: null,
  skips: [],
  summary: null,
  recap: null,
  message: null,
  error: null,
};

const listeners = new Set<() => void>();

function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useApp(): AppState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

let db: LedgerDatabase | null = null;
let adapter: ReturnType<typeof createAppleMusicAdapter> | null = null;
let owned: OwnedIndex | null = null;
let started = false;
let scans = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nextScanId(): string {
  scans += 1;
  return `scan-${Date.now().toString(36)}-${scans}`;
}

function sessionOptions(scanId: string, useOwned = true): SessionOptions {
  const base: SessionOptions = {
    scope: SCOPE,
    scanId,
    now: () => Date.now(),
    // Core has no crypto: an attempt id only has to be unique on this device.
    newAttemptId: () => `attempt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    settleMs: SETTLE_MS,
  };
  return owned === null || !useOwned ? base : { ...base, owned };
}

function requireLedger(): {
  ledger: LedgerDatabase;
  provider: ReturnType<typeof createAppleMusicAdapter>;
} {
  if (db === null || adapter === null) throw new Error("The ledger is still opening.");
  return { ledger: db, provider: adapter };
}

/** Open the ledger and rebuild the owned index from the stored snapshot. */
export function start(): void {
  if (started) return;
  started = true;

  try {
    const ledger = openLedgerDatabase();
    // Core owns the DDL: the app opens the file, core brings it to the version
    // this build understands (and refuses an unknown one).
    migrateLedger(ledger);
    ensureAppTables(ledger);
    db = ledger;

    const mock = new MockAppleMusicTransport({
      catalogue: SAMPLE_CATALOGUE,
      propagationMs: 0,
      now: () => Date.now(),
    });
    adapter = createAppleMusicAdapter(mock);

    let ownedCount = 0;
    let ownedLine: string | null = null;
    let error: string | null = null;

    const stored = loadLibrarySnapshot(ledger);
    if (stored !== null) {
      try {
        const imported = importLibrarySnapshot(stored);
        owned = imported.index;
        ownedCount = imported.summary.trackCount;
        ownedLine = describeLibraryImport(imported.summary);
      } catch (bad) {
        error = `The saved library snapshot can no longer be read (${messageOf(bad)}). Import library.json again.`;
      }
    }

    set({ ready: true, ownedCount, ownedLine, error, recap: recapScope(ledger, SCOPE) });
  } catch (error) {
    set({ ready: false, error: messageOf(error) });
  }
}

/**
 * Import one `library.json`. The picker copies it to the cache first, so the
 * file the app reads is a snapshot of a snapshot and never the user's original.
 */
export async function importLibrary(): Promise<void> {
  const { ledger } = requireLedger();
  set({ busy: true, error: null, message: null });

  try {
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/json", "text/plain", "application/octet-stream"],
      // Not copied to the cache: expo-file-system will only touch paths inside
      // the experience's sandbox, and the picker's copy lands in the host app's
      // cache — outside it — so `File.text()` there is refused. The content://
      // URI is read once, immediately, under the grant the picker just gave us.
      copyToCacheDirectory: false,
    });
    if (picked.canceled) {
      set({ busy: false });
      return;
    }

    const asset = picked.assets[0];
    if (asset === undefined) {
      set({ busy: false, message: "The picker returned no file." });
      return;
    }

    const text = await new File(asset.uri).text();
    const imported = importLibrarySnapshot(text);
    saveLibrarySnapshot(ledger, text);
    owned = imported.index;

    const line = describeLibraryImport(imported.summary);
    set({
      busy: false,
      ownedCount: imported.summary.trackCount,
      ownedLine: line,
      message: line,
      error: null,
    });
  } catch (error) {
    set({ busy: false, error: messageOf(error) });
  }
}

/** Run the sample batch through the real plan step. */
export async function runSampleBatch(): Promise<boolean> {
  const { ledger, provider } = requireLedger();
  const scanId = nextScanId();
  set({ busy: true, error: null, message: null });

  try {
    const plan = await planSession(ledger, provider, sampleCandidates(), sessionOptions(scanId));
    set({
      plan,
      skips: listSkips(ledger, scanId),
      summary: null,
      recap: recapScope(ledger, SCOPE),
      busy: false,
    });
    return true;
  } catch (error) {
    set({ busy: false, error: messageOf(error) });
    return false;
  }
}

/** Persist one review choice; the row it creates is approved for the write. */
export function choose(review: ReviewMatch, candidate: Candidate): void {
  const { ledger } = requireLedger();
  const plan = state.plan;
  if (plan === null) return;

  try {
    const rowId = decideReview(ledger, review, candidate, { scope: SCOPE, now: Date.now() });
    set({
      plan: {
        ...plan,
        review: plan.review.filter((entry) => entry.candidateId !== review.candidateId),
        approved: [...plan.approved, rowId],
      },
      skips: plan.scanId === null ? state.skips : listSkips(ledger, plan.scanId),
      recap: recapScope(ledger, SCOPE),
      message: `Chose “${candidate.title}” — it is added when you write the batch.`,
      error: null,
    });
  } catch (error) {
    set({ error: messageOf(error) });
  }
}

/** Reverse one refusal (D19) and, where core asks for it, re-plan that candidate. */
export async function undo(skipId: number): Promise<void> {
  const { ledger, provider } = requireLedger();

  try {
    const result = undoSkip(ledger, skipId, Date.now());
    if (result.action === "already_undone") {
      set({ message: "That skip was already undone." });
      return;
    }
    if (result.action === "inspect_only") {
      set({ message: "Already in your playlist — it is not re-added (D19)." });
      return;
    }
    if (result.action === "choose") {
      set({ message: "That pair waits on your choice, not on a re-plan." });
      return;
    }

    const scanId = nextScanId();
    // Undoing an `already_owned` skip is the user overruling the snapshot, so
    // the re-plan must not consult it: with the index in hand the same skip
    // would come straight back and the undo would look like a no-op.
    const plan = await planSession(
      ledger,
      provider,
      [result.candidate],
      sessionOptions(scanId, result.skip.reason !== "already_owned"),
    );
    set({
      plan,
      skips: listSkips(ledger, scanId),
      summary: null,
      recap: recapScope(ledger, SCOPE),
      message: `Re-planned “${result.candidate.title}”.`,
      error: null,
    });
  } catch (error) {
    set({ error: messageOf(error) });
  }
}

/** Write the batch's approved rows, then reconcile and recount. */
export async function writeBatch(): Promise<boolean> {
  const { ledger, provider } = requireLedger();
  const plan = state.plan;
  if (plan === null) return false;

  set({ busy: true, error: null, message: null });
  try {
    const summary = await writeSession(ledger, provider, plan, sessionOptions(plan.scanId ?? nextScanId()));
    set({
      summary,
      recap: summary.recap,
      busy: false,
      // The batch is spent: a second Write must not re-approve what it wrote.
      plan: { ...plan, approved: [] },
      message: `${summary.report.written} added to the LiberAudio playlist.`,
      error: null,
    });
    return true;
  } catch (error) {
    set({ busy: false, error: messageOf(error) });
    return false;
  }
}
