import type { Blueprint } from "@grasp-os/shared/apps";
import type { ChatMake, ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { canBuild } from "@grasp-os/shared/roles";
import { Heading } from "@grasp-os/ui/components/heading";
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
  font,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Link,
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { briefOf, useStartFrom } from "../brain/opportunity-drafts.ts";
import type { Session } from "../core.ts";
import { useOwnSidebarTrigger } from "../frame/header-presence.tsx";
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
import { useChatList } from "./chat-list.ts";
import { openedStarting } from "./chat-starts.ts";
import { boxOff, Composer, lacksModel } from "./composer.tsx";
import { useGlobalChat } from "./global-chat.tsx";
import { useFirstStarters } from "./home-first-run.ts";
import type { HomeStarterLink } from "./home-starters.ts";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "./models-unavailable.tsx";
import { useAsk } from "./use-ask.ts";

// Chat's own page (routes/_shell.index.tsx): where to start, with the box
// to ask in, centred, with no bar over the page, as on #2503. Asking
// glides the box down to the foot of the chat it opens (`chat-ask`,
// styles.css) as the rest fades with the page.
// Chat and Make something share the account background chosen in Settings
// › Appearance. Make something (`?make=app` or `?make=workflow`) adds
// what to get done, how to say it and
// ideas to start from under the box (make/make-ideas.tsx), the blueprints for
// an App, a few starting sentences for a workflow; the first question
// starts the chat with what to make (`ChatMake`), which the chat keeps.
// From an opportunity an admin drafts (`opportunity`, GRA-1751), the box
// starts with its brief (brain/opportunity-drafts.ts) for them to change
// and send: nothing is asked until they do. Asking starts a new chat in
// Grasp's one chat (global-chat.tsx), which opens full screen over the
// page with the answer coming in, as on every other page.
// Plain Chat's start, with nothing to make and no brief, is Grasp's home:
// the time of day and the person's name; then the box, one line until what is typed needs
// more, in the middle of the page, and a row of ways to begin under that
// (Home).

const NARROW = media.maxSm;

const REDUCED = media.reducedMotion;
// A way to begin under the pointer, or in focus: its icon and words in ink.
const STARTER_LIT = ":is(:hover, :focus-visible):not(:disabled)";
// A starter's ink comes in the frame the pointer arrives and goes in this,
// as the sidebar's rows do, so it never trails the pointer.
const STARTER_LEAVE = "70ms";
// Where the box's + stands in its row: the capsule's own inset, then half
// of what its button has round its icon (Damsko's compact PromptInput).
const PLUS_ROOM = `(${size.controlSm} - ${size.iconSm}) / 2`;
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
  // Asking opens the chat's page, where the box glides down to its foot
  // as the page fades (`chat-ask`, styles.css), rather than fade out here
  // and in at another place.
  ask: { display: "grid", gap: space["2"], width: "100%", minWidth: 0 },
  // On Home, one line, narrower than the column: a focused bar under the
  // greeting rather than a band across the page.
  homeAsk: { maxWidth: "38rem" },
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
  // Home's column, as tall as the screen, in three rows: the greeting at
  // the foot of the first, the box in the second and what is under it at
  // the head of the third, close together as one group. The first and last
  // share what room is left, so the box stands in the middle of the page
  // (a little above it, by the column's padding at its foot) whatever is
  // under it; where the window is too low for that, the first row keeps
  // the greeting whole and the box goes only as far down as it needs.
  homeColumn: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "1fr auto 1fr",
    alignItems: "start",
    justifyItems: "center",
    flexGrow: 1,
    flexBasis: 0,
    minHeight: 0,
    gap: space["4"],
    maxWidth: "52rem",
  },
  // The greeting, centred also when a long name takes it onto a second
  // line.
  hero: {
    display: "grid",
    justifyItems: "center",
    alignSelf: "end",
    width: "100%",
    minWidth: 0,
    textAlign: "center",
  },
  // The greeting's room over the box, a little more than the column's gap;
  // its type is Heading's.
  greeting: { marginBlockEnd: space["3"] },
  // The ways to begin: bare rows, one under the other, the box's whole
  // width each, on the box's own lines: each icon's middle under the +'s,
  // its words where the box's placeholder starts.
  starters: {
    display: "grid",
    // Reserve all four rows while history and first-visit choices load.
    gridTemplateRows: `repeat(4, calc(${space["8"]} + ${space["1"]}))`,
    gap: `calc(${space["1"]} / 2)`,
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  starterItem: { display: "flex", minWidth: 0 },
  // A row, its whole width the target, with no fill: lit, its icon and
  // words step from the quiet ink to the words' own.
  starter: {
    display: "flex",
    alignItems: "center",
    // From the icon's end to where the box's words start: the rest of the
    // +'s button, the row's gap and the text's own inset.
    gap: `calc(${PLUS_ROOM} + ${space["2"]} + ${space["1"]})`,
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    paddingBlock: 0,
    paddingInlineStart: `calc(${space["2"]} + ${PLUS_ROOM})`,
    paddingInlineEnd: space["4"],
    borderWidth: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      [STARTER_LIT]: colors.foreground,
    },
    // Off with the box: there, as quiet as Damsko's other off controls.
    opacity: { default: null, ":disabled": size.opacityDisabled },
    // The words as the box writes what is typed, at its weight.
    fontFamily: font.sans,
    fontSize: { default: size.messageText, [TYPING]: size.inputTextTouch },
    lineHeight: size.messageTextLine,
    fontWeight: font.weightNormal,
    textAlign: "start",
    textDecoration: "none",
    whiteSpace: "nowrap",
    cursor: { default: "pointer", ":disabled": "default" },
    transitionProperty: "color",
    transitionDuration: {
      default: STARTER_LEAVE,
      [STARTER_LIT]: "0s",
      [REDUCED]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  starterWords: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // With no bar over the page: the sidebar's way back at its top corner,
  // the sidebar's round icon button as it is in the sidebar's head (no
  // ground of its own, the same fill under a pointer). It comes in as the
  // sidebar folds away and goes as it opens, on the fold's own time, so
  // the hand-over has no pop (at once with reduced motion).
  trigger: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    zIndex: 1,
    display: "flex",
    transitionProperty: "opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
  },
  // Beside the open sidebar, whose own fold is the one in reach.
  triggerAway: { opacity: 0, visibility: "hidden" },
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
  onPick: ((text: string) => void) | undefined;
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

/** Making something, the page's question: what to get done. */
const Greeting = () => (
  <h1 id="new-chat" {...stylex.props(styles.title)}>
    <Trans>What do you want to get done?</Trans>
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
 * they have one, as a page's title (Damsko's serif, at a page title's
 * size), so the box under it stays what the page is about.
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
    <Heading id="new-chat" level={1} size="lg" style={styles.greeting}>
      {greetings[part]}
    </Heading>
  );
};

