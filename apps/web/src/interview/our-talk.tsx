import {
  cardsFromFacts,
  isAnnoyance,
  sentencesSaid,
} from "@grasp-os/shared/interview-cards";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { interviewerName } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { DownloadIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { downloadFile } from "../download.ts";
import { formatDay } from "../format.ts";
import { cardsKept } from "./deck.ts";
import { keepNow, progressNow, update, useProgress } from "./kept.ts";
import { toPaper } from "./paper.ts";
import type { Paper } from "./paper.ts";
import { withLineText, withoutLine } from "./progress.ts";
import { TalkLine } from "./transcript-looks.tsx";
import { RemoveLine } from "./transcript.tsx";

// The whole talk, once it is over: theirs to read, to put right while the
// link still takes that, and to save as a PDF.

const styles = stylex.create({
  lines: { display: "flex", flexDirection: "column", gap: space["3"] },
});

/** What came out of the talk: the cards they went through, or, on a later visit, what was written down of it. */
const pointsOf = (
  progress: InterviewProgress,
  worst: string
): Paper["points"] => {
  const kept = cardsKept();
  if (kept.length > 0) {
    // Only what still stands in the talk: a line can be removed or put right after it.
    const stands = new Set(
      sentencesSaid(progress.lines).map(({ text }) => text)
    );
    return kept.map(({ card: { title, said }, most }) => ({
      text: title,
      said: said.filter((sentence) => stands.has(sentence)),
      note: most ? worst : null,
    }));
  }
  const most = progress.facts.find(
    (fact) => fact.out !== true && isAnnoyance(fact)
  );
  return [
    ...cardsFromFacts(progress).map(({ title, said }) => ({
      text: title,
      said,
      note: null,
    })),
    ...(most === undefined ? [] : [{ text: most.text, said: [], note: null }]),
  ];
};

const useDownload = (name: string) => {
  const { t } = useLingui();
  return () => {
    const progress = progressNow();
    const { startedAt } = progress;
    const day =
      startedAt === null ? [] : [formatDay(new Date(startedAt).toISOString())];
    downloadFile(
      `${t`Our talk`}.pdf`,
      toPaper({
        title: t`Our talk`,
        under: [name, ...day].join(", "),
        said: progress.lines.flatMap(({ from, text, removed }) =>
          removed === true
            ? []
            : [
                {
                  who: from === "person" ? name : interviewerName,
                  mine: from === "person",
                  text,
                },
              ]
        ),
        heading: t`What came out of it`,
        points: pointsOf(progress, t`This annoys you most.`),
      })
    );
  };
};

/** The way to it, and the talk itself; nothing where nothing was said. */
export const OurTalk = ({
  name,
  takes,
}: {
  name: string;
  /** What the link still takes: their lines put right or removed, only removed, or neither. */
  takes: "changes" | "removals" | "nothing";
}) => {
  const { t } = useLingui();
  const { lines } = useProgress();
  const [removing, setRemoving] = useState<number | null>(null);
  const download = useDownload(name);
  if (lines.length === 0) {
    return null;
  }
  return (
    <>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">
            <Icon icon={DownloadIcon} />
            {t`Read or download our talk`}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Our talk`}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(styles.lines)}>
              {lines.map((line, at) => (
                <TalkLine
                  key={at}
                  onEdit={
                    takes === "changes"
                      ? (text) => {
                          update((now) => withLineText(now, at, text));
                          keepNow();
                        }
                      : undefined
                  }
                  onRemove={() => {
                    setRemoving(at);
                  }}
                  placed={{
                    line,
                    place: takes === "nothing" ? null : at,
                    saying: false,
                    fresh: false,
                    newest: false,
                  }}
                />
              ))}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button onClick={download}>
              <Icon icon={DownloadIcon} />
              {t`Download`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RemoveLine
        after
        at={removing}
        onRemove={(at) => {
          setRemoving(null);
          if (at !== null) {
            update((now) => withoutLine(now, at));
            keepNow();
          }
        }}
      />
    </>
  );
};
