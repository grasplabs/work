import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { HomeSourceBadge } from "../home/home-source-badge.tsx";
import { homeStyles } from "../home/home-styles.ts";
import { useSettledScroll } from "../home/use-settled-scroll.ts";
import { Desk } from "./desk.tsx";
import { HomeView } from "./home-view.tsx";
import { NewTeammate } from "./new-teammate.tsx";
import { doingOf, doingSays, Row, RowGroup, RowOrb } from "./parts.tsx";
import { Rehearsal } from "./rehearsal.tsx";
import type { Teammate, TeammatesPage, TeammatesPort } from "./teammates.ts";
import { useTeammates } from "./use-teammates.ts";
import type { Act } from "./use-teammates.ts";

// `/agents-look`, a preview for this branch alone: teammates on Home's own
// page, its list beside its contrast tray, with made-up content. The Agents
// page (agents/) is untouched. In English alone.

const styles = stylex.create({
  title: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
  },
  lists: { display: "flex", flexDirection: "column", gap: space["6"] },
});

/** What is in the tray: a teammate's desk, what waits for a yes, or a new teammate. */
export interface AgentsLookPlace {
  /** A teammate's ID, `home` or `new`; none is the first teammate. */
  item?: string | undefined;
  /** A desk opened on its playbook. */
  playbook?: boolean | undefined;
}

/** The ways out of the preview, to the pages that own what it only shows. */
export interface AgentsLookLeave {
  brain: () => void;
  workflows: () => void;
}

const countSays = (teammates: number, drafts: number): string => {
  const who =
    teammates === 1
      ? "One teammate at work."
      : `${teammates === 0 ? "No" : teammates} teammates at work.`;
  if (drafts === 0) {
    return `${who} Nothing needs you.`;
  }
  return `${who} ${drafts === 1 ? "One reply needs" : `${drafts} replies need`} your yes.`;
};

const Left = ({
  page: { teammates, drafts },
  selected,
  onChoose,
}: {
  page: TeammatesPage;
  selected: string;
  onChoose: (item: string) => void;
}) => (
  <div {...stylex.props(homeStyles.left)}>
    <div {...stylex.props(homeStyles.intro)}>
      <div {...stylex.props(styles.title)}>
        <Heading level={1} size="lg">
          Teammates
        </Heading>
        <Badge tooltip="Made-up customers. Nothing is sent or kept.">
          Preview
        </Badge>
      </div>
      <Text color="muted" size="lg">
        {countSays(
          teammates.filter(({ status }) => status === "active").length,
          drafts.length
        )}
      </Text>
    </div>
    <div {...stylex.props(styles.lists)}>
      <RowGroup name="Your teammates">
        {teammates.map((teammate) => {
          const { id, name, palette } = teammate;
          const doing = doingOf(teammate, drafts);
          return (
            <Row
              key={id}
              line={doingSays(teammate, doing)}
              mark={<RowOrb doing={doing} palette={palette} />}
              onChoose={() => {
                onChoose(id);
              }}
              selected={id === selected}
              title={name}
            />
          );
        })}
      </RowGroup>
      <RowGroup name="On your Home">
        <Row
          end={
            drafts.length === 0 ? undefined : (
              <Badge size="sm">{`${drafts.length} left`}</Badge>
            )
          }
          line={
            drafts.length === 0
              ? "All caught up"
              : "Read, change and send their replies"
          }
          mark={<HomeSourceBadge source={undefined} />}
          onChoose={() => {
            onChoose("home");
          }}
          selected={selected === "home"}
          title="Needs your yes"
        />
      </RowGroup>
      <div>
        <Button
          onClick={() => {
            onChoose("new");
          }}
          size="sm"
          variant="outline"
        >
          <Icon icon={PlusIcon} />
          New teammate
        </Button>
      </div>
    </div>
  </div>
);

interface StageProps {
  page: TeammatesPage;
  teammate: Teammate | undefined;
  selected: string;
  reading: boolean;
  act: Act;
  leave: AgentsLookLeave;
  onGo: (place: AgentsLookPlace) => void;
  onTest: () => void;
}

