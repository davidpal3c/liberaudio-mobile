import { Link, useRouter } from "expo-router";
import type { TextStyle } from "react-native";

import { runSampleBatch, useApp } from "../src/store";
import { Body, Button, Card, Heading, Note, Screen } from "../src/ui";

export default function ScanScreen() {
  const app = useApp();
  const router = useRouter();

  const runBatch = async (): Promise<void> => {
    if (await runSampleBatch()) router.push("/review");
  };

  return (
    <Screen>
      <Heading>Rescue the songs hiding in your Shazam screenshots.</Heading>
      <Note>
        Screenshot scanning (OCR) arrives in SR-10. Until then this build runs a sample batch through the same
        review → write → recap pipeline the screenshots will use.
      </Note>

      <Card title="Sample batch">
        <Body>
          Five screenshots: one match, two of the same song, a coin-flip pair, and one the catalogue does not
          have.
        </Body>
        <Button
          label={app.busy ? "Working…" : "Run a sample batch"}
          disabled={!app.ready || app.busy}
          onPress={() => {
            void runBatch();
          }}
        />
        {app.message === null ? null : <Note>{app.message}</Note>}
      </Card>

      <Card title="Your library snapshot">
        <Body>{app.ownedLine ?? "No snapshot imported yet."}</Body>
        <Link href="/settings" style={link}>
          Settings — import library.json
        </Link>
      </Card>

      {app.recap === null ? null : (
        <Card title="The LiberAudio playlist">
          <Body>
            {app.recap.written} written · {app.recap.skipped} skipped · {app.recap.unresolved} unresolved of{" "}
            {app.recap.candidates} candidates
          </Body>
          <Link href="/recap" style={link}>
            Open the recap
          </Link>
        </Card>
      )}

      {app.error === null ? null : <Note tone="error">{app.error}</Note>}
    </Screen>
  );
}

const link: TextStyle = { color: "#a33b2a", fontSize: 14 };
