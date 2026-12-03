/**
 * The `liber-lib` import (DESIGN_REVIEW_v2 §6 U2; roadmap SR-08).
 *
 * One file, one direction, read-only, optional at runtime. This module owns the
 * validation and the index; it does **not** own the file picker or the sandbox
 * copy, because the core is pure TypeScript (contract 7) and runs without a
 * simulator. The app layer reads a picked file and hands the text in here.
 *
 * Two properties are load-bearing:
 *
 *   1. **The index is a prior, never a filter.** A caller that never imports
 *      gets exactly the pipeline it had before: no index, no skips.
 *   2. **Ownership matches on the ISRC *or* the spelling** (D18). OCR rarely
 *      reads an ISRC, so an index keyed on ISRC alone would only help perfect
 *      scans — the case where it is least needed.
 *
 * A snapshot that does not parse fails **whole**, with the offending track in
 * the message. Shrinking the index instead would under-report ownership and
 * cause the duplicate adds this item exists to prevent (contract 1).
 */

import { recordingIdentity } from "./identity.ts";
import { contentKey, InvalidIdentityInputError } from "./normalise.ts";
import type { OwnedIndex } from "./session.ts";

export const LIBRARY_SCHEMA_VERSION = 1;
export const SUPPORTED_LIBRARY_SCHEMA_VERSIONS: readonly number[] = [LIBRARY_SCHEMA_VERSION];

/** A `schemaVersion` this build does not read. Readable, never a crash. */
export class UnsupportedLibrarySchemaVersionError extends Error {
  readonly found: unknown;

  constructor(found: unknown) {
    super(
      found === undefined
        ? `This library.json has no schemaVersion; this build reads schemaVersion ${LIBRARY_SCHEMA_VERSION}. Pull a fresh snapshot with liber-lib.`
        : `This library.json has schemaVersion ${String(found)}; this build reads schemaVersion ${LIBRARY_SCHEMA_VERSION}. Pull a fresh snapshot with liber-lib.`,
    );
    this.name = "UnsupportedLibrarySchemaVersionError";
    this.found = found;
  }
}

/** The file is shaped in a way this build cannot import. */
export class MalformedLibrarySnapshotError extends Error {
  constructor(detail: string) {
    super(`This library.json cannot be imported: ${detail}`);
    this.name = "MalformedLibrarySnapshotError";
  }
}

/** One track, reduced to what an ownership check needs. */
export interface LibraryTrack {
  readonly id: string;
  /** Canonical ISRC, or null — the producer emits null for local files. */
  readonly isrc: string | null;
  readonly title: string;
  /** Every credit on the track, in the producer's order. */
  readonly artists: readonly string[];
  readonly albumName: string | null;
  readonly durationMs: number | null;
}

export interface LibrarySnapshot {
  readonly schemaVersion: typeof LIBRARY_SCHEMA_VERSION;
  /** When the pull ran; null when the file carries no date. */
  readonly takenAt: string | null;
  readonly tracks: readonly LibraryTrack[];
}

/** What the Settings toast needs once an import succeeds. */
export interface LibraryImportSummary {
  readonly trackCount: number;
  /** Tracks with a usable ISRC — the rest are matched by spelling only. */
  readonly isrcCount: number;
  readonly snapshotAt: string | null;
}

export interface ImportedLibrary {
  readonly snapshot: LibrarySnapshot;
  readonly index: OwnedIndex;
  readonly summary: LibraryImportSummary;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (!isObject(value)) throw new MalformedLibrarySnapshotError(`${what} is not an object`);
  return value;
}

/**
 * The producer emits `artists: [{ id, name }]`. Only that shape is accepted:
 * accepting a second one would hide a real producer change instead of failing
 * on it, and the fixture proves the shape the export actually writes.
 */
function readArtists(value: unknown, index: number): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MalformedLibrarySnapshotError(`track ${index} has no artists`);
  }
  const names: string[] = [];
  for (const entry of value) {
    if (!isObject(entry) || typeof entry["name"] !== "string") {
      throw new MalformedLibrarySnapshotError(`track ${index} has an artist that is not { id, name }`);
    }
    const name = entry["name"].trim();
    if (name === "") throw new MalformedLibrarySnapshotError(`track ${index} has an artist with an empty name`);
    names.push(name);
  }
  return names;
}

