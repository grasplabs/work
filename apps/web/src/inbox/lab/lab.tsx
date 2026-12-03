import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Card, CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { BackdropField } from "../../chat/backdrop/field.tsx";
import type { BackdropLook } from "../../chat/backdrop/look.ts";
import {
  AttioLogo,
  GmailLogo,
  SlackLogo,
  GoogleCalendarLogo,
} from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import { CleanDay } from "./clean-day.tsx";
import { labDayFor } from "./lab-day.ts";
import type { LabDay } from "./lab-day.ts";
import { PillsCompare } from "./pills-compare.tsx";
import {
  DealBody,
  DraftsBody,
  MeetingBody,
  MeetingStory,
  MessageBody,
  useMeetingTitle,
} from "./rich.tsx";
import { toolDayFor } from "./tools-day.ts";

// The Directions board (`/inbox?v=lab`): one card, crafted five ways, to
// choose how its picture meets it before it goes everywhere. Every
// variant holds the same three cards (the drafted replies, the meeting,
// the deal) with the same content (rich.tsx) and its sources as pills
// that say more when rested on (sources.tsx). The picture is one of the
// brand's own looks and follows the theme: drawn in sand on a light page,
// the reeded glass door's light on a dark one, so no card is dark on a
// light page.
//
//   1  Bleed: the picture runs to the card's top and sides, its corners
//      the card's own.
//   2  Edge light: the picture reaches in from both sides behind the
//      card's head, as the website's glass rows, clear in the middle.
//   3  Side band: the picture runs down the card's start side, the card's
//      whole height.
//   5  Clean: no picture; the app's mark on a tile at the head, a
//      neutral chip at its end, what it holds in a quiet inset panel.
//   4  The story: the picture bleeds with the card's one figure large on
//      it, and the meeting is told as the relationship so far, the people
//      large with what each cares about.
//
// A temporary page: once a variant is chosen, this goes.

const styles = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: space["12"] },
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.xl]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["10"],
    alignItems: "start",
  },
  variant: { display: "flex", flexDirection: "column", gap: space["4"] },
  // The chosen craft: a row of its own, as wide as the inbox's own column.
  wide: {
    gridColumn: "1 / -1",
    width: "100%",
    maxWidth: size.containerDefault,
  },
  intro: { display: "flex", flexDirection: "column", gap: space["1"] },
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // What a card holds, under or beside its picture.
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
    padding: space["6"],
  },
  words: { display: "flex", flexDirection: "column", gap: space["1"] },
  // The picture, clipped to the card's own corners where it meets them.
  picture: {
    position: "relative",
    isolation: "isolate",
    overflow: "hidden",
    cornerShape: radius.shape,
  },
  // 1 and 4: across the card's top, its top corners the card's.
  bleed: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    blockSize: `calc(${space["24"]} + ${space["16"]})`,
    borderStartStartRadius: radius.xl,
    borderStartEndRadius: radius.xl,
  },
  // 2: behind the card's head, its words over it; the picture fades out
  // towards the middle from both sides.
  edges: {
    borderStartStartRadius: radius.xl,
    borderStartEndRadius: radius.xl,
  },
  edgeLight: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    maskImage:
      "linear-gradient(90deg, black, transparent 38%, transparent 62%, black)",
  },
  // 3: down the start side, the card's whole height.
  side: {
    display: "grid",
    gridTemplateColumns: `${space["16"]} minmax(0, 1fr)`,
  },
  sideBand: {
    borderStartStartRadius: radius.xl,
    borderEndStartRadius: radius.xl,
  },
  figure: { color: colors.foreground },
  // The clean card's head: the mark's tile, the words, the chip at the end.
  cleanHead: {
    display: "flex",
    alignItems: "center",
    gap: space["4"],
  },
  cleanWords: { flexGrow: 1, minWidth: 0 },
  // The chip keeps its one line: the words beside it give way.
  cleanChip: { flexShrink: 0, whiteSpace: "nowrap" },
});

