/**
 * Alias resolution: extra ways to recognise one recording (review §4).
 *
 * The store is injected so SR-02 can put SQLite behind it without this module
 * knowing what a database is. The index's job is normalisation and conflict
 * policy: an alias that already points at one recording can never be silently
 * reassigned to another (R1: identity is promoted, never replaced).
 */

import { normaliseIsrc } from "./isrc.ts";
import { contentKey } from "./normalise.ts";

export type AliasKind = "isrc" | "provider_id" | "title_variant" | "ocr_fingerprint";
export type RecordingId = number;

export type AliasInput =
  | { readonly kind: "isrc"; readonly isrc: string }
  | { readonly kind: "provider_id"; readonly provider: string; readonly providerTrackId: string }
  | { readonly kind: "title_variant"; readonly title: string; readonly artist: string }
  | { readonly kind: "ocr_fingerprint"; readonly fingerprint: string };

export interface AliasStore {
  /** Insert-or-confirm; must throw `AliasConflictError` if the alias already points elsewhere. */
  put(kind: AliasKind, value: string, rescueId: RecordingId): void;
  get(kind: AliasKind, value: string): RecordingId | undefined;
}

export interface AliasIndex {
  link(rescueId: RecordingId, alias: AliasInput): void;
  resolve(alias: AliasInput): RecordingId | undefined;
  resolveTitleVariant(title: string, artist: string): RecordingId | undefined;
  resolveAny(aliases: readonly AliasInput[]): RecordingId | undefined;
}

export class InvalidAliasError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAliasError";
  }
}

export class AliasConflictError extends Error {
  readonly kind: AliasKind;
  readonly value: string;
  readonly existingId: RecordingId;
  readonly incomingId: RecordingId;

  constructor(kind: AliasKind, value: string, existingId: RecordingId, incomingId: RecordingId) {
    super(`Alias ${kind}:"${value}" already belongs to recording ${existingId}, not ${incomingId}`);
    this.name = "AliasConflictError";
    this.kind = kind;
    this.value = value;
    this.existingId = existingId;
    this.incomingId = incomingId;
  }
}

interface AliasValue {
  kind: AliasKind;
  value: string;
}

function aliasValue(alias: AliasInput): AliasValue {
  switch (alias.kind) {
    case "isrc": {
      const canonical = normaliseIsrc(alias.isrc);
      if (canonical === null) throw new InvalidAliasError(`"${alias.isrc}" is not a valid ISRC`);
      return { kind: "isrc", value: canonical };
    }
    case "provider_id": {
      const provider = alias.provider.trim().toLowerCase();
      const providerTrackId = alias.providerTrackId.trim();
      if (provider === "") throw new InvalidAliasError("provider is required");
      if (providerTrackId === "") throw new InvalidAliasError("providerTrackId is required");
      return { kind: "provider_id", value: `${provider}:${providerTrackId}` };
    }
    case "title_variant":
      return { kind: "title_variant", value: contentKey(alias.title, alias.artist) };
    case "ocr_fingerprint": {
      const fingerprint = alias.fingerprint.trim();
      if (fingerprint === "") throw new InvalidAliasError("fingerprint is required");
      return { kind: "ocr_fingerprint", value: fingerprint };
    }
    default: {
      const unreachable: never = alias;
      throw new InvalidAliasError(`Unsupported alias: ${JSON.stringify(unreachable)}`);
    }
  }
}

export function createAliasIndex(store: AliasStore): AliasIndex {
  const link: AliasIndex["link"] = (rescueId, alias) => {
    if (!Number.isInteger(rescueId) || rescueId <= 0) {
      throw new InvalidAliasError("rescueId must be a positive integer");
    }
    const resolved = aliasValue(alias);
    store.put(resolved.kind, resolved.value, rescueId);
  };

  const resolve: AliasIndex["resolve"] = (alias) => {
    const resolved = aliasValue(alias);
    return store.get(resolved.kind, resolved.value);
  };

  const resolveAny: AliasIndex["resolveAny"] = (aliases) => {
    for (const alias of aliases) {
      const hit = resolve(alias);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  return {
    link,
    resolve,
    resolveTitleVariant: (title, artist) => store.get("title_variant", contentKey(title, artist)),
    resolveAny,
  };
}

export function createMemoryAliasStore(): AliasStore {
  const entries = new Map<string, RecordingId>();
  const keyOf = (kind: AliasKind, value: string): string => `${kind}\u0000${value}`;

  return {
    put(kind, value, rescueId) {
      const key = keyOf(kind, value);
      const existing = entries.get(key);
      if (existing !== undefined && existing !== rescueId) {
        throw new AliasConflictError(kind, value, existing, rescueId);
      }
      entries.set(key, rescueId);
    },
    get(kind, value) {
      return entries.get(keyOf(kind, value));
    },
  };
}
