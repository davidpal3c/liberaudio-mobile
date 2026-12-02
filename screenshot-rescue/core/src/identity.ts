import { normaliseIsrc } from "./isrc.ts";
import { contentKey } from "./normalise.ts";

export interface RecordingFields {
  readonly title: string;
  readonly artist: string;
  readonly isrc?: string | null;
}

/**
 * The ledger's `ifnull(isrc, content_key)` rule, in exactly one place, so
 * SR-02 never re-derives it.
 *
 * A malformed ISRC never becomes an identity: it falls back to the content key.
 * Otherwise one bad provider value could create a row that nothing can match.
 */
export function recordingKey(fields: RecordingFields): string {
  const isrc = fields.isrc === undefined || fields.isrc === null ? null : normaliseIsrc(fields.isrc);
  return isrc ?? contentKey(fields.title, fields.artist);
}
