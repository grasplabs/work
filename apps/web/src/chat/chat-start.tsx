import type { Blueprint } from "@grasp-os/shared/apps";
import type { ChatMake, ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { SidebarTrigger, useSidebar } from "@grasp-os/ui/components/sidebar";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { briefOf, useStartFrom } from "../brain/opportunity-drafts.ts";
import type { Session } from "../core.ts";
import type { Loaded } from "../load-from-core.tsx";
import { examplesFor } from "../make/examples.ts";
import type { MakeExample } from "../make/examples.ts";
import { BlueprintIdeas, WorkflowIdeas } from "../make/make-ideas.tsx";
import { useLook } from "./backdrop-look.ts";
import { Backdrop } from "./backdrop/backdrop.tsx";
import { preloadThread } from "./chat-body.tsx";
import { useGoToChat } from "./chat-link.ts";
import { useChatList } from "./chat-list.ts";
import { Composer } from "./composer.tsx";
import { useGlobalChat } from "./global-chat.tsx";
import { HomeFirstRun } from "./home-first-run.tsx";
import type { HomeFacts } from "./home-starters.ts";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "./models-unavailable.tsx";
import { useAsk } from "./use-ask.ts";

// Chat's own page (routes/_shell.index.tsx): where to start. The question
// "What should we look at today?", centred, with the box to ask in, on
// the person's background (their look, backdrop-look.ts, chosen in
// Settings › Appearance; sand until they choose), with no bar over the
// page, as on #2503.
// Make something comes here too (`make`, from `?make=app` or
// `?make=workflow`): what to get done, how to say it and
// ideas to start from under the box (make/make-ideas.tsx), the blueprints for
// an App, a few starting sentences for a workflow; the first question
// starts the chat with what to make (`ChatMake`), which the chat keeps.
// From an opportunity an admin drafts (`opportunity`, GRA-1751), the box
// starts with its brief (brain/opportunity-drafts.ts) for them to change
// and send: nothing is asked until they do. Asking starts a new chat in
// Grasp's one chat (global-chat.tsx), which opens full screen over the
// page with the answer coming in, as on every other page.
// Someone who has never chatted (no chat in their list, none archived)
// finds a few starting points under the box (home-first-run.tsx), chosen
// from what Grasp knows of them; anyone who has chatted finds the box
// alone, and nothing more is read for them.

const NARROW = media.maxSm;

const styles = stylex.create({
  // The whole screen: as tall as the page, its column in the middle.
  screen: {
    flexGrow: 1,
    minHeight: "inherit",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    width: "100%",
    paddingInline: { default: space["6"], [NARROW]: space["4"] },
    paddingBlock: space["12"],
  },
  // A little above the middle: room under it, none over it.
  column: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["8"],
    width: "100%",
    maxWidth: "48rem",
    paddingBottom: space["10"],
    minWidth: 0,
    fontFamily: font.sans,
  },
  // With nothing under the box, #2503 keeps the room of the row under it
  // all the same (one gap): the column stands as high as it does there.
  bare: { paddingBottom: `calc(${space["10"]} + ${space["8"]})` },
  title: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: { default: font.headingLg, [NARROW]: font.headingMd },
    lineHeight: { default: font.headingLgLine, [NARROW]: font.headingMdLine },
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textAlign: "center",
    textWrap: "balance",
    overflowWrap: "anywhere",
    color: colors.foreground,
  },
  // The box, and under it why nothing can be asked yet, across the column.
  ask: { display: "grid", gap: space["2"], width: "100%", minWidth: 0 },
  box: { maxWidth: "100%" },
  // Making something: how to say it, then the ideas, under the box.
  below: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    width: "100%",
    minWidth: 0,
  },
  // With no bar over the page: the sidebar's way back, floating at its
  // top corner, raised: a control of its own that reads over the sand.
  trigger: {
    position: "absolute",
    insetBlockStart: space["2"],
    insetInlineStart: space["2"],
    zIndex: 1,
    display: "flex",
    borderRadius: `min(${radius.base}, calc(${size.controlXs} / 2))`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
});

/** What Make something offers to start from: an App's blueprints, or a workflow's starting sentences. */
export type MakeIdeas =
  | { kind: "app"; blueprints: Blueprint[] }
  | { kind: "workflow"; examples: MakeExample[] };

/**
 * The ideas, under the box, read with the page (routes/_shell.index.tsx):
 * none where the read didn't load, the question and the box all the same.
 */
const Ideas = ({
  ideas,
  onPick,
}: {
  ideas: Loaded<MakeIdeas>;
  onPick: (text: string) => void;
}) => {
  if (ideas.state !== "ready") {
    return null;
  }
  return ideas.data.kind === "app" ? (
    <BlueprintIdeas blueprints={ideas.data.blueprints} onPick={onPick} />
  ) : (
    <WorkflowIdeas examples={ideas.data.examples} onPick={onPick} />
  );
};

/** The page's question: what to look at, or, making something, what to get done. */
const Greeting = ({ making }: { making: boolean }) => (
  <h1 id="new-chat" {...stylex.props(styles.title)}>
    {making ? (
      <Trans>What do you want to get done?</Trans>
    ) : (
      <Trans>What should we look at today?</Trans>
    )}
  </h1>
);

