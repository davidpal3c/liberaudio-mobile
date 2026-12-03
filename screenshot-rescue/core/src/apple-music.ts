/**
 * The Apple Music adapter (DESIGN_REVIEW_v2 §2 R8; AGENT_INIT §8: Apple's
 * add-tracks endpoint documents no duplicate rejection and warns of
 * propagation delay).
 *
 * Two consequences, both here rather than in the queue:
 *   - **Idempotency is ours.** Before adding, read the playlist's membership
 *     and return the existing id if the track is already there. The provider
 *     will happily accept the same track twice.
 *   - **Propagation is a clock, not a bug.** A just-added track is not in
 *     membership immediately, so recovery from a lost response needs a minute
 *     of patience (reconcile's `settleMs`), not a second write.
 *
 * The transport is injected and deliberately tiny: SR-07 swaps it for MusicKit
 * (iOS) and the Android equivalent without touching this logic, and the mock
 * in `src/mock/apple-music.ts` is the same seam. Errors are typed, because only
 * `transient` and `rate_limited` retry (contract 8).
 */

import type { LedgerErrorKind } from "./ledger.ts";
import type { Candidate } from "./matcher.ts";
import type { LadderQuery } from "./query.ts";
import type { Membership, ProviderWriteResult, RescueProvider, WriteRequest } from "./queue.ts";

/** The provider name rows are scoped by; never the display name. */
export const APPLE_MUSIC = "apple_music";

/** What the provider currently has in one playlist. Read, never derived. */
export interface AppleMusicPlaylistSnapshot {
  readonly trackIds: readonly string[];
  /** ISRCs the adapter can map to a track id. Used to recover a lost response. */
  readonly isrcToTrackId?: Readonly<Record<string, string>>;
}

export type AppleMusicAddResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: LedgerErrorKind; readonly message: string };

/**
 * The provider call surface. `addTrack` throwing is meaningful: it means
 * nobody knows whether the track landed, which is exactly the crash window the
 * queue's attempt row exists to resolve. Mapping a network failure to a typed
 * error here would invent knowledge the adapter does not have.
 */
export interface AppleMusicTransport {
  search(query: LadderQuery): Promise<readonly Candidate[]>;
  playlistMembership(scope: {
    readonly playlistRef: string | null;
  }): Promise<AppleMusicPlaylistSnapshot>;
  addTrack(input: {
    readonly playlistRef: string | null;
    readonly trackId: string;
    readonly isrc: string | null;
  }): Promise<AppleMusicAddResult>;
}

export interface AppleMusicAdapter extends RescueProvider {
  search(query: LadderQuery): Promise<readonly Candidate[]>;
}

export function createAppleMusicAdapter(transport: AppleMusicTransport): AppleMusicAdapter {
  const snapshot = (playlistRef: string | null): Promise<AppleMusicPlaylistSnapshot> =>
    transport.playlistMembership({ playlistRef });

  return {
    search: (query) => transport.search(query),

    async membership(scope): Promise<Membership> {
      const state = await snapshot(scope.playlistRef ?? null);
      const ids = new Set(state.trackIds);
      const isrcs = state.isrcToTrackId ?? {};
      return {
        has: (providerTrackId) => ids.has(providerTrackId),
        trackIdForIsrc: (isrc) => isrcs[isrc] ?? null,
      };
    },

    async addToPlaylist(request: WriteRequest): Promise<ProviderWriteResult> {
      // A row knows its provider id after a match; a row whose response was
      // lost may only know an ISRC, so the adapter owns that mapping.
      const target =
        request.providerTrackId ??
        (request.isrc === null
          ? null
          : ((await snapshot(request.playlistRef)).isrcToTrackId ?? {})[request.isrc] ?? null);

      if (target === null) {
        return {
          ok: false,
          kind: "not_found",
          message: "No provider track id for this row; match it again before writing.",
        };
      }

      // The provider does not reject duplicates. The membership set is the
      // only thing standing between a retry and a second copy (contract 2).
      const current = await snapshot(request.playlistRef);
      if (current.trackIds.includes(target)) return { ok: true, providerTrackId: target };

      const result = await transport.addTrack({
        playlistRef: request.playlistRef,
        trackId: target,
        isrc: request.isrc,
      });
      return result.ok ? { ok: true, providerTrackId: target } : result;
    },
  };
}
