import { canBuild } from "@grasp-os/shared/roles";
import { Heading } from "@grasp-os/ui/components/heading";
import { SidebarTrigger, useSidebar } from "@grasp-os/ui/components/sidebar";
import { Icon } from "@grasp-os/ui/lib/icons";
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
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { useOwnSidebarTrigger } from "../frame/header-presence.tsx";
import { useMinute } from "../use-minute.ts";
import { useLook } from "./backdrop-look.ts";
import { Backdrop } from "./backdrop/backdrop.tsx";
import { preloadThread } from "./chat-body.tsx";
import { useChatList } from "./chat-list.ts";
import { Composer } from "./composer.tsx";
import { useFirstStarters } from "./home-first-run.ts";
import { returningStarters } from "./home-starters.ts";
import type { HomeStarter, HomeStarterLink } from "./home-starters.ts";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "./models-unavailable.tsx";
import { StarterTip } from "./starter-tip.tsx";
import { useNewChat } from "./use-new-chat.ts";

// Chat's start, over the backdrop chosen in Appearance. A typed question
// glides the box into its chat. A starter asks its own question or links
// directly to the page it names.
const NARROW = media.maxSm;

const REDUCED = media.reducedMotion;
// A way to begin under the pointer, or in focus: its icon and words in ink.
const STARTER_LIT = ":is(:hover, :focus-visible):not([aria-disabled=true])";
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
  // The box, and under it why nothing can be asked yet, across the column.
  // Asking opens the chat's page, where the box glides down to its foot
  // as the page fades (`chat-ask`, styles.css), rather than fade out here
  // and in at another place.
  ask: { display: "grid", gap: space["2"], width: "100%", minWidth: 0 },
  // On Home, one line, narrower than the column: a focused bar under the
  // greeting rather than a band across the page.
  homeAsk: { maxWidth: "38rem" },
  box: { maxWidth: "100%" },
  // Home's column, as tall as the screen, in three rows: the greeting at
  // the foot of the first, the box in the second and what is under it at
  // the head of the third, close together as one group. The first and last
  // share what room is left, so the box stands in the middle of the page
  // (a little above it, by the column's padding at its foot) whatever is
  // under it; where the window is too low for that, the first row keeps
  // the greeting whole and the box goes only as far down as it needs.
  column: {
    width: "100%",
    paddingBottom: space["10"],
    minWidth: 0,
    fontFamily: font.sans,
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
    opacity: {
      default: null,
      ":is([aria-disabled=true])": size.opacityDisabled,
    },
    // The words as the box writes what is typed, at its weight.
    fontFamily: font.sans,
    fontSize: { default: size.messageText, [TYPING]: size.inputTextTouch },
    lineHeight: size.messageTextLine,
    fontWeight: font.weightNormal,
    textAlign: "start",
    textDecoration: "none",
    whiteSpace: "nowrap",
    cursor: { default: "pointer", ":is([aria-disabled=true])": "default" },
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
  | { reason: string | undefined; onClick: () => void }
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
  const action =
    "link" in props ? (
      <Link preload={false} to={props.link.to} {...row}>
        {words}
      </Link>
    ) : (
      <StarterTip reason={props.reason} side="end">
        <button type="button" onClick={props.onClick} {...row}>
          {words}
        </button>
      </StarterTip>
    );
  return <li {...stylex.props(styles.starterItem)}>{action}</li>;
};

type Start = ReturnType<typeof useNewChat>["start"];

const Rows = ({
  starters,
  start,
}: {
  starters: readonly HomeStarter[];
  start: Start;
}) => {
  const { i18n } = useLingui();
  return (
    <Starters>
      {starters.map((starter) =>
        starter.kind === "prompt" ? (
          <Starter
            key={starter.key}
            icon={starter.icon}
            reason={start.reason}
            onClick={() => start.send?.(i18n._(starter.prompt), starter.make)}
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

const FirstStarters = ({ start }: { start: Start }) => {
  const starters = useFirstStarters();
  return starters ? (
    <Rows starters={starters} start={start} />
  ) : (
    <StartersPending />
  );
};

const WaysToBegin = ({ builds, start }: { builds: boolean; start: Start }) => {
  const list = useChatList();
  if (!list.loaded) {
    return <StartersPending />;
  }
  return list.chats.length === 0 && list.archived === 0 ? (
    <FirstStarters start={start} />
  ) : (
    <Rows starters={returningStarters(builds)} start={start} />
  );
};

export const ChatStart = () => {
  const { t } = useLingui();
  const { composer, modelsUnavailable, retry, start } = useNewChat("start");
  const { identity } = useRouteContext({ from: "/_shell" });
  const look = useLook();
  const column = useRef<HTMLDivElement>(null);
  useOwnSidebarTrigger();
  const { state, isMobile } = useSidebar();
  const away = isMobile || state === "collapsed";
  const unavailable = unavailableText(modelsUnavailable);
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
  const box = (
    <div
      // The box that glides to the chat's foot (`chat-ask`, styles.css).
      data-slot="chat-start-ask"
      {...stylex.props(styles.ask, styles.homeAsk)}
    >
      <Composer
        placeholder={t`Ask anything, or describe a process`}
        style={styles.box}
        {...(unavailable === undefined ? {} : { unavailable })}
        {...composer}
      />
      <ModelsUnavailableNotice onRetry={retry} why={modelsUnavailable} />
    </div>
  );
  return (
    <>
      {trigger}
      <Backdrop clear={column} variant={look}>
        <section aria-labelledby="new-chat" {...stylex.props(styles.screen)}>
          <div ref={column} {...stylex.props(styles.column)}>
            <div {...stylex.props(styles.hero)}>
              <HomeGreeting fullName={identity.name} />
            </div>
            {box}
            <WaysToBegin builds={canBuild(identity.role)} start={start} />
          </div>
        </section>
      </Backdrop>
    </>
  );
};
