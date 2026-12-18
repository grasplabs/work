import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Creator } from "./creator.tsx";
import { Directory } from "./directory.tsx";
import { Inspector } from "./inspector.tsx";
import { pane } from "./pane-styles.ts";
import { Rail } from "./rail.tsx";
import type { Teammate, TeammatesPage, TeammatesPort } from "./teammates.ts";
import { Thread } from "./thread.tsx";
import { useTeammates } from "./use-teammates.ts";
import type { Act } from "./use-teammates.ts";
import { useWide } from "./use-wide.ts";

// `/agents-look`, a preview for this branch alone: teammates as a messenger
// has people, with made-up content. The list, what is open, and a
// teammate's details. The Agents page (agents/) is untouched. In English
// alone.

const styles = stylex.create({
  failed: { padding: space["3"] },
});

/** What is open beside the list. */
export interface AgentsLookPlace {
  /** A teammate's ID, for its thread; none is the person's go-to teammate. */
  item?: string | undefined;
  /** Something other than a thread. */
  view?: "company" | "directory" | "new" | undefined;
  /** Who a new teammate is for: a person's ID. */
  for?: string | undefined;
}

const Conversation = ({
  page,
  teammate,
  act,
  onGo,
}: {
  page: TeammatesPage;
  teammate: Teammate;
  act: Act;
  onGo: (place: AgentsLookPlace) => void;
}) => {
  const wide = useWide();
  // The person's own choice, once made; before it, as the room allows.
  const [chosen, setChosen] = useState<boolean>();
  const inspecting = chosen ?? wide;
  return (
    <>
      <Thread
        act={act}
        inspecting={inspecting}
        onBack={() => {
          onGo({});
        }}
        onInspect={() => {
          setChosen(!inspecting);
        }}
        onOpen={(item) => {
          onGo({ item });
        }}
        page={page}
        teammate={teammate}
      />
      {inspecting ? (
        <Inspector
          act={act}
          key={teammate.id}
          page={page}
          teammate={teammate}
        />
      ) : null}
    </>
  );
};

const Stage = ({
  page,
  teammate,
  place: { view, for: forPerson },
  act,
  onGo,
}: {
  page: TeammatesPage;
  teammate: Teammate | undefined;
  place: AgentsLookPlace;
  act: Act;
  onGo: (place: AgentsLookPlace) => void;
}) => {
  if (view === "directory" || view === "company") {
    return (
      <Directory
        onAdd={(listing) => {
          void act(async (port) => await port.add(listing));
        }}
        onNewFor={(person) => {
          onGo({ view: "new", for: person });
        }}
        onOpen={(item) => {
          onGo({ item });
        }}
        onPeople={(people) => {
          onGo({ view: people ? "company" : "directory" });
        }}
        page={page}
        people={view === "company"}
      />
    );
  }
  if (view === "new" || teammate === undefined) {
    return (
      <Creator
        act={act}
        forPerson={forPerson}
        // For someone else, it opens anew with their name.
        key={forPerson ?? "you"}
        onMade={(item, owner) => {
          onGo(owner === page.you ? { item } : { view: "company" });
        }}
        page={page}
      />
    );
  }
  return <Conversation act={act} onGo={onGo} page={page} teammate={teammate} />;
};

const Loaded = ({
  page,
  failed,
  act,
  place,
  onGo,
}: {
  page: TeammatesPage;
  failed: boolean;
  act: Act;
  place: AgentsLookPlace;
  onGo: (place: AgentsLookPlace) => void;
}) => {
  const { you, teammates } = page;
  const own = teammates.filter(({ owner }) => owner === you);
  const teammate =
    teammates.find(({ id }) => id === place.item) ??
    own.find(({ primary }) => primary) ??
    own[0];
  // On a phone the list is the way in; elsewhere a thread always stands beside it.
  const onList = place.view === undefined && place.item === undefined;
  return (
    <>
      {failed ? (
        <div {...stylex.props(styles.failed)}>
          <Alert variant="destructive">
            <AlertDescription>
              That didn’t go through. Try it once more.
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      <div {...stylex.props(pane.panes)}>
        <div
          {...stylex.props(pane.list, onList ? pane.shown : pane.awayOnPhone)}
        >
          <Rail
            onChoose={(item) => {
              onGo({ item });
            }}
            onNew={() => {
              onGo({ view: "new" });
            }}
            onWay={(way) => {
              onGo(way === "teammates" ? {} : { view: way });
            }}
            page={page}
            selected={place.view === undefined ? teammate?.id : undefined}
            way={
              place.view === "directory" || place.view === "company"
                ? place.view
                : "teammates"
            }
          />
        </div>
        <div
          {...stylex.props(pane.stage, onList ? pane.awayOnPhone : pane.shown)}
        >
          <Stage
            act={act}
            onGo={onGo}
            page={page}
            place={place}
            teammate={teammate}
          />
        </div>
      </div>
    </>
  );
};

export const AgentsLookPage = ({
  port,
  place,
  onGo,
}: {
  port: TeammatesPort;
  place: AgentsLookPlace;
  onGo: (place: AgentsLookPlace) => void;
}) => {
  const { page, failed, act } = useTeammates(port);
  return (
    <div {...stylex.props(pane.root)}>
      {page === undefined ? null : (
        <Loaded
          act={act}
          failed={failed}
          onGo={onGo}
          page={page}
          place={place}
        />
      )}
    </div>
  );
};