const StartersPending = () => (
  <div aria-hidden="true" {...stylex.props(styles.starters, styles.homeAsk)} />
);

const Starters = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  return (
    <ul
      aria-label={t`Ways to begin`}
      {...stylex.props(styles.starters, styles.homeAsk)}
    >
      {children}
    </ul>
  );
};

type StarterProps = { icon: IconData; children: ReactNode } & (
  | { link: HomeStarterLink }
  | { disabled?: boolean; onClick: () => void }
);

/** A question or a link, each with the whole row as its target. */
const Starter = (props: StarterProps) => {
  const row = stylex.props(styles.starter, focusRing);
  const words = (
    <>
      <Icon icon={props.icon} />
      <span {...stylex.props(styles.starterWords)}>{props.children}</span>
    </>
  );
  let action: ReactNode;
  if ("link" in props) {
    const { link } = props;
    action =
      link.to === "/" ? (
        <Link search={link.search} to="/" {...row}>
          {words}
        </Link>
      ) : (
        <Link preload={false} to={link.to} {...row}>
          {words}
        </Link>
      );
  } else {
    action = (
      <button
        type="button"
        disabled={props.disabled}
        onClick={props.onClick}
        {...row}
      >
        {words}
      </button>
    );
  }
  return <li {...stylex.props(styles.starterItem)}>{action}</li>;
};

const FirstStarters = ({
  onPick,
}: {
  onPick: ((text: string) => void) | undefined;
}) => {
  const { i18n } = useLingui();
  const starters = useFirstStarters();
  if (!starters) {
    return <StartersPending />;
  }
  return (
    <Starters>
      {starters.map((starter) =>
        starter.kind === "prompt" ? (
          <Starter
            key={starter.key}
            icon={starter.icon}
            disabled={onPick === undefined}
            onClick={() => {
              onPick?.(i18n._(starter.prompt));
            }}
          >
            {i18n._(starter.title)}
          </Starter>
        ) : (
          <Starter key={starter.key} icon={starter.icon} link={starter}>
            {i18n._(starter.title)}
          </Starter>
        )
      )}
    </Starters>
  );
};

/**
 * Ways to begin, under Home's box: two that ask at once, in a new chat,
 * a question whole on its own, never written into the box (`onAsk`, none
 * while the box can't send); and, for who builds, Make something's two
 * ways in. A first time's starters fill the box (`onPick`).
 */
