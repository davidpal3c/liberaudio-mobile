import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { AliasConflictError, createAliasIndex } from "../src/aliases.ts";
import { createLedger, createSqliteAliasStore } from "../src/ledger.ts";
import { contentKey } from "../src/normalise.ts";
import { LEDGER_SCHEMA_VERSION, type LedgerDatabase } from "../src/schema.ts";
import { openMemoryLedger } from "../src/sqlite.ts";

test("a row round-trips every state field", () => {
  const ledger = openMemoryLedger();

  const written = ledger.insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    isrc: "US-UM7-13-00001",
    album: "Random Access Memories",
    durationMs: 369000,
    provider: "apple_music",
    providerTrackId: "1440833098",
    playlistRef: "pl.rescue",
    state: "written",
    firstSeenAt: 1_700_000_000,
    lastSeenAt: 1_700_000_900,
    timesSeen: 3,
    verifiedAt: null,
    attempts: 2,
    lastError: "509 bandwidth",
    errorKind: "rate_limited",
    quotaCharged: 1,
  });

  assert.deepEqual(written, {
    id: 1,
    contentKey: "daft punk|get lucky",
    isrc: "USUM71300001",
    artist: "Daft Punk",
    title: "Get Lucky",
    album: "Random Access Memories",
    durationMs: 369000,
    firstSeenAt: 1_700_000_000,
    lastSeenAt: 1_700_000_900,
    timesSeen: 3,
    provider: "apple_music",
    providerTrackId: "1440833098",
    playlistRef: "pl.rescue",
    state: "written",
    verifiedAt: null,
    writtenAt: null,
    attempts: 2,
    lastError: "509 bandwidth",
    errorKind: "rate_limited",
    quotaCharged: 1,
  });

  assert.deepEqual(ledger.getRescue(1), written, "a read must return what the write stored");
});

test("a claim and a fact are different rows of the same shape", () => {
  const ledger = openMemoryLedger();
  const base = {
    artist: "Radiohead",
    title: "Creep",
    provider: "apple_music",
    firstSeenAt: 10,
    state: "written" as const,
  };

  const claim = ledger.insertRescue({ ...base, playlistRef: "claim" });
  const fact = ledger.insertRescue({ ...base, playlistRef: "fact", verifiedAt: 1_700_000_500 });

  assert.equal(claim.verifiedAt, null, "state=written with no timestamp is a claim");
  assert.equal(fact.verifiedAt, 1_700_000_500, "a timestamp makes it a fact");
  assert.equal(ledger.getRescue(fact.id)?.verifiedAt, 1_700_000_500);
});

test("null and empty playlist refs are the same scope, a named playlist is not", () => {
  const ledger = openMemoryLedger();
  const row = {
    artist: "Daft Punk",
    title: "Aerodynamic",
    provider: "apple_music",
    firstSeenAt: 1,
  };

  ledger.insertRescue(row);
  assert.throws(() => ledger.insertRescue(row), "the unique index must refuse an exact duplicate");
  assert.throws(
    () => ledger.insertRescue({ ...row, playlistRef: "" }),
    "'' and null are one scope, per ifnull(playlist_ref, '')",
  );

  const other = ledger.insertRescue({ ...row, playlistRef: "road trip" });
  assert.equal(other.playlistRef, "road trip");
  assert.equal(ledger.findRescue({ ...row, playlistRef: "road trip" })?.id, other.id);
});

test("the ledger's identity is recordingIdentity, not a second copy of the rule", () => {
  const ledger = openMemoryLedger();

  const withIsrc = ledger.insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    isrc: "US-UM7-13-00001",
    provider: "apple_music",
    firstSeenAt: 1,
  });

  // A noisy spelling of the same ISRC and title finds the row.
  assert.equal(
    ledger.findRescue({
      artist: "daft punk",
      title: "Get Lucky (feat. Pharrell Williams)",
      isrc: "us um7 13 00001",
      provider: "apple_music",
    })?.id,
    withIsrc.id,
  );

  const withoutIsrc = ledger.insertRescue({
    artist: "Radiohead",
    title: "Creep",
    provider: "apple_music",
    firstSeenAt: 1,
  });
  assert.equal(
    ledger.findRescue({ artist: "Radiohead", title: "Creep - Remastered", provider: "apple_music" })?.id,
    withoutIsrc.id,
  );

  // A malformed ISRC never becomes an identity: it falls back to the text key.
  const malformed = ledger.insertRescue({
    artist: "Daft Punk",
    title: "One More Time",
    isrc: "not-an-isrc",
    provider: "apple_music",
    firstSeenAt: 1,
  });
  assert.equal(malformed.isrc, null);
  assert.equal(malformed.contentKey, contentKey("One More Time", "Daft Punk"));
  assert.equal(
    ledger.findRescue({ artist: "Daft Punk", title: "One More Time", isrc: "also-bad", provider: "apple_music" })
      ?.id,
    malformed.id,
  );
});

test("an alias points at one recording and can never be reassigned", () => {
  const ledger = openMemoryLedger();
  const first = ledger.insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    provider: "apple_music",
    firstSeenAt: 1,
  });
  const second = ledger.insertRescue({
    artist: "Daft Punk",
    title: "Aerodynamic",
    provider: "apple_music",
    firstSeenAt: 1,
  });

  const index = createAliasIndex(ledger.aliases);
  index.link(first.id, { kind: "isrc", isrc: "US-UM7-13-00001" });
  assert.equal(index.resolve({ kind: "isrc", isrc: "usum71300001" }), first.id);

  // Idempotent for the same recording.
  index.link(first.id, { kind: "isrc", isrc: "USUM71300001" });
  assert.equal(index.resolve({ kind: "isrc", isrc: "USUM71300001" }), first.id);

  assert.throws(
    () => index.link(second.id, { kind: "isrc", isrc: "USUM71300001" }),
    (error: unknown) =>
      error instanceof AliasConflictError && error.existingId === first.id && error.incomingId === second.id,
  );
  assert.equal(index.resolve({ kind: "isrc", isrc: "USUM71300001" }), first.id, "the first owner wins");
});

test("aliases survive reopening the same database", () => {
  const db = new DatabaseSync(":memory:") as unknown as LedgerDatabase;
  const first = createLedger(db).insertRescue({
    artist: "Daft Punk",
    title: "Get Lucky",
    provider: "apple_music",
    firstSeenAt: 1,
  });
  createSqliteAliasStore(db).put("isrc", "USUM71300001", first.id);

  // A second handle on the same connection sees the stored alias.
  const reopened = createLedger(db);
  assert.equal(reopened.aliases.get("isrc", "USUM71300001"), first.id);
  assert.equal(reopened.schemaVersion, LEDGER_SCHEMA_VERSION);
});
