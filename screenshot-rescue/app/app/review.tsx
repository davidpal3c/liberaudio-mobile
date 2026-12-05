import { Link, useRouter } from "expo-router";
import type { TextStyle } from "react-native";

import type { Candidate, ReviewMatch } from "screenshot-rescue-core";
import { SkipList } from "../src/skip-list";
import { choose, undo, useApp, writeBatch } from "../src/store";
import { Body, Button, Card, Heading, Note, Row, Screen } from "../src/ui";

function candidateLabel(candidate: Candidate): string {
  const album = candidate.album === null || candidate.album === undefined ? "" : ` · ${candidate.album}`;
  return `${candidate.title} — ${candidate.artist}${album}`;
}

function ReviewCard({ review }: { readonly review: ReviewMatch }) {
  const runnerUp = review.runnerUp;
  return (
    <Card title={`Which “${review.title}”?`}>
      <Note>
        {review.reason === "margin"
          ? "Two candidates are too close to choose for you."
          : "The match is plausible, not certain."}
      </Note>
      <Button
        tone="quiet"
        label={`Choose: ${candidateLabel(review.top.candidate)}`}
        onPress={() => choose(review, review.top.candidate)}
      />
      {runnerUp === null ? null : (
        <Button
          tone="quiet"
          label={`Choose: ${candidateLabel(runnerUp.candidate)}`}
          onPress={() => choose(review, runnerUp.candidate)}
        />
      )}
      {review.eliminated.map((entry) => (
        <Button
          key={entry.candidate.id}
          tone="quiet"
          label={`Show anyway (${entry.veto}): ${candidateLabel(entry.candidate)}`}
          onPress={() => choose(review, entry.candidate)}
        />
      ))}
    </Card>
  );
}

export default function ReviewScreen() {
  const app = useApp();
  const router = useRouter();
  const plan = app.plan;

  if (!app.ready) {
    return (
      <Screen>
        <Note>Opening the ledger…</Note>
        {app.error === null ? null : <Note tone="error">{app.error}</Note>}
      </Screen>
    );
  }

  if (plan === null) {
    return (
      <Screen>
        <Note>No batch yet.</Note>
        <Link href="/" style={link}>
          Run a sample batch
        </Link>
      </Screen>
    );
  }

  const write = async (): Promise<void> => {
    if (await writeBatch()) router.push("/recap");
  };

  return (
    <Screen>
      <Heading>
        {plan.accepted.length} matched · {plan.review.length} need you · {plan.unresolved.length} not found
      </Heading>

      <Card title="Matched">
        {plan.accepted.length === 0 ? (
          <Note>Nothing was matched with confidence.</Note>
        ) : (
          plan.accepted.map((match) => (
            <Row
              key={match.candidateId}
              title={`${match.candidate.title} — ${match.candidate.artist}`}
              meta={`${Math.round(match.score.total * 100)}% · ${match.candidate.id}`}
            />
          ))
        )}
      </Card>

      {plan.review.length === 0 ? null : <Heading>Needs your call</Heading>}
      {plan.review.map((review) => (
        <ReviewCard key={review.candidateId} review={review} />
      ))}

      {plan.unresolved.length === 0 ? null : (
        <Card title="Not found in the catalogue">
          {plan.unresolved.map((entry) => (
            <Row
              key={entry.candidateId}
              title={
                entry.best === null
                  ? "No candidate worth showing"
                  : `${entry.best.candidate.title} — ${entry.best.candidate.artist}`
              }
              meta={
                entry.best === null
                  ? `${entry.reason.replace(/_/g, " ")} · row ${entry.rowId}`
                  : `${Math.round(entry.best.score.total * 100)}% · ${entry.reason.replace(/_/g, " ")}`
              }
            />
          ))}
        </Card>
      )}

      <Card title="Skipped">
        <SkipList skips={app.skips} onUndo={(id) => { void undo(id); }} />
      </Card>

      <Button
        label={app.busy ? "Writing…" : `Write ${plan.approved.length} to the LiberAudio playlist`}
        disabled={app.busy || (plan.approved.length === 0 && plan.review.length > 0)}
        onPress={() => {
          void write();
        }}
      />

      {plan.approved.length === 0 ? (
        <Note>Nothing is approved yet. Run the sample batch or choose a pair; unresolved rows are never written.</Note>
      ) : null}
      {app.message === null ? null : <Note>{app.message}</Note>}
      {app.error === null ? null : <Note tone="error">{app.error}</Note>}
    </Screen>
  );
}

const link: TextStyle = { color: "#a33b2a", fontSize: 14 };
