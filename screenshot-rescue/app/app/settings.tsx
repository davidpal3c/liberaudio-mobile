import { importLibrary, useApp } from "../src/store";
import { Body, Button, Card, Heading, Note, Screen } from "../src/ui";

export default function SettingsScreen() {
  const app = useApp();

  return (
    <Screen>
      <Heading>Settings</Heading>

      <Card title="Library snapshot">
        <Body>
          Import the library.json that liber-lib writes. It is read once, indexed on this device, and never
          modified; nothing is sent anywhere.
        </Body>
        <Body>{app.ownedLine ?? "No snapshot imported yet."}</Body>
        {app.ownedCount === 0 ? null : (
          <Note>
            {app.ownedCount} {app.ownedCount === 1 ? "track" : "tracks"} are used to skip what you already own.
          </Note>
        )}
        <Button
          label={app.busy ? "Reading…" : "Import library.json"}
          disabled={!app.ready || app.busy}
          onPress={() => {
            void importLibrary();
          }}
        />
      </Card>

      <Note>
        Ownership matches on the ISRC or on the spelling of artist and title (D18), so a screenshot without an
        ISRC still counts.
      </Note>

      {app.error === null ? null : <Note tone="error">{app.error}</Note>}
    </Screen>
  );
}
