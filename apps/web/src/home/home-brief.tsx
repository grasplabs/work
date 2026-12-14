import type {
  HomeBrief,
  HomeBriefEntry,
  HomeBriefView,
} from "@grasp-os/shared/home-preferences";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  ClipboardListIcon,
  Icon,
  PencilIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useRef, useState } from "react";

import { useAskInChat } from "../chat/global-chat.tsx";
import type { Integration } from "../connections/integrations.ts";
import { ErrorText } from "../error-text.tsx";
import {
  formatDateTime,
  formatList,
  formatSince,
  formatTime,
} from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useAdmin } from "../use-admin.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { SetUpHome } from "./first-account.tsx";

// The person's day on Home (core's home-brief.ts): made when they press
// for it, never on its own, from what Grasp synced from the apps they
// chose in Home's setup. Laid out as the day: today's meetings, tomorrow's,
// mail that waits for their answer, then anything else worth knowing; one
// line each, who or what and a meeting's time, quietly. Each line has one
// action at its end: Prepare for a meeting, Draft a reply to a mail, Plan
// a meeting for the rest. It puts its question in the chat's box beside
// Home, whole, for the person to read and send, as a card's Ask in chat
// does (`useAskInChat`): a line's words are the model's, made of what
// others wrote, so nothing is sent unread. Its words are shown as text
// only: never Markdown, never a link. Only a brief made today is the
// day's; an older one is made again.
//
// Its heading keeps one line; its buttons, making it and Preferences (the
// setup, always there, in one place so an open setup stays open), sit
// beside it at its right where the column has room for the heading and
// both in the longest language (German, about 29rem), else on their own
// line under it, at its left.
// Its first read comes with the page (`readBrief`, in Home's loader), so
// the page's first paint already has the day and nothing under it moves
// when it comes. A brief made from no app reads as none.
// Under it, one line says where the brief stands, never cut: it didn't
// load (with Try again); making it failed; no app is
// chosen (Make says why it can't be pressed, Preferences beside it is the
// fix); there's no AI provider (an admin gets the way to connect one); it
// is being made since before this visit (with Try again, as nothing reads
// it again on its own) or by the person now; none was made today; some
// chosen apps couldn't be
// read; an app isn't synced yet; or when it was made, and that it had
// nothing new to show. Where a name makes it long, it wraps to a second
// line rather than be cut. Once a Make the person started settles, its line
// is said once to a screen reader, unless Preferences closed meanwhile. The
// brief and what was chosen are read together, with the page and on Try
// again, either failing being the line that didn't load, which never fails
// the page. Each time the setup closes both are read again: only the
// newest read may change what is shown, and one that fails keeps it.

const styles = stylex.create({
  brief: { display: "grid", rowGap: space["2"] },
  // The heading on its own line, its buttons under it, until the column
  // has room for all three on one line in every language.
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minBlockSize: size.controlSm,
  },
  title: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: { default: "100%", "@container (width >= 30rem)": "auto" },
  },
  // Where both don't fit on a line, each button keeps its own line, whole.
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The line and its Try again, which wraps under it where it must.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
  grow: { flexGrow: 1, minWidth: 0 },
  // The day under the line, as far from it as its groups are from each
  // other across their hairline.
  day: { display: "grid", rowGap: space["2"], marginBlockStart: space["2"] },
  group: { display: "grid", rowGap: space["1"] },
  rows: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "flex",
    alignItems: "center",
    columnGap: space["2"],
    minWidth: 0,
    minHeight: space["8"],
  },
  // A meeting's time today or tomorrow, in figures of one width at one
  // width, so the titles under each other start at one edge.
  time: {
    flexShrink: 0,
    width: "8ch",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  // The action's two forms, one shown by the brief's column (Home's left
  // column is the container): a labelled pill from 24rem, where the
  // longest label (es "Planificar una reunión", ~180px) leaves the words
  // at least half the row; below, a round button with its mark at
  // Damsko's largest round size, the touch target's, the row growing to it.
  wideOnly: {
    flexShrink: 0,
    display: { default: "none", "@container (width >= 24rem)": "inline-flex" },
  },
  narrowOnly: {
    flexShrink: 0,
    display: { default: "inline-flex", "@container (width >= 24rem)": "none" },
  },
});

/**
 * Whether an app is chosen for the brief: core lists only the chosen apps
 * the person may still read (home-rpc.ts), so one read says it.
 */
