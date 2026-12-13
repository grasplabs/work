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
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useRef, useState } from "react";

import { useNewChat } from "../chat/use-new-chat.ts";
import type { Integration } from "../connections/integrations.ts";
import { ErrorText } from "../error-text.tsx";
import { formatList, formatSince, formatTime } from "../format.ts";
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
// line each, who or what, its time and where it came from, quietly. Each
// line has at most one action at its end, which starts a chat with its
// first prompt sent, as the Chat start's rows do (`useNewChat`): Prepare
// for a meeting, Draft a reply to a mail, Plan a meeting for the rest.
// Nothing acts until the person presses. Its words are the model's, shown
// as text only: never Markdown, never a link. Only a brief made today is
// the day's; an older one is made again.
//
// Its heading keeps one line; its buttons, making it and Preferences (the
// setup, always there, in one place so an open setup stays open), sit
// beside it, or on the next line where they don't fit, wrapping whole.
// While the first read is out, Make's place and the line's row are held
// empty, so nothing under the heading moves when it comes; only the day
// grows downward. A brief made from no app reads as none.
// Under it, one line says where the brief stands, never cut: it didn't
// load (with Try again); making it or starting a chat failed; no app is
// chosen (Make says why it can't be pressed, Preferences beside it is the
// fix); there's no AI provider (an admin gets the way to connect one); it
// is being made since before this visit (with Try again, as nothing reads
// it again on its own); none was made today; some chosen apps couldn't be
// read; an app isn't synced yet; or when it was made, and that it had
// nothing new to show. Where a name makes it long, it wraps to a second
// line rather than be cut. Once a Make the person started settles, its line
// is said once to a screen reader, unless Preferences closed meanwhile. The
// brief and what was chosen are read together, on load and on Try again,
// either failing being the line that didn't load. Each time the setup
// closes both are read again: only the newest read may change what is
// shown, and one that fails keeps it.

