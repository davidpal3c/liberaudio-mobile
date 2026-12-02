/**
 * ISRC parsing. An ISRC is the only identity that survives a provider change,
 * so a malformed value must be rejected, never repaired into something that
 * looks canonical. Canonical form: 12 characters, uppercase, no hyphens.
 *
 *   CC  XXX  YY  NNNNN
 *   country  registrant  year  designation
 */

export interface Isrc {
  readonly canonical: string;
  readonly country: string;
  readonly registrant: string;
  readonly year: string;
  readonly designation: string;
}

const ISRC_PATTERN = /^[A-Z]{2}[A-Z0-9]{3}[0-9]{2}[0-9]{5}$/;
const ISRC_PREFIX = /^isrc[\s:.-]*/i;

export function normaliseIsrc(raw: string): string | null {
  const candidate = raw.replace(ISRC_PREFIX, "").replace(/[\s-]/g, "").toUpperCase();
  return ISRC_PATTERN.test(candidate) ? candidate : null;
}

export function isValidIsrc(raw: string): boolean {
  return normaliseIsrc(raw) !== null;
}

export function parseIsrc(raw: string): Isrc | null {
  const canonical = normaliseIsrc(raw);
  if (canonical === null) return null;
  return {
    canonical,
    country: canonical.slice(0, 2),
    registrant: canonical.slice(2, 5),
    year: canonical.slice(5, 7),
    designation: canonical.slice(7),
  };
}