/** What the tray holds for what is selected. */
const Stage = ({
  page: { teammates, drafts, jobs },
  teammate,
  selected,
  reading,
  act,
  leave,
  onGo,
  onTest,
}: StageProps): ReactNode => {
  if (selected === "new") {
    return (
      <NewTeammate
        act={act}
        jobs={jobs}
        onMeet={(item) => {
          onGo({ item });
        }}
      />
    );
  }
  if (selected === "home" || teammate === undefined) {
    return (
      <HomeView
        act={act}
        drafts={drafts}
        onPlaybook={(item) => {
          onGo({ item, playbook: true });
        }}
        teammates={teammates}
      />
    );
  }
  return (
    <Desk
      act={act}
      drafts={drafts}
      reading={reading}
      teammate={teammate}
      ways={{
        onHome: () => {
          onGo({ item: "home" });
        },
        onTest,
        onBrain: leave.brain,
        onWorkflows: leave.workflows,
      }}
    />
  );
};

/** What is in the tray as one word: a new one is a new tray. */
const shownAs = ({ item = "", playbook = false }: AgentsLookPlace): string =>
  `${item}-${String(playbook)}`;

const Loaded = ({
  page,
  failed,
  act,
  port,
  place: { item, playbook = false },
  onGo,
  leave,
}: {
  page: TeammatesPage;
  failed: boolean;
  act: Act;
  port: TeammatesPort;
  place: AgentsLookPlace;
  onGo: (place: AgentsLookPlace) => void;
  leave: AgentsLookLeave;
}) => {
  const [testing, setTesting] = useState(false);
  /** What the person last went to: on one column it comes into view under the list. */
  const [found, setFound] = useState<{ shown: string }>();
  const stage = useRef<HTMLDivElement>(null);
  const { teammates, samples } = page;
  const special = item === "home" || item === "new";
  const teammate = special
    ? undefined
    : (teammates.find(({ id }) => id === item) ?? teammates[0]);
  const selected = special ? item : (teammate?.id ?? "new");
  const shown = shownAs({ item: selected, playbook });
  useSettledScroll(
    // Once it is there: the address changes a moment after the press.
    found?.shown === shown ? found : undefined,
    stage,
    () => stage.current,
    "start"
  );
  const go = (next: AgentsLookPlace) => {
    setTesting(false);
    setFound({ shown: shownAs(next) });
    onGo(next);
  };
  return (
    <div {...stylex.props(homeStyles.pane)}>
      <div {...stylex.props(homeStyles.frame)}>
        <div {...stylex.props(homeStyles.page)}>
          <Left
            onChoose={(next) => {
              go({ item: next });
            }}
            page={page}
            selected={selected}
          />
          <div {...stylex.props(homeStyles.cards)}>
            {failed ? (
              <Alert variant="destructive">
                <AlertDescription>
                  That didn’t go through. Try it once more.
                </AlertDescription>
              </Alert>
            ) : null}
            <div
              key={shown}
              ref={stage}
              {...stylex.props(homeStyles.stage, arrival.rise)}
            >
              <Stage
                act={act}
                leave={leave}
                onGo={go}
                onTest={() => {
                  setTesting(true);
                }}
                page={page}
                reading={playbook}
                selected={selected}
                teammate={teammate}
              />
            </div>
          </div>
        </div>
      </div>
      {teammate === undefined ? null : (
        <Rehearsal
          act={act}
          key={teammate.id}
          onClose={() => {
            setTesting(false);
          }}
          onPlaybook={() => {
            go({ item: teammate.id, playbook: true });
          }}
          open={testing}
          port={port}
          samples={samples[teammate.id] ?? []}
          teammate={teammate}
        />
      )}
    </div>
  );
};

export const AgentsLookPage = ({
  port,
  place,
  onGo,
  leave,
}: {
  port: TeammatesPort;
  place: AgentsLookPlace;
  onGo: (place: AgentsLookPlace) => void;
  leave: AgentsLookLeave;
}) => {
  const { page, failed, act } = useTeammates(port);
  return (
    <div {...stylex.props(homeStyles.screen)}>
      {page === undefined ? null : (
        <Loaded
          act={act}
          failed={failed}
          leave={leave}
          onGo={onGo}
          page={page}
          place={place}
          port={port}
        />
      )}
    </div>
  );
};