function readTrack(value: unknown, index: number): LibraryTrack {
  const track = asObject(value, `track ${index}`);

  const title = track["title"];
  if (typeof title !== "string" || title.trim() === "") {
    throw new MalformedLibrarySnapshotError(`track ${index} has no title`);
  }

  const artists = readArtists(track["artists"], index);

  const rawIsrc = track["isrc"];
  if (rawIsrc !== undefined && rawIsrc !== null && typeof rawIsrc !== "string") {
    throw new MalformedLibrarySnapshotError(`track ${index} has an isrc that is not text`);
  }
  const isrc = rawIsrc === undefined || rawIsrc === null ? null : rawIsrc;

  let canonicalIsrc: string | null;
  try {
    canonicalIsrc = recordingIdentity({ title, artist: artists[0] ?? "", isrc }).isrc;
  } catch (error) {
    if (error instanceof InvalidIdentityInputError) {
      throw new MalformedLibrarySnapshotError(`track ${index} has a title or artist that is empty after normalisation`);
    }
    throw error;
  }

  const album = track["album"];
  const albumName = isObject(album) && typeof album["name"] === "string" ? album["name"] : null;
  const rawDuration = track["durationMs"];
  const durationMs = typeof rawDuration === "number" && Number.isFinite(rawDuration) ? rawDuration : null;
  const id = typeof track["id"] === "string" && track["id"] !== "" ? track["id"] : `track ${index}`;

  return { id, isrc: canonicalIsrc, title, artists, albumName, durationMs };
}

/**
 * Parse and validate a `library.json` string. Pure: no file system, no fetch.
 * An unknown `schemaVersion` is refused before any track is looked at, so the
 * message is about the version rather than about a shape from another schema.
 */
export function parseLibrarySnapshot(text: string): LibrarySnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MalformedLibrarySnapshotError("the file is not valid JSON");
  }

  const root = asObject(parsed, "the top level");
  const version = root["schemaVersion"];
  if (version !== LIBRARY_SCHEMA_VERSION) throw new UnsupportedLibrarySchemaVersionError(version);

  const rawTracks = root["tracks"];
  if (!Array.isArray(rawTracks)) {
    throw new MalformedLibrarySnapshotError("tracks is missing or not an array");
  }
  const tracks = rawTracks.map((entry, index) => readTrack(entry, index));

  const takenAt = root["takenAt"];
  return {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    takenAt: typeof takenAt === "string" && takenAt !== "" ? takenAt : null,
    tracks,
  };
}

/**
 * The index the session consumes. `has()` is D18: an ISRC hit wins, and a
 * spelling hit (the content key) still counts, because the OCR text that
 * reaches the matcher usually has no ISRC at all.
 *
 * A track is indexed under each credit on it, plus the comma-joined credit, so
 * "Get Lucky" is owned whether the screenshot read "Daft Punk" or the full
 * line. All of them name the same recording; this widens the spelling match,
 * it does not invent a new one.
 */
export function buildOwnedIndex(snapshot: LibrarySnapshot): OwnedIndex {
  const isrcs = new Set<string>();
  const contentKeys = new Set<string>();

  snapshot.tracks.forEach((track, index) => {
    if (track.isrc !== null) isrcs.add(track.isrc);

    const credits = new Set(track.artists);
    if (track.artists.length > 1) credits.add(track.artists.join(", "));

    for (const artist of credits) {
      try {
        contentKeys.add(contentKey(track.title, artist));
      } catch (error) {
        if (error instanceof InvalidIdentityInputError) {
          throw new MalformedLibrarySnapshotError(`track ${index} (${track.id}) has a title or artist that is empty after normalisation`);
        }
        throw error;
      }
    }
  });

  return {
    size: snapshot.tracks.length,
    has: (fields) => {
      const identity = recordingIdentity({ title: fields.title, artist: fields.artist, isrc: fields.isrc });
      if (identity.isrc !== null && isrcs.has(identity.isrc)) return true;
      return contentKeys.has(identity.contentKey);
    },
  };
}

/** Parse, validate and index in one step — what the Settings action calls. */
export function importLibrarySnapshot(text: string): ImportedLibrary {
  const snapshot = parseLibrarySnapshot(text);
  return {
    snapshot,
    index: buildOwnedIndex(snapshot),
    summary: {
      trackCount: snapshot.tracks.length,
      isrcCount: snapshot.tracks.filter((track) => track.isrc !== null).length,
      snapshotAt: snapshot.takenAt,
    },
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * The Settings confirmation line: "indexed 4,182 tracks, snapshot of 1 Dec
 * 2026". Dates render in UTC so the same snapshot reads the same on every
 * device. A missing date shortens the line rather than guessing one.
 */
export function describeLibraryImport(summary: LibraryImportSummary): string {
  const tracks = `${summary.trackCount} ${summary.trackCount === 1 ? "track" : "tracks"}`;
  if (summary.snapshotAt === null) return `indexed ${tracks}`;

  const at = new Date(summary.snapshotAt);
  if (Number.isNaN(at.getTime())) return `indexed ${tracks}`;

  return `indexed ${tracks}, snapshot of ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ""} ${at.getUTCFullYear()}`;
}
