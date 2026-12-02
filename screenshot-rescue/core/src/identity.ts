import { normaliseIsrc } from "./isrc.ts";
import { contentKey } from "./normalise.ts";

export interface RecordingFields {
  readonly title: string;
  readonly artist: string;
  readonly isrc?: string | null;
}

export interface RecordingIdentity {
  /** `ifnull(isrc, content_key)` — the ledger's unique identity. */
  readonly key: string;
  /** The canonical ISRC, or null. A malformed one is never an identity. */
  readonly isrc: string | null;
  /** `contentKey(artist, title)` — always present, because the ledger stores it. */
  readonly contentKey: string;
}

/**
 * The ledger's `ifnull(isrc, content_key)` rule, in exactly one place, so
 * SR-02 never re-derives it: the ledger writes `isrc` and `content_key` from
 * here and the unique index in `schema.ts` evaluates the same expression.
 *
 * A malformed ISRC never becomes an identity: it falls back to the content key.
 * Otherwise one bad provider value could create a row that nothing can match.
 *
 * A valid ISRC does not excuse an unusable title/artist: `content_key` is
 * `not null` in the ledger and the recap has to show a human-readable row, so
 * blank text throws `InvalidIdentityInputError` instead of yielding a key the
 * database cannot store. `identity.test.ts` pins that on purpose.
 */
export function recordingIdentity(fields: RecordingFields): RecordingIdentity {
  const isrc = fields.isrc === undefined || fields.isrc === null ? null : normaliseIsrc(fields.isrc);
  const textKey = contentKey(fields.title, fields.artist);
  return { key: isrc ?? textKey, isrc, contentKey: textKey };
}

/** The identity on its own — `recordingIdentity(fields).key`. */
export function recordingKey(fields: RecordingFields): string {
  return recordingIdentity(fields).key;
}
