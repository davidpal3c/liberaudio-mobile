import { StyleSheet, Text, View } from "react-native";

import { SkipList } from "../src/skip-list";
import { useApp } from "../src/store";
import { Body, Card, Heading, Note, Screen } from "../src/ui";

function Stat({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.value}>{value}</Text>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

export default function RecapScreen() {
  const app = useApp();
  const recap = app.recap;

  return (
    <Screen>
      <Heading>The LiberAudio playlist</Heading>
      <Note>
        These are the playlist&apos;s totals, not the last batch&apos;s: the recap is read from the ledger, so a
        relaunch reports the same numbers (D21).
      </Note>

      {recap === null ? (
        <Note>No recap yet. Run a sample batch first.</Note>
      ) : (
        <>
          <Card title="Account">
            <View style={styles.stats}>
              <Stat label="candidates" value={recap.candidates} />
              <Stat label="written" value={recap.written} />
              <Stat label="skipped" value={recap.skipped} />
              <Stat label="blocked" value={recap.blocked} />
              <Stat label="unresolved" value={recap.unresolved} />
            </View>
            <Body>
              {recap.balances
                ? "written + skipped + blocked + unresolved = candidates ✓"
                : "The totals do not reconcile — this is a bug, not a user problem."}
            </Body>
          </Card>

          <Card title="Every skip, with its reason">
            <SkipList skips={recap.skips} />
          </Card>
        </>
      )}

      {app.error === null ? null : <Note tone="error">{app.error}</Note>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  stat: { minWidth: 64, gap: 2 },
  value: { fontSize: 22, fontWeight: "700", color: "#1d1b18" },
  label: { fontSize: 12, color: "#6b6257" },
});
