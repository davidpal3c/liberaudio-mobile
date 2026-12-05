/**
 * The skip list both the review and the recap screen render: every refusal with
 * its reason, and an Undo where the ledger can reverse one (D19).
 *
 * `SessionSkip` is what a plan carries; `RecordedSkip` adds the durable id and
 * the undone stamp, so the same component serves a fresh batch (undoable) and a
 * stored recap (inspectable).
 */

import { StyleSheet, Text, View } from "react-native";
import type { SessionSkip, SessionSkipReason } from "screenshot-rescue-core";

import { Button } from "./ui";

export interface SkipRow extends SessionSkip {
  readonly id?: number;
  readonly undoneAt?: number | null;
}

const REASONS: Record<SessionSkipReason, string> = {
  duplicate: "Duplicate screenshot",
  already_handled: "Already in the playlist",
  already_owned: "Already in your library",
  rejected: "You said no",
  needs_review: "Needs your call",
};

export function SkipList({
  skips,
  onUndo,
}: {
  readonly skips: readonly SkipRow[];
  readonly onUndo?: (skipId: number) => void;
}) {
  if (skips.length === 0) return <Text style={styles.empty}>Nothing was skipped.</Text>;

  return (
    <View style={styles.list}>
      {skips.map((skip, index) => {
        const undone = skip.undoneAt !== undefined && skip.undoneAt !== null;
        return (
          <View key={skip.id ?? `${skip.candidateId}-${index}`} style={styles.row}>
            <Text style={styles.title}>
              {skip.title} — {skip.artist}
            </Text>
            <Text style={styles.meta}>
              {REASONS[skip.reason]} · {skip.detail}
              {undone ? " · undone" : ""}
            </Text>
            {onUndo === undefined || skip.id === undefined || undone ? null : (
              <View style={styles.action}>
                <Button tone="quiet" label="Undo" onPress={() => onUndo(skip.id as number)} />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 4 },
  empty: { fontSize: 13, color: "#6b6257" },
  row: {
    gap: 3,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e4ddd2",
  },
  title: { fontSize: 14, fontWeight: "600", color: "#1d1b18" },
  meta: { fontSize: 12, color: "#6b6257", lineHeight: 17 },
  action: { alignSelf: "flex-start", marginTop: 4, minWidth: 96 },
});