/** Whether the page is dark now, as theme.js sets it on the root (`dark`). */
const subscribe = (change: () => void): (() => void) => {
  const watch = new MutationObserver(change);
  watch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => {
    watch.disconnect();
  };
};
const darkNow = (): boolean =>
  document.documentElement.classList.contains("dark");
const useDark = (): boolean => useSyncExternalStore(subscribe, darkNow);

type Sand = "sand" | "dunes" | "rings";

/**
 * The picture for a card in the page's theme: by day its sand, or for
 * light at the card's edges (a side band, light from the sides) the
 * silk's dots in mint; by night
 * the glass door's light.
 */
const useLook = (sand: Sand, edges: boolean): BackdropLook => {
  const dark = useDark();
  if (dark) {
    return { backdrop: "door", pattern: "bayer", tone: "rim" };
  }
  return edges
    ? { backdrop: "dots", pattern: "bayer", tone: "mint" }
    : { backdrop: sand, pattern: "bayer", tone: "light" };
};

/** The picture itself, filling its box. */
const Field = ({ sand, edges = false }: { sand: Sand; edges?: boolean }) => {
  const look = useLook(sand, edges);
  return <BackdropField clear={undefined} look={look} />;
};

type Craft = "bleed" | "edges" | "side" | "story" | "clean";

/** A card's title and why. */
const Words = ({ title, why }: { title: string; why: string }) => (
  <div {...stylex.props(styles.words)}>
    <CardTitle>{title}</CardTitle>
    <CardDescription>{why}</CardDescription>
  </div>
);

/** One card in one craft: its picture where the craft puts it, its words, what it holds. */
const CraftCard = ({
  craft,
  sand,
  figure,
  logo,
  chip,
  title,
  why,
  children,
}: {
  craft: Craft;
  sand: Sand;
  /** The clean card's head: the app's mark on its tile, and its neutral chip. */
  logo: { mark: IconData; name: string };
  chip?: string;
  /** The card's one figure, large on the picture (the story's). */
  figure?: string;
  title: string;
  why: string;
  children: ReactNode;
}) => {
  if (craft === "clean") {
    return (
      <Card asChild padding="none">
        <li>
          <div {...stylex.props(styles.body)}>
            <div {...stylex.props(styles.cleanHead)}>
              <BrandIcon logo={logo.mark} name={logo.name} size="lg" />
              <span {...stylex.props(styles.cleanWords)}>
                <Words title={title} why={why} />
              </span>
              {chip === undefined ? null : (
                <span {...stylex.props(styles.cleanChip)}>
                  <Pill>{chip}</Pill>
                </span>
              )}
            </div>
            {children}
          </div>
        </li>
      </Card>
    );
  }
  if (craft === "side") {
    return (
      <Card asChild padding="none">
        <li>
          <div {...stylex.props(styles.side)}>
            <span
              aria-hidden="true"
              {...stylex.props(styles.picture, styles.sideBand)}
            >
              <Field edges sand={sand} />
            </span>
            <div {...stylex.props(styles.body)}>
              <Words title={title} why={why} />
              {children}
            </div>
          </div>
        </li>
      </Card>
    );
  }
  if (craft === "edges") {
    return (
      <Card asChild padding="none">
        <li>
          <div {...stylex.props(styles.picture, styles.edges)}>
            <span aria-hidden="true" {...stylex.props(styles.edgeLight)}>
              <Field edges sand={sand} />
            </span>
            <div {...stylex.props(styles.body)}>
              <Words title={title} why={why} />
            </div>
          </div>
          <div {...stylex.props(styles.body)}>{children}</div>
        </li>
      </Card>
    );
  }
  return (
    <Card asChild padding="none">
      <li>
        <span {...stylex.props(styles.picture, styles.bleed)}>
          <Field sand={sand} />
          {figure === undefined ? null : (
            <span {...stylex.props(styles.figure)}>
              <Heading level={3} size="xl">
                {figure}
              </Heading>
            </span>
          )}
        </span>
        <div {...stylex.props(styles.body)}>
          <Words title={title} why={why} />
          {children}
        </div>
      </li>
    </Card>
  );
};

