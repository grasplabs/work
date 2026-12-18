import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useSyncExternalStore } from "react";

import { LoadingLines } from "../frame/page-states.tsx";
import { Company } from "./company-view.tsx";
import { Creator } from "./creator.tsx";
import { Desk } from "./desk.tsx";
import { Directory } from "./directory.tsx";
import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { inMode } from "./place.ts";
import type { AgentsLookPlace } from "./place.ts";
import { Profile } from "./profile.tsx";
import type { TeammatesPage, TeammatesPort } from "./teammates.ts";

// `/agents-look`: the desk of one teammate, or one of the pages about
// everyone's, in Grasp's own frame. Going between them is the sidebar's
// (teammates-section.tsx); this page draws what is open.

const styles = stylex.create({
  still: { paddingInline: space["4"], paddingBlock: space["6"] },
});

interface Opened {
  place: AgentsLookPlace;
  port: TeammatesPort;
  onGo: (place: AgentsLookPlace) => Promise<void> | void;
  /** To Grasp's own chat. */
  onChat: () => Promise<void>;
}

const Missing = ({
  port,
  onBack,
}: {
  port: TeammatesPort;
  onBack: () => void;
}) => (
  <>
    <PageBar
      onBack={onBack}
      preview={port.mode === "preview"}
      title="Teammate not found"
    />
    <Empty size="lg">
      <EmptyHeader>
        <EmptyMedia illustration="lost" />
        <EmptyTitle level={2}>This teammate isn’t here</EmptyTitle>
        <EmptyDescription>
          It may have been removed, or the link is old.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onBack} size="sm" variant="outline">
          Back to your teammates
        </Button>
      </EmptyContent>
    </Empty>
  </>
);

const NotRead = ({
  why,
  port,
  onPreview,
}: {
  why: string;
  port: TeammatesPort;
  onPreview: () => void;
}) => (
  <>
    <PageBar onBack={undefined} preview={false} title="Teammates" />
    <Empty size="lg" variant="destructive">
      <EmptyHeader>
        <EmptyMedia illustration="broken" />
        <EmptyTitle level={2}>Your teammates didn’t load</EmptyTitle>
        <EmptyDescription>{why}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div {...stylex.props(look.row)}>
          <Button
            onClick={async () => {
              await port.list();
            }}
            size="sm"
          >
            Try again
          </Button>
          <Button onClick={onPreview} size="sm" variant="ghost">
            See the preview
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  </>
);

/** One teammate: its desk for those it lets in, its profile for anyone else. */
const One = ({
  page,
  place,
  port,
  onGo,
  onChat,
}: Opened & { page: TeammatesPage }) => {
  const { teammates, people, you } = page;
  const chief = teammates.find((each) => each.chief);
  const teammate =
    place.item === undefined
      ? (chief ?? teammates.find(({ owner }) => owner === you))
      : teammates.find(({ id }) => id === place.item);
  const reads =
    teammate?.access.canInspectThread === true ? teammate.id : undefined;
  useEffect(() => {
    if (reads !== undefined) {
      // Why it couldn't be read is on the teammate, shown where its desk would be.
      void Promise.allSettled([port.get(reads)]);
    }
  }, [port, reads]);
  const onBack = () => {
    void onGo(inMode(place, {}));
  };
  if (teammate === undefined) {
    return <Missing onBack={onBack} port={port} />;
  }
  return teammate.access.canInspectThread ? (
    <Desk
      onBack={onBack}
      onChat={onChat}
      onOpen={(item) => {
        void onGo(inMode(place, { item }));
      }}
      page={page}
      port={port}
      teammate={teammate}
    />
  ) : (
    <Profile
      onBack={onBack}
      owner={people.find(({ id }) => id === teammate.owner)}
      preview={port.mode === "preview"}
      teammate={teammate}
    />
  );
};

const View = (opened: Opened & { page: TeammatesPage }) => {
  const { page, place, port, onGo } = opened;
  const onBack = () => {
    void onGo(inMode(place, {}));
  };
  const onOpen = (item: string) => {
    void onGo(inMode(place, { item }));
  };
  switch (place.view) {
    case undefined: {
      return <One {...opened} />;
    }
    case "company": {
      return (
        <Company
          onBack={onBack}
          onNewFor={(person) => {
            void onGo(inMode(place, { view: "new", for: person }));
          }}
          onOpen={onOpen}
          page={page}
          port={port}
        />
      );
    }
    case "directory": {
      return (
        <Directory
          onBack={onBack}
          onNew={() => {
            void onGo(inMode(place, { view: "new" }));
          }}
          onOpen={onOpen}
          page={page}
          port={port}
        />
      );
    }
    case "new": {
      // Someone the address names but nobody knows is nobody to make one for.
      const named = page.can.assignOthers
        ? page.people.find(({ id }) => id === place.for)
        : undefined;
      const owner = named?.id ?? page.you;
      return (
        <Creator
          key={owner}
          onBack={onBack}

          forPerson={owner}
          onMade={onOpen}
          page={page}
          port={port}
        />
      );
    }
    default: {
      return place.view satisfies never;
    }
  }
};

export const AgentsLookPage = (opened: Opened) => {
  const { port, onGo } = opened;
  const state = useSyncExternalStore(port.subscribe, port.state);
  return (
    <div data-app-shell-self-clip="" {...stylex.props(pageStyles.root)}>
      {state.status === "ready" ? <View {...opened} page={state.page} /> : null}
      {state.status === "loading" ? (
        <>
          <PageBar onBack={undefined} preview={false} title="Teammates" />
          <div {...stylex.props(pageStyles.column, styles.still)}>
            <LoadingLines lines={5} />
          </div>
        </>
      ) : null}
      {state.status === "failed" ? (
        <NotRead
          onPreview={() => {
            void onGo({ mode: "preview" });
          }}
          port={port}
          why={state.why}
        />
      ) : null}
    </div>
  );
};