const readChosen = async (
  core: Parameters<typeof loadFromCore>[0],
  left?: AbortSignal
): Promise<boolean | undefined> => {
  const read = await loadFromCore(
    core,
    async (session) => await session.home.preferences(),
    left
  );
  return read.state === "ready"
    ? read.data.preferences.enabledConnectionIds.length > 0
    : undefined;
};

/** The brief and whether an app is chosen, read together, or that either failed. */
export type BriefRead = { view: HomeBriefView; chosen: boolean } | "failed";

/**
 * The brief and whether an app is chosen, read together: Home's loader
 * reads them with the page, Try again and a closed setup again. Given
 * `left`, the page's signal that it was left.
 */
export const readBrief = async (
  core: Parameters<typeof loadFromCore>[0],
  left?: AbortSignal
): Promise<BriefRead> => {
  const [read, chosen] = await Promise.all([
    loadFromCore(core, async (session) => await session.home.brief(), left),
    readChosen(core, left),
  ]);
  return read.state === "ready" && chosen !== undefined
    ? { view: read.data, chosen }
    : "failed";
};

/** The day after `day`, at the same hour. */
const dayAfter = (day: Date): Date => {
  const next = new Date(day);
  next.setDate(next.getDate() + 1);
  return next;
};

/** Whether `a` and `b` fall on the same day where the person is. */
const sameDay = (a: Date, b: Date): boolean =>
  a.toDateString() === b.toDateString();

/** A brief's entries in the day's groups: meetings by their day, then mail, then the rest. */
const groupsOf = (entries: readonly HomeBriefEntry[], now: Date) => {
  const timed = entries
    .filter(({ kind, at }) => kind === "meeting" && at !== null)
    .toSorted((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
  const on = (day: Date) =>
    timed.filter(({ at }) => sameDay(new Date(at ?? ""), day));
  const today = on(now);
  const tomorrow = on(dayAfter(now));
  const placed = new Set([...today, ...tomorrow]);
  return {
    today,
    tomorrow,
    replies: entries.filter(({ kind }) => kind === "reply"),
    // A meeting of another day, or one with no time, is worth knowing.
    rest: entries.filter(
      (entry) => entry.kind !== "reply" && !placed.has(entry)
    ),
  };
};

/** Asks in the chat beside Home: its box takes the question, for the person to send. */
type Ask = NonNullable<ReturnType<typeof useAskInChat>>;

/** One line's action: its words, its mark, its full name and the question it asks. */
interface RowAction {
  label: string;
  icon: typeof ClipboardListIcon;
  /** Its accessible name: that it asks in the chat, about what, and from where. */
  named: string;
  question: string;
}

/**
 * The action at a line's end, built from the line Home shows and nothing
 * else it was made from: Prepare for a meeting, Draft a reply to a mail,
 * Plan a meeting for the rest. A meeting's day and time stand in brackets
 * after its title, outside the sentence, as the box shows them.
 */
const useActionOf = () => {
  const { t } = useLingui();
  return (entry: HomeBriefEntry, from: string): RowAction => {
    const { kind, text, at } = entry;
    const known = from.length > 0;
    if (kind === "meeting") {
      const when = at === null ? "" : formatDateTime(at);
      return {
        label: t`Prepare`,
        icon: ClipboardListIcon,
        named: known
          ? t`Ask in chat: prepare for “${text}”, from ${from}`
          : t`Ask in chat: prepare for “${text}”`,
        question:
          when.length === 0
            ? t`Prepare me for the meeting “${text}”. Find what I need to know in my calendar and mail, and list it briefly.`
            : t`Prepare me for the meeting “${text}” (${when}). Find what I need to know in my calendar and mail, and list it briefly.`,
      };
    }
    if (kind === "reply") {
      return {
        label: t`Draft a reply`,
        icon: PencilIcon,
        named: known
          ? t`Ask in chat: draft a reply to “${text}”, from ${from}`
          : t`Ask in chat: draft a reply to “${text}”`,
        question: t`Draft a reply to the mail “${text}”. Find it in my mail and write a draft for me to check. Don't send anything.`,
      };
    }
    return {
      label: t`Plan a meeting`,
      icon: CalendarIcon,
      named: known
        ? t`Ask in chat: plan a meeting about “${text}”, from ${from}`
        : t`Ask in chat: plan a meeting about “${text}”`,
      question: t`Plan a meeting about “${text}”. Find a time that works in my calendar and draft the invitation for me to check. Don't send anything.`,
    };
  };
};

/**
 * One line of the day: in today's and tomorrow's meetings its time first,
 * at a fixed width so the titles line up as an agenda's, then its words,
 * the only part that may end in an ellipsis, then its one action, which
 * the chat's question names in full. The action is a labelled pill where
 * the column has room for the longest label beside half a row of words,
 * else a round button with its mark, named alike; a list never mixes the
 * two. Its tooltip keeps one line: where the line came from beside the
 * pill's words, the action's words over the mark. Its name says it all.
 * Without the chat (no provider for it), a line is its words alone.
 */
const BriefRow = ({
  entry,
  timed,
  from,
  ask,
}: {
  entry: HomeBriefEntry;
  /** Its group shows a meeting's time: today's and tomorrow's. */
  timed: boolean;
  /** Where it came from, by the apps' names. */
  from: string;
  ask: Ask | undefined;
}) => {
  const { t } = useLingui();
  const actionOf = useActionOf();
  const action = actionOf(entry, from);
  const onAsk = () => {
    ask?.(action.question, entry.text);
  };
  return (
    <li {...stylex.props(styles.row)}>
      {timed && entry.at !== null ? (
        <time dateTime={entry.at} {...stylex.props(styles.time)}>
          {formatTime(entry.at)}
        </time>
      ) : null}
      <Text size="sm" style={styles.grow} truncate>
        {entry.text}
      </Text>
      {ask === undefined ? null : (
        <>
          <Button
            aria-label={action.named}
            onClick={onAsk}
            size="sm"
            style={styles.wideOnly}
            // Its words say what it does: its tooltip only where from.
            tooltip={
              from.length > 0
                ? t({
                    message: `From ${from}`,
                    context: "the apps a line of the day came from",
                  })
                : undefined
            }
            variant="ghost"
          >
            {action.label}
          </Button>
          <Button
            aria-label={action.named}
            onClick={onAsk}
            size="icon-lg"
            style={styles.narrowOnly}
            // Its mark has no words: its tooltip says them.
            tooltip={action.label}
            variant="ghost"
          >
            <Icon icon={action.icon} />
          </Button>
        </>
      )}
    </li>
  );
};

/** One of the day's groups under its title. */
const BriefGroup = ({
  title,
  timed,
  entries,
  fromOf,
  ask,
}: {
  title: string;
  /** Its meetings show their time: today's and tomorrow's. */
  timed: boolean;
  entries: readonly HomeBriefEntry[];
  fromOf: (entry: HomeBriefEntry) => string;
  ask: Ask | undefined;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.group)}>
      <Heading id={id} level={3} size="2xs">
        {title}
      </Heading>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.rows)}
      >
        {entries.map((entry, index) => (
          <BriefRow
            ask={ask}
            entry={entry}
            from={fromOf(entry)}
            // Two lines may say the same words: their place tells them apart.
            key={index}
            timed={timed}
          />
        ))}
      </ul>
    </section>
  );
};