/** A variant: its name, a line on its craft, and its three cards. */
const Variant = ({
  craft,
  name,
  about,
  day,
}: {
  craft: Craft;
  name: string;
  about: string;
  day: LabDay;
}) => {
  const story = craft === "story";
  const meetingTitle = useMeetingTitle(day.meeting);
  const { i18n } = useLingui();
  const tools = toolDayFor(i18n.locale);
  return (
    <section
      {...stylex.props(styles.variant, craft === "clean" && styles.wide)}
    >
      <div {...stylex.props(styles.intro)}>
        <Heading level={2} size="xs">
          {name}
        </Heading>
        <Text color="muted" size="sm">
          {about}
        </Text>
      </div>
      {craft === "clean" ? (
        <CleanDay day={day} tools={tools} />
      ) : (
        <ul aria-label={name} {...stylex.props(styles.cards)}>
          <CraftCard
            craft={craft}
            {...(story ? { figure: day.drafts.count } : {})}
            chip={day.drafts.chip}
            logo={{ mark: GmailLogo, name: "Gmail" }}
            sand="dunes"
            title={day.drafts.title}
            why={day.drafts.why}
          >
            <DraftsBody drafts={day.drafts} />
          </CraftCard>
          <CraftCard
            chip={day.message.chip}
            craft={craft}
            logo={{ mark: SlackLogo, name: "Slack" }}
            sand="rings"
            title={day.message.title}
            why={day.message.why}
          >
            <MessageBody message={day.message} />
          </CraftCard>
          <CraftCard
            craft={craft}
            {...(story ? { figure: day.meeting.time } : {})}
            chip={day.meeting.chip}
            logo={{ mark: GoogleCalendarLogo, name: "Google Calendar" }}
            sand="rings"
            title={meetingTitle}
            why={day.meeting.why}
          >
            {story ? (
              <MeetingStory meeting={day.meeting} />
            ) : (
              <MeetingBody meeting={day.meeting} />
            )}
          </CraftCard>
          <CraftCard
            craft={craft}
            {...(story ? { figure: day.deal.amount } : {})}
            logo={{ mark: AttioLogo, name: "Attio" }}
            sand="sand"
            title={day.deal.title}
            why={day.deal.why}
          >
            <DealBody deal={day.deal} />
          </CraftCard>
        </ul>
      )}
    </section>
  );
};

/** The Directions board: the four crafts, two side by side on a wide screen, one under another on a narrow one. */
export const DirectionsBoard = () => {
  const { t, i18n } = useLingui();
  const day = labDayFor(i18n.locale);
  return (
    <div {...stylex.props(styles.page)}>
      <PillsCompare day={day} />
      <div {...stylex.props(styles.board)}>
        <Variant
          about={t`A clean card: the app's mark on its tile (rest on it for the app and account), the title and a quiet line; what it holds in a quiet inset panel. Lower-priority cards stand small, one line that opens whole.`}
          craft="clean"
          day={day}
          name={t({
            message: "5. Clean",
            context: "a card craft: plain and tidy",
          })}
        />
        <Variant
          about={t`The picture runs to the card's top and sides, its corners the card's own.`}
          craft="bleed"
          day={day}
          name={t`1. Bleed`}
        />
        <Variant
          about={t`The picture reaches in from both sides behind the card's head, clear in the middle, as the website's glass rows.`}
          craft="edges"
          day={day}
          name={t`2. Edge light`}
        />
        <Variant
          about={t`The picture runs down the card's start side, its whole height.`}
          craft="side"
          day={day}
          name={t`3. Side band`}
        />
        <Variant
          about={t`The card's one figure large on the picture, and the meeting told as the story so far: the people large, then the relationship from the first call to today.`}
          craft="story"
          day={day}
          name={t`4. The story`}
        />
      </div>
    </div>
  );
};