const styles = stylex.create({
  brief: { display: "grid", rowGap: space["2"] },
  // The heading keeps its line; where the buttons don't fit beside it,
  // they wrap to a second line rather than be cut.
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  title: { flexGrow: 1, flexShrink: 0 },
  // Where both don't fit on a line, each button keeps its own line, whole.
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // What the first read will fill, held at its size meanwhile.
  held: { visibility: "hidden" },
  heldLine: { height: font.textSmLine },
  // The line and its Try again, which wraps under it where it must.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
  grow: { flexGrow: 1, minWidth: 0 },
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
  // A meeting's time, in figures of one width at one width, so the titles
  // under each other start at one edge.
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
  // at least half the row; a round button with its mark below.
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
  core: ReturnType<typeof useCore>
): Promise<boolean | undefined> => {
  const read = await loadFromCore(
    core,
    async (session) => await session.home.preferences()
  );
  return read.state === "ready"
    ? read.data.preferences.enabledConnectionIds.length > 0
    : undefined;
};

/** The brief and whether an app is chosen, read together: undefined if either failed. */
const readBoth = async (
  core: ReturnType<typeof useCore>
): Promise<{ view: HomeBriefView; chosen: boolean } | undefined> => {
  const [read, chosen] = await Promise.all([
    loadFromCore(core, async (session) => await session.home.brief()),
    readChosen(core),
  ]);
  return read.state === "ready" && chosen !== undefined
    ? { view: read.data, chosen }
    : undefined;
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

type Start = ReturnType<typeof useNewChat>["start"];

/** One line's action: its words, its mark, its full name and the prompt it sends. */
interface RowAction {
  label: string;
  icon: typeof ClipboardListIcon;
  /** Its accessible name and tooltip: what it acts on, and from where. */
  named: string;
  prompt: string;
}

/**
 * The action at a line's end, built from the line Home shows and nothing
 * else it was made from: Prepare for a meeting, Draft a reply to a mail,
 * Plan a meeting for the rest.
 */
const useActionOf = () => {
  const { t } = useLingui();
  return (entry: HomeBriefEntry, time: string, from: string): RowAction => {
    const { kind, text } = entry;
    const known = from.length > 0;
    if (kind === "meeting") {
      return {
        label: t`Prepare`,
        icon: ClipboardListIcon,
        named: known
          ? t`Prepare for “${text}”, from ${from}`
          : t`Prepare for “${text}”`,
        prompt:
          time.length === 0
            ? t`Prepare me for the meeting “${text}”. Find what I need to know in my calendar and mail, and list it briefly.`
            : t`Prepare me for the meeting “${text}” at ${time}. Find what I need to know in my calendar and mail, and list it briefly.`,
      };
    }
    if (kind === "reply") {
      return {
        label: t`Draft a reply`,
        icon: PencilIcon,
        named: known
          ? t`Draft a reply to “${text}”, from ${from}`
          : t`Draft a reply to “${text}”`,
        prompt: t`Draft a reply to the mail “${text}”. Find it in my mail and write a draft for me to check. Don't send anything.`,
      };
    }
    return {
      label: t`Plan a meeting`,
      icon: CalendarIcon,
      named: known
        ? t`Plan a meeting about “${text}”, from ${from}`
        : t`Plan a meeting about “${text}”`,
      prompt: t`Plan a meeting about “${text}”. Find a time that works in my calendar and draft the invitation for me to check. Don't send anything.`,
    };
  };
};

/**
 * One line of the day: a meeting's time first, at a fixed width so the
 * titles line up as an agenda's, then its words, the only part that may
 * end in an ellipsis, then its one action. The action is a labelled pill
 * where the column has room for the longest label beside half a row of
 * words, else a round button with its mark, named and explained alike; a
 * list never mixes the two. Where it came from is in the action's name
 * and tooltip, not on the line.
 */
const BriefRow = ({
  entry,
  from,
  start,
}: {
  entry: HomeBriefEntry;
  /** Where it came from, by the apps' names. */
  from: string;
  start: Start;
}) => {
  const actionOf = useActionOf();
  const time = entry.at === null ? "" : formatTime(entry.at);
  const action = actionOf(entry, time, from);
  const blocked = start.reason !== undefined;
  const send = () => {
    start.send?.(action.prompt);
  };
  return (
    <li {...stylex.props(styles.row)}>
      {entry.kind === "meeting" && time.length > 0 ? (
        <time dateTime={entry.at ?? undefined} {...stylex.props(styles.time)}>
          {time}
        </time>
      ) : null}
      <Text size="sm" style={styles.grow} truncate>
        {entry.text}
      </Text>
      <Button
        aria-label={action.named}
        disabled={blocked}
        focusableWhenDisabled={blocked}
        onClick={send}
        size="sm"
        style={styles.wideOnly}
        tooltip={start.reason ?? action.named}
        variant="ghost"
      >
        {action.label}
      </Button>
      <Button
        aria-label={action.named}
        disabled={blocked}
        focusableWhenDisabled={blocked}
        onClick={send}
        size="icon-sm"
        style={styles.narrowOnly}
        tooltip={start.reason ?? action.named}
        variant="ghost"
      >
        <Icon icon={action.icon} />
      </Button>
    </li>
  );
};

/** One of the day's groups under its title. */
const BriefGroup = ({
  title,
  entries,
  fromOf,
  start,
}: {
  title: string;
  entries: readonly HomeBriefEntry[];
  fromOf: (entry: HomeBriefEntry) => string;
  start: Start;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.group)}>
      <Heading id={id} level={3} size="2xs">
        {title}
      </Heading>
      <ul {...stylex.props(styles.rows)}>
        {entries.map((entry, index) => (
          <BriefRow
            entry={entry}
            from={fromOf(entry)}
            // Two lines may say the same words: their place tells them apart.
            key={index}
            start={start}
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
    // Being made since before this visit: nothing reads it again on its
    // own, so the line offers to.
    if (view.making && !busy) {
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
  onRetry,
}: {
  standing: Standing;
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
        <Button onClick={onRetry} size="sm" variant="link">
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
  start,
}: {
  brief: HomeBrief;
  now: Date;
  start: Start;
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
  const shown = [
    { title: t`Today's meetings`, entries: groups.today },
    { title: t`Tomorrow's meetings`, entries: groups.tomorrow },
    { title: t`Waiting for your answer`, entries: groups.replies },
    { title: t`Also worth knowing`, entries: groups.rest },
  ].filter(({ entries }) => entries.length > 0);
  return (
    <>
      {shown.map(({ title, entries }, index) => (
        <Fragment key={title}>
          {index === 0 ? null : <Separator decorative />}
          <BriefGroup
            entries={entries}
            fromOf={fromOf}
            start={start}
            title={title}
          />
        </Fragment>
      ))}
    </>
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
}: {
  identity: Identity;
  suites: readonly Integration[];
}) => {
  const { t } = useLingui();
  const core = useCore();
  const admin = useAdmin();
  const titled = useId();
  const standingOf = useStanding();
  const now = useMinute();
  const { start, composer } = useNewChat("page");
  const [view, setView] = useState<HomeBriefView | "failed">();
  const [chosen, setChosen] = useState<boolean>();
  // The line said once a Make the person started settles, kept as it was
  // then: a later render never says it again.
  const [said, setSaid] = useState("");
  // Whether that Make's line is still to be said. Closing Preferences
  // meanwhile stops it: what is chosen may have changed under it.
  const saying = useRef(false);
  // Reads since load: only the newest may change what is shown.
  const asked = useRef(0);
  const { busy, failure, run, clear } = useCoreAction();
  useEffect(() => {
    let left = false;
    const load = async () => {
      asked.current += 1;
      const mine = asked.current;
      const both = await readBoth(core);
      if (!left && mine === asked.current) {
        setView(both?.view ?? "failed");
        setChosen(both?.chosen);
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [core]);
  // Try again: both read again, together; either failing is the failed line.
  const retry = async () => {
    asked.current += 1;
    const mine = asked.current;
    setView(undefined);
    const both = await readBoth(core);
    if (mine === asked.current) {
      setView(both?.view ?? "failed");
      setChosen(both?.chosen);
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
  const shown = view === undefined || view === "failed" ? undefined : view;
  const none = chosen === false;
  const brief = none || shown === undefined ? null : madeToday(shown, now);
  const standing =
    view === undefined
      ? undefined
      : standingOf({
          view,
          none,
          admin,
          failure: failure ?? composer.failure,
          busy,
          now,
        });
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
          {/* Make's place, held while the first read is out, so nothing
              under the heading moves when it comes. */}
          {view === undefined ? (
            <span aria-hidden inert {...stylex.props(styles.held)}>
              <Button size="sm" variant="outline">
                {t`Make a brief`}
              </Button>
            </span>
          ) : null}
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
      {/* The line's one row, held while the first read is out. */}
      {standing === undefined ? (
        <div aria-hidden {...stylex.props(styles.heldLine)} />
      ) : (
        <StandingLine
          onRetry={() => {
            void retry();
          }}
          standing={standing}
        />
      )}
      {brief === null ? null : (
        <BriefDay brief={brief} now={now} start={start} />
      )}
      {/* The settled line, said once after a Make they started, unless Preferences closed meanwhile: a failure says itself. */}
      <output aria-live="polite" {...stylex.props(visuallyHidden)}>
        {said}
      </output>
    </section>
  );
};