/** Where the brief stands, as its one line says it. */
interface Standing {
  /** `retry` comes with Try again in its line, which reads the brief again. */
  kind: "retry" | "failed" | "provider" | "quiet";
  words: string;
}

/** The brief, if it was made today: only that one is the day's. */
const madeToday = (view: HomeBriefView, now: Date): HomeBrief | null =>
  view.brief !== null &&
  sameDay(new Date(view.brief.madeAt), now) &&
  // One made from no app at all reads nothing of the day: none, so an app
  // chosen since makes one, and none chosen says so first.
  (view.brief.sources.length > 0 || view.brief.unreachable > 0)
    ? view.brief
    : null;

/** A line that only says where the brief stands. */
const quiet = (words: string): Standing => ({ kind: "quiet", words });

/** Where the brief stands: what its one line says. */
const useStanding = () => {
  const { t } = useLingui();
  return ({
    view,
    none,
    admin,
    failure,
    busy,
    now,
  }: {
    view: HomeBriefView | "failed";
    /** No app is chosen for it to read. */
    none: boolean;
    admin: boolean;
    failure: string | undefined;
    /** The person's own Make is under way. */
    busy: boolean;
    now: Date;
  }): Standing => {
    if (view === "failed") {
      return { kind: "retry", words: t`This didn't load` };
    }
    if (failure !== undefined) {
      return { kind: "failed", words: failure };
    }
    if (none) {
      return quiet(t`No apps chosen yet.`);
    }
    if (!view.canMake) {
      return admin
        ? { kind: "provider", words: t`Connect an AI provider` }
        : quiet(t`Your company has no AI provider yet.`);
    }
    // Being made by the person now: over a brief shown today too, which
    // stays shown under the line.
    if (busy) {
      return quiet(t`Your brief is being made. Wait a moment.`);
    }
    // Being made since before this visit: nothing reads it again on its
    // own, so the line offers to.
    if (view.making) {
      return {
        kind: "retry",
        words: t`Your brief is being made. Wait a moment.`,
      };
    }
    const brief = madeToday(view, now);
    if (brief === null) {
      return quiet(t`No brief made today yet.`);
    }
    // What it couldn't read comes first: "nothing new" must never stand
    // for an app it didn't reach, or one Grasp hasn't synced yet.
    const { unreachable } = brief;
    if (unreachable > 0) {
      return quiet(
        plural(unreachable, {
          one: "One of your apps couldn't be read.",
          other: "# of your apps couldn't be read.",
        })
      );
    }
    const unsynced = brief.sources.flatMap(({ name, synced }) =>
      synced ? [] : [name]
    );
    if (unsynced.length > 0) {
      const names = formatList(unsynced);
      return quiet(t`Grasp hasn't synced ${names} yet.`);
    }
    const when = formatSince(brief.madeAt, now);
    return quiet(
      brief.entries.length === 0
        ? t`Made ${when}, with nothing new to show.`
        : t`Made ${when} from your apps.`
    );
  };
};