/** Under the box, making something: how to say it, then the ideas to start from. */
const Making = ({
  ideas,
  onPick,
}: {
  ideas: Loaded<MakeIdeas> | undefined;
  onPick: (text: string) => void;
}) => (
  <div {...stylex.props(styles.below)}>
    <Text as="p" color="muted" size="sm">
      <Trans>
        Say it like you&apos;d tell a colleague. Grasp works out what to make.
      </Trans>
    </Text>
    {ideas === undefined ? null : <Ideas ideas={ideas} onPick={onPick} />}
  </div>
);

/** What Make something offers for `make`, read for the person. */
export const ideasOf = async (
  session: Session,
  make: ChatPlanKind
): Promise<MakeIdeas> => {
  if (make === "app") {
    return { kind: make, blueprints: await session.apps.blueprints.list() };
  }
  const workflows = await session.workflowResources.list();
  return {
    kind: make,
    examples: examplesFor(workflows.map(({ process }) => process)),
  };
};

/**
 * The draft a start with a purpose keeps (use-ask.ts `draft`): an
 * opportunity's brief's, Make something's, each its own; none for plain
 * Chat's start, which keeps the person's next chat's.
 */
const startDraft = ({
  opportunityId,
  make,
}: {
  opportunityId: string | undefined;
  make: ChatMake | undefined;
}): { draft?: string } => {
  if (opportunityId !== undefined) {
    return { draft: `opportunity.${opportunityId}` };
  }
  return make === undefined ? {} : { draft: `make.${make.kind}` };
};

/**
 * Asks in a new chat, which opens full screen over the page; from Make
 * something (`make`), with `ideas` to start from, the chat made with what
 * to make.
 */
export const ChatStart = ({
  make,
  ideas,
  opportunity,
  opportunityId,
  firstRunFacts,
}: {
  make: ChatMake | undefined;
  ideas: Loaded<MakeIdeas> | undefined;
  /** The opportunity whose brief the box starts with, once read. */
  opportunity?: Promise<Loaded<Opportunity | undefined>> | undefined;
  /** That opportunity's ID, whose draft the box keeps. */
  opportunityId?: string | undefined;
  /** What a first time's starters are chosen from, given: they show whatever the list holds. */
  firstRunFacts?: HomeFacts | undefined;
}) => {
  const { t, i18n } = useLingui();
  const { offered, modelsUnavailable, retry } = useGlobalChat();
  // What stands behind: the person's look, chosen in Settings › Appearance.
  const { identity } = useRouteContext({ from: "/_shell" });
  const look = useLook(identity.userId);
  // The column the backdrop keeps clear of.
  const column = useRef<HTMLDivElement>(null);
  // With no bar over the page, the sidebar's trigger where the sidebar is away.
  const { state, isMobile } = useSidebar();
  const away = isMobile || state === "collapsed";
  const unavailable = unavailableText(modelsUnavailable);
  const goToChat = useGoToChat();
  // A first time: nothing else on the page, and no chat yet, live or archived.
  const chatList = useChatList();
  const firstRun =
    make === undefined &&
    opportunityId === undefined &&
    ((chatList.loaded &&
      chatList.chats.length === 0 &&
      chatList.archived === 0) ||
      firstRunFacts !== undefined);
  const { composer } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      // The chat's own page (chat-link.ts), as soon as the chat is there,
      // the question shown in it as it goes.
      onChat: (chatId) => {
        goToChat(chatId);
      },
      ...(make === undefined ? {} : { make }),
      ...startDraft({ opportunityId, make }),
    }
  );
  // The chat's page, which a question here opens, is loaded ahead: its
  // route's code and the conversation's, so the question shows the moment
  // its chat is made.
  const router = useRouter();
  useEffect(() => {
    // A router without the chat's page (a test's) has nothing to load.
    const chatPage = new Map<string, AnyRoute>(
      Object.entries(router.routesById)
    ).get("/_shell/chats/$chatId");
    if (chatPage !== undefined) {
      void router.loadRouteChunk(chatPage);
    }
    void preloadThread();
  }, [router]);
  const { text: typed, onText } = composer;
  // The opportunity's brief, once read, fills the box, unless the person
  // left a draft of it (edited) to come back to.
  const kind = make?.kind;
  useStartFrom(opportunity, (read) => {
    if (kind !== undefined && typed === "") {
      onText(briefOf(read, kind, i18n));
    }
  });
  return (
    <>
      {/* The frame's control, outside the backdrop, as #2503's frame draws
          its menu button over the page: in the page's own mode, never
          turned dark with what stands on a scene. */}
      {away ? (
        <span {...stylex.props(styles.trigger)}>
          <SidebarTrigger />
        </span>
      ) : null}
      <Backdrop clear={column} variant={look}>
        <section aria-labelledby="new-chat" {...stylex.props(styles.screen)}>
          <div
            ref={column}
            {...stylex.props(
              styles.column,
              make === undefined && !firstRun && styles.bare
            )}
          >
            <Greeting making={make !== undefined} />
            <div {...stylex.props(styles.ask)}>
              <Composer
                placeholder={t`Ask anything, or describe a process`}
                style={styles.box}
                {...(unavailable === undefined ? {} : { unavailable })}
                {...composer}
              />
              <ModelsUnavailableNotice
                onRetry={retry}
                why={modelsUnavailable}
              />
            </div>
            {firstRun ? (
              <HomeFirstRun
                facts={firstRunFacts}
                onPick={(text) => {
                  composer.onText(text);
                }}
              />
            ) : null}
            {make === undefined ? null : (
              <Making
                ideas={ideas}
                onPick={(text) => {
                  composer.onText(text);
                }}
              />
            )}
          </div>
        </section>
      </Backdrop>
    </>
  );
};