const WaysToBegin = ({
  builds,
  onAsk,
  onPick,
}: {
  builds: boolean;
  onAsk: ((question: string) => void) | undefined;
  onPick: ((text: string) => void) | undefined;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const list = useChatList();
  if (!list.loaded) {
    return <StartersPending />;
  }
  if (list.chats.length === 0 && list.archived === 0) {
    return <FirstStarters onPick={onPick} />;
  }
  return (
    <Starters>
      <Starter
        icon={HouseIcon}
        disabled={onAsk === undefined}
        onClick={() => {
          onAsk?.(
            t`Catch me up on what happened this week and what needs my attention.`
          );
        }}
      >
        <Trans>Catch me up</Trans>
      </Starter>
      <Starter
        icon={MailIcon}
        disabled={onAsk === undefined}
        onClick={() => {
          onAsk?.(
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
    </Starters>
  );
};

/** Under the box, making something: how to say it, then the ideas to start from. */
const Making = ({
  ideas,
  onPick,
}: {
  ideas: Loaded<MakeIdeas> | undefined;
  onPick: ((text: string) => void) | undefined;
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
 * Whether a starter or an idea may fill the box: only while it is on, and
 * empty, or holds an untouched suggestion of this draft's (`picked`).
 * Restored drafts, even those with a suggestion's words, are the person's.
 */
const mayPick = ({
  off,
  typed,
  picked,
  draft,
}: {
  off: boolean;
  typed: string;
  picked: { scope: string | undefined; text: string } | undefined;
  draft: string | undefined;
}): boolean => {
  if (off) {
    return false;
  }
  return (
    typed.trim() === "" || (picked?.text === typed && picked.scope === draft)
  );
};

/**
 * The opportunity whose brief may fill the box: once the models are read
 * and the box is on; none while off (no AI provider), until one is.
 */
const briefOnceOn = <T,>(
  opportunity: T | undefined,
  offered: unknown,
  off: boolean
): T | undefined => (offered === undefined || off ? undefined : opportunity);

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
  const look = useLook();
  // The column the backdrop keeps clear of.
  const column = useRef<HTMLDivElement>(null);
  // With no bar over the page, the sidebar's trigger where the sidebar is away.
  useOwnSidebarTrigger();
  const { state, isMobile } = useSidebar();
  const away = isMobile || state === "collapsed";
  const unavailable = unavailableText(modelsUnavailable);
  const navigate = useNavigate();
  const scope = startDraft({ opportunityId, make });
  const { composer, ask } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      // The chat's own page (chat-link.ts), as soon as the chat is there,
      // the question shown in it as it goes, and its title coming
      // (chat-title.tsx).
      onChat: (chatId) => {
        openedStarting(chatId);
        void navigate({ ...chatLink(chatId), ...pageTransitionAs("chat-ask") });
      },
      ...(make === undefined ? {} : { make }),
      ...scope,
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
  // With no AI provider the box is off (`NoProviderBox`): nothing writes
  // into its draft, no starter, idea or brief, until one is connected.
  const off = boxOff(offered, composer.model);
  // Only an untouched suggestion in this box can replace another.
  const [picked, setPicked] = useState<{
    scope: string | undefined;
    text: string;
  }>();
  const canPick = mayPick({ off, typed, picked, draft: scope.draft });
  const pick = (text: string) => {
    setPicked({ scope: scope.draft, text });
    onText(text);
  };
  // The opportunity's brief, once read, fills the box, unless the person
  // left a draft of it (edited) to come back to.
  const kind = make?.kind;
  useStartFrom(briefOnceOn(opportunity, offered, off), (read) => {
    if (kind !== undefined && typed === "") {
      onText(briefOf(read, kind, i18n));
    }
  });
  // The frame's control, outside the backdrop, as #2503's frame draws its
  // menu button over the page: in the page's own mode, never turned dark
  // with what stands on a scene.
  const trigger = (
    <span
      inert={!away}
      {...stylex.props(styles.trigger, !away && styles.triggerAway)}
    >
      <SidebarTrigger />
    </span>
  );
  const home = make === undefined && opportunityId === undefined;
  const box = (
    <div
      // The box that glides to the chat's foot (`chat-ask`, styles.css).
      data-slot="chat-start-ask"
      {...stylex.props(styles.ask, home && styles.homeAsk)}
    >
      <Composer
        placeholder={t`Ask anything, or describe a process`}
        style={styles.box}
        {...(unavailable === undefined ? {} : { unavailable })}
        {...composer}
        onText={(text) => {
          setPicked(undefined);
          onText(text);
        }}
      />
      <ModelsUnavailableNotice onRetry={retry} why={modelsUnavailable} />
    </div>
  );
  return (
    <>
      {trigger}
      <Backdrop clear={column} variant={look}>
        <section aria-labelledby="new-chat" {...stylex.props(styles.screen)}>
          <div
            ref={column}
            {...stylex.props(styles.column, home && styles.homeColumn)}
          >
            {home ? (
              <div {...stylex.props(styles.hero)}>
                <HomeGreeting fullName={identity.name} />
              </div>
            ) : (
              <Greeting />
            )}
            {box}
            {home ? (
              <WaysToBegin
                builds={canBuild(identity.role)}
                // Asked for the person, not from the box: what they typed
                // stays theirs. Only while the box could send: never with
                // no AI provider, or before the models are read.
                onAsk={
                  lacksModel(composer.model)
                    ? undefined
                    : (question) => {
                        void ask(question);
                      }
                }
                onPick={canPick ? pick : undefined}
              />
            ) : null}
            {make === undefined ? null : (
              <Making ideas={ideas} onPick={canPick ? pick : undefined} />
            )}
          </div>
        </section>
      </Backdrop>
    </>
  );
};
