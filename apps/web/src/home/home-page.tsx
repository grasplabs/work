import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import type { WaitingRead } from "../inbox/read-waiting.ts";
import { notLoadedText } from "../load-from-core.tsx";
import { HomeCard } from "./home-card.tsx";
import { useDeparted } from "./home-departed.ts";
import { HomeEmpty, HomeIntro } from "./home-greeting.tsx";
import { countOpenHomeItems } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { useLookAgain } from "./home-look-again.ts";
import { useLookedAt } from "./home-looked-at.ts";
import { HomePreferencesDialog } from "./home-preferences-dialog.tsx";
import type { HomeSourceConnection } from "./home-sources.ts";
import { readSources } from "./home-sources.ts";
import { homeStyles } from "./home-styles.ts";
import { HomeTuneContext, TuneStatus } from "./home-tune.tsx";
import type { HomeTune, Tuned } from "./home-tune.tsx";

// Home: what waits on the person and what their brief found, for every
// person, calm, with no bar of its own, in two columns. On the left the
// greeting, what Grasp read and how many things are ready for review
// (with Look again), the list of them, and under it Show all, what waits
// for later and Tune Home; on the right a card each, in the same order,
// to act on in place, under what Home's preferences just changed. The
// count here and the sidebar's are the same reads (`countOpenHomeItems`).
// The weekly report's row stands at the head of the list on the day it is
// ready, at its foot on every other day.

export const HomePage = ({
  read,
  brief,
  sources,
  chosen,
  name,
  report,
  reportReady,
}: {
  read: WaitingRead;
  /** The person's brief today; none when core couldn't say. */
  brief: HomeBriefView | undefined;
  /** The connections the brief may read. */
  sources: readonly HomeSourceConnection[];
  /** The card a row picked (`?item=`). */
  chosen: string | undefined;
  /** The person's first name, for the greeting. */
  name: string | undefined;
  /** The weekly report's row, while the company has a programme. */
  report: ReactNode;
  /** The report is ready today: its row leads the list. */
  reportReady: boolean;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const stream = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [tuned, setTuned] = useState<Tuned | null>(null);
  const [dialog, setDialog] = useState({ open: false, round: 0 });
  const { cards, rows, outcomes, later, onOutcome, onBack, said } = useDeparted(
    read,
    brief
  );
  const { selected, flash, pick } = useLookedAt(stream, chosen);
  const look = useLookAgain(brief?.runStatus === "running");
  const checked = [
    ...new Set([
      ...readSources(sources, brief).map(({ source }) => source.name),
      ...(brief?.cards ?? []).map(({ source }) => source.name),
    ]),
  ];
  const tune: HomeTune = {
    open: () => {
      setDialog(({ round }) => ({ open: true, round: round + 1 }));
    },
    muted: (rule, preferences) => {
      setTuned({ kind: "muted", rule, preferences });
      void router.invalidate();
    },
    failed: (reason) => {
      setTuned({ kind: "failed", reason });
    },
  };
  const notLoaded = read.notRead
    .map((part) => notLoadedText(part, i18n))
    .filter((text) => text !== undefined);
  return (
    <HomeTuneContext value={tune}>
      <div {...stylex.props(homeStyles.screen)}>
        <div {...stylex.props(homeStyles.pane)}>
          <div {...stylex.props(homeStyles.frame)}>
            <div {...stylex.props(homeStyles.page)}>
              <div {...stylex.props(homeStyles.left)}>
                <HomeIntro
                  arriving={look.arriving}
                  checked={checked}
                  looking={look.looking}
                  name={name}
                  note={look.note}
                  onLookAgain={() => {
                    look.lookAgain();
                  }}
                  open={countOpenHomeItems(read.feed, brief)}
                  summary={brief?.summaryText ?? null}
                />
                <div>
                  {reportReady ? report : null}
                  {rows.length === 0 ? null : (
                    <HomeList
                      all={all}
                      beat={look.beat}
                      onPick={pick}
                      rows={rows}
                      selected={selected}
                    />
                  )}
                  <HomeListFoot
                    all={all}
                    later={later}
                    more={Math.max(0, rows.length - SHOWN_ROWS)}
                    onAll={() => {
                      setAll(!all);
                    }}
                    onBack={onBack}
                  />
                </div>
                {reportReady ? null : report}
              </div>
              <div ref={stream} {...stylex.props(homeStyles.cards)}>
                <TuneStatus
                  onUndone={() => {
                    setTuned(null);
                  }}
                  tuned={tuned}
                />
                {notLoaded.length === 0 ? null : (
                  <Alert variant="warning">
                    <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                  </Alert>
                )}
                {cards.length === 0 ? (
                  <HomeEmpty />
                ) : (
                  <ul
                    aria-label={t`Today's cards`}
                    {...stylex.props(homeStyles.stream)}
                  >
                    {cards.map((item, index) => (
                      <HomeCard
                        directory={read.directory}
                        flash={item.id === flash}
                        item={item}
                        key={item.id}
                        onOutcome={onOutcome}
                        outcome={outcomes.get(item.id)}
                        step={look.beat(3 + index * 0.6)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* What was done with a card, for a screen reader: the card says it too. */}
        <output aria-live="polite" {...stylex.props(visuallyHidden)}>
          {said}
        </output>
      </div>
      <HomePreferencesDialog
        onOpenChange={(open) => {
          setDialog((was) => ({ ...was, open }));
        }}
        onSaved={() => {
          setDialog((was) => ({ ...was, open: false }));
          setTuned({ kind: "saved" });
          void router.invalidate();
        }}
        open={dialog.open}
        preferences={
          brief?.preferences ?? {
            enabledConnectionIds: [],
            focusRules: [],
            muteRules: [],
          }
        }
        round={dialog.round}
        sources={sources}
      />
    </HomeTuneContext>
  );
};