/** The one line under the heading, drawn as its standing asks. */
const StandingLine = ({
  standing,
  retrying,
  onRetry,
}: {
  standing: Standing;
  /** Try again's read is out: the line stays as it was until it answers. */
  retrying: boolean;
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  if (standing.kind === "failed") {
    return <ErrorText>{standing.words}</ErrorText>;
  }
  if (standing.kind === "provider") {
    return (
      <TextLink asChild variant="plain">
        <Link to="/settings/ai-providers">{standing.words}</Link>
      </TextLink>
    );
  }
  if (standing.kind === "retry") {
    return (
      <div {...stylex.props(styles.line)}>
        <Text color="muted" size="sm">
          {standing.words}
        </Text>
        <Button
          onClick={onRetry}
          size="sm"
          status={retrying ? "loading" : "idle"}
          variant="link"
        >
          {t`Try again`}
        </Button>
      </div>
    );
  }
  return (
    <Text color="muted" size="sm">
      {standing.words}
    </Text>
  );
};

/** A brief made today, as the day: its groups, each line with its one action. */
const BriefDay = ({
  brief,
  now,
  ask,
}: {
  brief: HomeBrief;
  now: Date;
  ask: Ask | undefined;
}) => {
  const { t } = useLingui();
  const sources = new Map(
    brief.sources.map(({ connectionId, name }) => [connectionId, name])
  );
  const fromOf = ({ cites }: HomeBriefEntry): string =>
    formatList([
      ...new Set(
        cites.flatMap(({ connectionId }) => {
          const name = sources.get(connectionId);
          return name === undefined ? [] : [name];
        })
      ),
    ]);
  const groups = groupsOf(brief.entries, now);
  // Only the groups with something in them, a hairline between each two.
  // Only today's and tomorrow's show a meeting's time on its line: a
  // meeting of another day is worth knowing, its day and time in its
  // question.
  const shown = [
    { title: t`Today's meetings`, timed: true, entries: groups.today },
    { title: t`Tomorrow's meetings`, timed: true, entries: groups.tomorrow },
    {
      title: t`Waiting for your answer`,
      timed: false,
      entries: groups.replies,
    },
    { title: t`Also worth knowing`, timed: false, entries: groups.rest },
  ].filter(({ entries }) => entries.length > 0);
  return (
    <div {...stylex.props(styles.day)}>
      {shown.map(({ title, timed, entries }, index) => (
        <Fragment key={title}>
          {index === 0 ? null : <Separator decorative />}
          <BriefGroup
            ask={ask}
            entries={entries}
            fromOf={fromOf}
            timed={timed}
            title={title}
          />
        </Fragment>
      ))}
    </div>
  );
};

/**
 * Makes the brief: unpressable, saying why, with no app chosen or no AI
 * provider; busy only while it could be pressed.
 */
const MakeBrief = ({
  view,
  remade,
  none,
  busy,
  onMake,
}: {
  view: HomeBriefView;
  /** A brief is shown, so this makes a new one. */
  remade: boolean;
  none: boolean;
  busy: boolean;
  onMake: () => void;
}) => {
  const { t } = useLingui();
  const admin = useAdmin();
  let cannot: string | undefined;
  if (none) {
    cannot = t`Choose an app in Preferences first.`;
  } else if (!view.canMake) {
    cannot = admin
      ? t`Your company has no AI provider yet.`
      : t`Your company has no AI provider yet. Ask an admin to connect one.`;
  }
  return (
    <Button
      disabled={cannot !== undefined}
      focusableWhenDisabled={cannot !== undefined}
      onClick={onMake}
      size="sm"
      status={
        cannot === undefined && (busy || view.making) ? "loading" : "idle"
      }
      tooltip={cannot}
      variant="outline"
    >
      {remade ? t`Make a new brief` : t`Make a brief`}
    </Button>
  );
};

export const HomeBriefSection = ({
  identity,
  suites,
  first,
}: {
  identity: Identity;
  suites: readonly Integration[];
  /** What the page's own read found (`readBrief`): what is shown first. */
  first: BriefRead;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const admin = useAdmin();
  const titled = useId();
  const standingOf = useStanding();
  const now = useMinute();
  const ask = useAskInChat();
  const [view, setView] = useState<HomeBriefView | "failed">(
    first === "failed" ? "failed" : first.view
  );
  const [chosen, setChosen] = useState<boolean | undefined>(
    first === "failed" ? undefined : first.chosen
  );
  // The line said once a Make the person started settles, kept as it was
  // then: a later render never says it again.
  const [said, setSaid] = useState("");
  // Whether that Make's line is still to be said. Closing Preferences
  // meanwhile stops it: what is chosen may have changed under it.
  const saying = useRef(false);
  // Reads since the page's: only the newest may change what is shown.
  const asked = useRef(0);
  const [retrying, setRetrying] = useState(false);
  const { busy, failure, run, clear } = useCoreAction();
  // Try again: both read again, together; either failing is the failed
  // line. The line stays as it was until the read answers.
  const retry = async () => {
    asked.current += 1;
    const mine = asked.current;
    setRetrying(true);
    const both = await readBrief(core);
    setRetrying(false);
    if (mine === asked.current) {
      setView(both === "failed" ? "failed" : both.view);
      setChosen(both === "failed" ? undefined : both.chosen);
    }
  };
  // Preferences closed: both read again, the newest read only kept, and a
  // read that fails keeps what was shown.
  const refresh = async () => {
    asked.current += 1;
    const mine = asked.current;
    const [read, chosenNow] = await Promise.all([
      loadFromCore(core, async (session) => await session.home.brief()),
      readChosen(core),
    ]);
    if (mine !== asked.current) {
      return;
    }
    if (read.state === "ready") {
      setView(read.data);
    }
    if (chosenNow !== undefined) {
      setChosen(chosenNow);
    }
  };
  const make = async () => {
    saying.current = true;
    setSaid("");
    const made = await run(async (session) => await session.home.makeBrief());
    if (made === undefined) {
      return;
    }
    setView(made);
    const line = standingOf({
      view: made,
      none: false,
      admin,
      failure: undefined,
      busy: false,
      now: new Date(),
    });
    if (saying.current && line.kind === "quiet") {
      setSaid(line.words);
    }
    saying.current = false;
  };
  const shown = view === "failed" ? undefined : view;
  const none = chosen === false;
  const brief = none || shown === undefined ? null : madeToday(shown, now);
  const standing = standingOf({ view, none, admin, failure, busy, now });
  return (
    <section
      aria-labelledby={`${titled}-title`}
      {...stylex.props(styles.brief)}
    >
      <div {...stylex.props(styles.head)}>
        <Heading
          id={`${titled}-title`}
          level={2}
          size="2xs"
          style={styles.title}
        >
          {t`Your brief`}
        </Heading>
        <div {...stylex.props(styles.actions)}>
          {shown === undefined ? null : (
            <MakeBrief
              busy={busy}
              none={none}
              onMake={() => {
                void make();
              }}
              remade={brief !== null}
              view={shown}
            />
          )}
          <SetUpHome
            identity={identity}
            label={t`Preferences`}
            onClosed={() => {
              clear();
              saying.current = false;
              setSaid("");
              void refresh();
            }}
            size="sm"
            suites={suites}
            variant="ghost"
          />
        </div>
      </div>
      <StandingLine
        onRetry={() => {
          void retry();
        }}
        retrying={retrying}
        standing={standing}
      />
      {brief === null ? null : <BriefDay ask={ask} brief={brief} now={now} />}
      {/* The settled line, said once after a Make they started, unless Preferences closed meanwhile: a failure says itself. */}
      <output aria-live="polite" {...stylex.props(visuallyHidden)}>
        {said}
      </output>
    </section>
  );
};
