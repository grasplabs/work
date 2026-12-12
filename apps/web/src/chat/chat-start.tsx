import type { Blueprint } from "@grasp-os/shared/apps";
import type { ChatMake, ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { canBuild } from "@grasp-os/shared/roles";
import { SidebarTrigger, useSidebar } from "@grasp-os/ui/components/sidebar";
import { Text } from "@grasp-os/ui/components/text";
import {
  CubeIcon,
  HouseIcon,
  Icon,
  MailIcon,
  RepeatIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { briefOf, useStartFrom } from "../brain/opportunity-drafts.ts";
import type { Session } from "../core.ts";
import type { Loaded } from "../load-from-core.tsx";
import { examplesFor } from "../make/examples.ts";
import type { MakeExample } from "../make/examples.ts";
import { BlueprintIdeas, WorkflowIdeas } from "../make/make-ideas.tsx";
import { pageTransitionAs } from "../navigation.ts";
import { useMinute } from "../use-minute.ts";
import { useLook } from "./backdrop-look.ts";
import { Backdrop } from "./backdrop/backdrop.tsx";
import { preloadThread } from "./chat-body.tsx";
import { chatLink } from "./chat-link.ts";
import { Composer } from "./composer.tsx";
import { useGlobalChat } from "./global-chat.tsx";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "./models-unavailable.tsx";
import { useAsk } from "./use-ask.ts";

// Chat's own page (routes/_shell.index.tsx): where to start, centred, with
// the box to ask in, on the person's background (their look,
// backdrop-look.ts, chosen in Settings › Appearance; sand until they
// choose), with no bar over the page, as on #2503. Plain Chat's start,
// with nothing to make and no brief, is Grasp's home: the time of day and
// the person's name over the box, and under it a few quiet ways to begin,
// left on the box's own line: two ask at once, the others open Make
// something. Asking glides the box down to the foot of
// the chat it opens (`chat-ask`, styles.css) as the greeting and the ways
// to begin fade with the page.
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

const NARROW = media.maxSm;
const REDUCED = media.reducedMotion;
// A way to begin under the pointer, or in focus: its icon in ink with its words.
const STARTER_LIT = ":is(:hover, :focus-visible)";
// A starter's fill and ink come in the frame the pointer arrives and go in
// this, as the sidebar's rows do, so the fill never trails the pointer.
const STARTER_LEAVE = "70ms";
// The box's own text size: 16px on a phone or a touch screen.
const TYPING = media.maxSmOrCoarse;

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
  // Home: the greeting, the box and the ways to begin as one narrower
  // column, closer together than a page making something.
  home: { gap: space["4"], maxWidth: "42.5rem" },
  // The greeting's room over the box, a little more than the column's gap.
  greeting: { marginBlockEnd: space["3"] },
  // The box, and under it why nothing can be asked yet, across the column.
  // Asking opens the chat's page, where the box glides down to its foot
  // as the page fades (`chat-ask`, styles.css), rather than fade out here
  // and in at another place.
  ask: {
    display: "grid",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
  },
  // The ways to begin: borderless rows, one under the other, on the box's
  // own line: each icon under the box's +, its words where the box's
  // words start.
  starters: {
    display: "grid",
    justifyItems: "start",
    gap: `calc(${space["1"]} / 2)`,
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // Each row's room: as wide as its words, never past the column.
  starterItem: { display: "flex", maxWidth: "100%", minWidth: 0 },
  starter: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["3"],
    maxWidth: "100%",
    // A step under the box's row, for words the box's own size.
    height: `calc(${space["8"]} + ${space["1"]})`,
    paddingInline: space["4"],
    borderWidth: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      [STARTER_LIT]: `color-mix(in oklch, ${colors.foreground} 6%, transparent)`,
    },
    // The icon's ink: quiet at rest, the words' own once the row is lit.
    color: {
      default: colors.mutedForeground,
      [STARTER_LIT]: colors.foreground,
    },
    // The words as the box writes what is typed, at its weight.
    fontFamily: font.sans,
    fontSize: { default: size.messageText, [TYPING]: size.inputTextTouch },
    lineHeight: size.messageTextLine,
    fontWeight: font.weightNormal,
    textAlign: "start",
    whiteSpace: "nowrap",
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: STARTER_LEAVE,
      [STARTER_LIT]: "0s",
      [REDUCED]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  // The words a step stronger than the icon at rest, in ink once lit.
  starterWords: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: {
      default: `color-mix(in oklch, ${colors.foreground} 72%, ${colors.mutedForeground})`,
      [stylex.when.ancestor(STARTER_LIT)]: colors.foreground,
    },
    transitionProperty: "color",
    transitionDuration: {
      default: STARTER_LEAVE,
      [stylex.when.ancestor(STARTER_LIT)]: "0s",
      [REDUCED]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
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

/** The part of the day an hour falls in, for the greeting. */
const partOfDay = (hour: number): "morning" | "afternoon" | "evening" => {
  if (hour >= 5 && hour < 12) {
    return "morning";
  }
  return hour >= 12 && hour < 18 ? "afternoon" : "evening";
};

/**
 * Home's greeting: the part of the day, and the person's first name where
 * they have one, in the page's serif title.
 */
const HomeGreeting = ({ fullName }: { fullName: string }) => {
  const { t } = useLingui();
  const part = partOfDay(useMinute().getHours());
  const name = fullName.trim().split(/\s+/u)[0] ?? "";
  const greetings = {
    morning: name === "" ? t`Good morning` : t`Good morning, ${name}`,
    afternoon: name === "" ? t`Good afternoon` : t`Good afternoon, ${name}`,
    evening: name === "" ? t`Good evening` : t`Good evening, ${name}`,
  };
  return (
    <h1 id="new-chat" {...stylex.props(styles.title, styles.greeting)}>
      {greetings[part]}
    </h1>
  );
};

/** One way to begin: a quiet row, its icon the one the sidebar gives what it opens. */
const Starter = ({
  icon,
  onClick,
  children,
}: {
  icon: IconData;
  onClick: () => void;
  children: ReactNode;
}) => (
  <li {...stylex.props(styles.starterItem)}>
    <button
      type="button"
      onClick={onClick}
      {...stylex.props(stylex.defaultMarker(), styles.starter, focusRing)}
    >
      <Icon icon={icon} />
      <span {...stylex.props(styles.starterWords)}>{children}</span>
    </button>
  </li>
);

/**
 * Ways to begin, under Home's box: two that ask at once, in a new chat,
 * a question whole on its own, never written into the box; and, for who
 * builds, Make something's two ways in.
 */
const WaysToBegin = ({
  builds,
  onAsk,
}: {
  builds: boolean;
  onAsk: (question: string) => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  return (
    <ul aria-label={t`Ways to begin`} {...stylex.props(styles.starters)}>
      <Starter
        icon={HouseIcon}
        onClick={() => {
          onAsk(
            t`Catch me up on what happened this week and what needs my attention.`
          );
        }}
      >
        <Trans>Catch me up</Trans>
      </Starter>
      <Starter
        icon={MailIcon}
        onClick={() => {
          onAsk(
            t`Help me draft an email. Ask me who it is for and what it should say.`
          );
        }}
      >
        <Trans>Draft an email</Trans>
      </Starter>
      {builds ? (
        <>
          <Starter
            icon={CubeIcon}
            onClick={() => {
              void navigate({ to: "/", search: { make: "app" } });
            }}
          >
            <Trans>Build an App</Trans>
          </Starter>
          <Starter
            icon={RepeatIcon}
            onClick={() => {
              void navigate({ to: "/", search: { make: "workflow" } });
            }}
          >
            <Trans>Automate a process</Trans>
          </Starter>
        </>
      ) : null}
    </ul>
  );
};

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
}: {
  make: ChatMake | undefined;
  ideas: Loaded<MakeIdeas> | undefined;
  /** The opportunity whose brief the box starts with, once read. */
  opportunity?: Promise<Loaded<Opportunity | undefined>> | undefined;
  /** That opportunity's ID, whose draft the box keeps. */
  opportunityId?: string | undefined;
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
  const navigate = useNavigate();
  const { composer, ask } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      // The chat's own page (chat-link.ts), as soon as the chat is there,
      // the question shown in it as it goes.
      onChat: (chatId) => {
        void navigate({ ...chatLink(chatId), ...pageTransitionAs("chat-ask") });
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
  const home = make === undefined && opportunityId === undefined;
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
              make === undefined && styles.bare,
              home && styles.home
            )}
          >
            {home ? (
              <HomeGreeting fullName={identity.name} />
            ) : (
              <Greeting making={make !== undefined} />
            )}
            <div
              // The box that glides to the chat's foot (`chat-ask`, styles.css).
              data-slot="chat-start-ask"
              {...stylex.props(styles.ask)}
            >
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
            {home ? (
              <WaysToBegin
                builds={canBuild(identity.role)}
                onAsk={(question) => {
                  // Asked for the person, not from the box: what they
                  // typed stays theirs, and goes with the chat it opens.
                  void ask(question);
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
