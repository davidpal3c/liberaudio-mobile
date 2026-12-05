/**
 * SR-07 probe screen. Development only: it is not linked from the app, it reads the
 * reference screenshots from the app's own document directory, and its only product is
 * `ocr-probe.json`, which is pulled off the device as the golden fixture.
 */

import { useState } from "react";
import { File, Paths } from "expo-file-system";

import { readPage, type ProbePage } from "../src/ocr";
import { Body, Button, Card, Heading, Note, Screen } from "../src/ui";

const FILES = [
  "01-level-42.jpg",
  "02-rockwell.jpg",
  "03-tame-impala.jpg",
  "04-loving.jpg",
  "05-caroline-polachek.jpg",
];

export default function OcrProbeScreen() {
  const [pages, setPages] = useState<readonly ProbePage[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  const run = async (): Promise<void> => {
    setStatus("Recognising…");
    const next: ProbePage[] = [];
    try {
      for (const file of FILES) {
        next.push(await readPage(file));
      }
      const out = new File(Paths.document, "ocr-probe.json");
      if (!out.exists) out.create();
      out.write(JSON.stringify({ pages: next }, null, 2));
      setPages(next);
      setStatus(`Wrote ocr-probe.json · ${next.length} pages`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <Screen>
      <Heading>OCR probe</Heading>
      <Note>
        ML Kit over the reference screenshots, through the layout pass. Development build only — this
        cannot run in Expo Go.
      </Note>
      <Card title="Reference screenshots">
        <Button label="Run the probe" onPress={() => void run()} />
        {status === null ? null : <Note>{status}</Note>}
      </Card>
      {pages.map((page) => (
        <Card key={page.file} title={page.file}>
          <Body>
            {page.width}×{page.height} · {page.lines.length} lines ·{" "}
            {page.result.ok
              ? `${page.result.proposal.artist} — ${page.result.proposal.title}`
              : page.result.reason}
          </Body>
        </Card>
      ))}
    </Screen>
  );
}
