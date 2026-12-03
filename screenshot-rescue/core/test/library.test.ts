import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  MalformedLibrarySnapshotError,
  UnsupportedLibrarySchemaVersionError,
  buildOwnedIndex,
  describeLibraryImport,
  importLibrarySnapshot,
  parseLibrarySnapshot,
} from "../src/library.ts";

const fixture = readFileSync(new URL("./fixtures/library.json", import.meta.url), "utf8");

test("SR-08 — importing the fixture reports the real count and snapshot date", () => {
  const imported = importLibrarySnapshot(fixture);

  assert.equal(imported.summary.trackCount, 3);
  assert.equal(imported.summary.isrcCount, 2, "one fixture track deliberately has no ISRC");
  assert.equal(imported.summary.snapshotAt, "2026-12-01T04:57:59.985Z");
  assert.equal(imported.index.size, 3);
  assert.equal(
    describeLibraryImport(imported.summary),
    "indexed 3 tracks, snapshot of 1 Dec 2026",
    "the Settings confirmation is the same number the index answers on",
  );
});

test("SR-08 — a track is owned by ISRC even when the spelling is not readable", () => {
  const { index } = importLibrarySnapshot(fixture);

  assert.equal(
    index.has({ artist: "Unknown Artist", title: "Unknown Title", isrc: "usqx91300839" }),
    true,
    "a lower-case ISRC is the same recording",
  );
  assert.equal(index.has({ artist: "Unknown Artist", title: "Unknown Title", isrc: null }), false);
});

test("SR-08 — an ISRC-less track is owned by its spelling (D18)", () => {
  const { index } = importLibrarySnapshot(fixture);

  assert.equal(index.has({ artist: "Radiohead", title: "Creep", isrc: null }), true);
  assert.equal(
    index.has({ artist: "daft punk", title: "Get Lucky (Remastered 2011)", isrc: null }),
    true,
    "normalisation, not OCR noise, decides the content key",
  );
});

test("SR-08 — a recording the snapshot does not contain is not owned", () => {
  const { index } = importLibrarySnapshot(fixture);

  assert.equal(index.has({ artist: "Blur", title: "Song 2", isrc: null }), false);
  assert.equal(index.has({ artist: "Daft Punk", title: "One More Time", isrc: null }), false);
});

test("SR-08 — a schemaVersion this build does not read is refused, with the version in the message", () => {
  assert.throws(
    () => parseLibrarySnapshot(JSON.stringify({ schemaVersion: 2, tracks: [] })),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedLibrarySchemaVersionError);
      assert.match(error.message, /schemaVersion 2/);
      assert.match(error.message, /schemaVersion 1/);
      return true;
    },
  );

  assert.throws(
    () => parseLibrarySnapshot(JSON.stringify({ tracks: [] })),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedLibrarySchemaVersionError);
      assert.match(error.message, /no schemaVersion/);
      return true;
    },
  );
});

test("SR-08 — malformed input never yields a partial index", () => {
  const badTrack = {
    schemaVersion: 1,
    tracks: [
      {
        id: "t001",
        isrc: "USQX91300839",
        title: "Get Lucky",
        artists: [{ id: "a-daft", name: "Daft Punk" }],
      },
      { id: "t002", isrc: "USUM71703861", title: "   ", artists: [{ id: "a-m83", name: "M83" }] },
    ],
  };

  assert.throws(
    () => importLibrarySnapshot(JSON.stringify(badTrack)),
    (error: unknown) => {
      assert.ok(error instanceof MalformedLibrarySnapshotError);
      assert.match(error.message, /track 1/, "the message names the track that failed");
      return true;
    },
    "one unusable track fails the import rather than shrinking the index",
  );

  assert.throws(
    () => parseLibrarySnapshot("not json"),
    (error: unknown) => error instanceof MalformedLibrarySnapshotError,
  );

  assert.throws(
    () => parseLibrarySnapshot(JSON.stringify({ schemaVersion: 1, tracks: {} })),
    (error: unknown) => error instanceof MalformedLibrarySnapshotError,
  );
});

test("SR-08 — an empty import owns nothing, so the pipeline is unchanged", () => {
  const empty = importLibrarySnapshot(JSON.stringify({ schemaVersion: 1, takenAt: null, tracks: [] }));

  assert.equal(empty.index.size, 0);
  assert.equal(empty.index.has({ artist: "Daft Punk", title: "Get Lucky", isrc: null }), false);
  assert.equal(describeLibraryImport(empty.summary), "indexed 0 tracks");
});

test("SR-08 — the fixture is shaped like the producer, not like a hand-made stub", () => {
  const parsed = parseLibrarySnapshot(fixture);
  const first = parsed.tracks[0];

  assert.equal(parsed.takenAt, "2026-12-01T04:57:59.985Z", "liber-lib emits takenAt");
  assert.deepEqual(first?.artists, ["Daft Punk", "Pharrell Williams", "Nile Rodgers"]);
  assert.equal(first?.albumName, "Random Access Memories");
  assert.equal(first?.durationMs, 369000);
  assert.equal(buildOwnedIndex(parsed).size, 3);
});
