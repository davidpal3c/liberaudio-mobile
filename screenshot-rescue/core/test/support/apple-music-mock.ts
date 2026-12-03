/**
 * A mock Apple Music transport for the §5 suite. Not exported from the barrel:
 * nothing mock-shaped ships in `core/src/index.ts`.
 *
 * It models the three provider behaviours the adapter has to survive:
 *   - no duplicate rejection — adding an id twice is accepted, so idempotency
 *     must come from membership;
 *   - propagation delay — a landed track is invisible to membership until the
 *     clock advances past `propagationMs`;
 *   - a connection that dies on either side of the landing — before (nothing
 *     landed) or after (the track landed, the response never arrived).
 */

import type { AppleMusicAddResult, AppleMusicPlaylistSnapshot, AppleMusicTransport } from "../../src/apple-music.ts";
import type { Candidate } from "../../src/matcher.ts";
import { textScore } from "../../src/matcher.ts";
import { normaliseArtist, normaliseTitle } from "../../src/normalise.ts";
import type { LadderQuery } from "../../src/query.ts";

export interface MockAddCall {
  readonly trackId: string;
  readonly playlistRef: string | null;
  readonly isrc: string | null;
}

export interface MockOptions {
  readonly now?: () => number;
  readonly propagationMs?: number;
  readonly catalogue?: readonly Candidate[];
  /** Per-shape answers, for fixtures the catalogue cannot express. */
  readonly respond?: (query: LadderQuery) => readonly Candidate[] | undefined;
}

export class MockAppleMusicTransport implements AppleMusicTransport {
  readonly catalogue: Candidate[];
  /** Track id → the instant it becomes visible in membership. */
  readonly playlist = new Map<string, number>();
  /** Every add call that reached the transport, including ones that never landed. */
  readonly adds: MockAddCall[] = [];
  readonly searches: LadderQuery[] = [];
  readonly isrcToTrackId = new Map<string, string>();
  propagationMs: number;
  /** 1-based add call that dies; cleared once it has. */
  killAt: number | null = null;
  killMode: "before" | "after" = "before";

  private readonly clock: () => number;
  private readonly respond: ((query: LadderQuery) => readonly Candidate[] | undefined) | undefined;

  constructor(options: MockOptions = {}) {
    this.catalogue = [...(options.catalogue ?? [])];
    this.propagationMs = options.propagationMs ?? 60_000;
    this.clock = options.now ?? (() => 0);
    this.respond = options.respond;
  }

  now(): number {
    return this.clock();
  }

  /** The tracks the provider really holds, landed but possibly still propagating. */
  landed(): string[] {
    return [...this.playlist.keys()];
  }

  /** The tracks membership reports right now. */
  visible(): string[] {
    const at = this.now();
    return [...this.playlist.entries()]
      .filter(([, visibleAt]) => visibleAt <= at)
      .map(([trackId]) => trackId);
  }

  /** A user deleting a track by hand, for the drift test. */
  removeFromPlaylist(trackId: string): boolean {
    return this.playlist.delete(trackId);
  }

  async search(query: LadderQuery): Promise<readonly Candidate[]> {
    this.searches.push(query);
    const answer = this.respond?.(query);
    return answer ?? this.fromCatalogue(query);
  }

  async playlistMembership(): Promise<AppleMusicPlaylistSnapshot> {
    return {
      trackIds: this.visible(),
      isrcToTrackId: Object.fromEntries(this.isrcToTrackId),
    };
  }

  async addTrack(input: {
    readonly playlistRef: string | null;
    readonly trackId: string;
    readonly isrc: string | null;
  }): Promise<AppleMusicAddResult> {
    const call = this.adds.length + 1;
    this.adds.push({ trackId: input.trackId, playlistRef: input.playlistRef, isrc: input.isrc });

    if (this.killAt === call && this.killMode === "before") {
      this.killAt = null;
      throw new Error("the connection dropped before the add landed");
    }

    // No duplicate rejection, on purpose: the provider accepts a second copy.
    if (!this.playlist.has(input.trackId)) {
      this.playlist.set(input.trackId, this.now() + this.propagationMs);
    }
    if (input.isrc !== null) this.isrcToTrackId.set(input.isrc, input.trackId);

    if (this.killAt === call && this.killMode === "after") {
      this.killAt = null;
      throw new Error("the track landed but the response never arrived");
    }
    return { ok: true };
  }

  /** A small deterministic catalogue: exact title+artist, then title alone. */
  private fromCatalogue(query: LadderQuery): readonly Candidate[] {
    const title = query.title === null ? null : normaliseTitle(query.title);
    const artist = query.artist === null ? null : normaliseArtist(query.artist);

    return this.catalogue.filter((entry) => {
      const entryTitle = normaliseTitle(entry.title);
      const entryArtist = normaliseArtist(entry.artist);

      if (query.kind === "artist_top_tracks") {
        return artist !== null && textScore(entryArtist, artist) >= 0.8;
      }
      if (title === null) return false;
      if (textScore(entryTitle, title) < 0.7) return false;
      return artist === null || textScore(entryArtist, artist) >= 0.6;
    });
  }
}
