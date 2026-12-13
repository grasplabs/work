import type {
  HomeBrief,
  HomeBriefView,
} from "@grasp-os/shared/home-preferences";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import type { Integration } from "../connections/integrations.ts";
import { ErrorText } from "../error-text.tsx";
import { formatList, formatSince } from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useAdmin } from "../use-admin.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { SetUpHome } from "./first-account.tsx";

// The person's brief on Home (core's home-brief.ts): made when they press
// for it, from what Grasp synced from the apps they chose in Home's setup.
// Its heading keeps one line; its buttons, making it and Preferences (the
// setup, always there, in one place so an open setup stays open), sit
// beside it, or on the next line where they don't fit, wrapping whole.
// Under it, one line says where the brief stands, never cut: it didn't
// load (with Try again); making it failed; no app is chosen (Make says why
// it can't be pressed, Preferences beside it is the fix); there's no AI
// provider (an admin gets the way to connect one); it is being made since
// before this visit (with Try again, as nothing reads it again on its
// own); none was made yet; some chosen apps couldn't be read; an app isn't
// synced yet; or when it was made, and that it had nothing new to show.
// Where a name makes it long, it wraps to a second line rather than be
// cut. Once a Make the person started settles, its line is said once to a
// screen reader, unless Preferences closed meanwhile. Then the brief
// itself, the model's words shown as text only: never Markdown, never a
// link. The brief and what was chosen are read together, on load and on
// Try again, either failing being the line that didn't load. Each time the
// setup closes both are read again: only the newest read may change what
// is shown, and one that fails keeps it.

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
  // The line and its Try again, which wraps under it where it must.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
  points: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    paddingInlineStart: space["4"],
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

/** Where the brief stands, as its one line says it. */
interface Standing {
  /** `retry` comes with Try again in its line, which reads the brief again. */
  kind: "retry" | "failed" | "provider" | "quiet";
  words: string;
}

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
  }: {
    view: HomeBriefView | "failed";
    /** No app is chosen for it to read. */
    none: boolean;
    admin: boolean;
    failure: string | undefined;
    /** The person's own Make is under way. */
    busy: boolean;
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
    const { brief } = view;
    if (brief === null) {
      return quiet(t`No brief made yet.`);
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
    // Made from no app at all (they were all switched off meanwhile).
    if (brief.sources.length === 0) {
      return quiet(t`No apps chosen yet.`);
    }
    const unsynced = brief.sources.flatMap(({ name, synced }) =>
      synced ? [] : [name]
    );
    if (unsynced.length > 0) {
      const names = formatList(unsynced);
      return quiet(t`Grasp hasn't synced ${names} yet.`);
    }
    const when = formatSince(brief.madeAt);
    return quiet(
      brief.summary.length === 0 && brief.points.length === 0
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

/** The brief's words, as text only, each point with the apps it came from. */
const BriefText = ({ brief }: { brief: HomeBrief }) => {
  const { t } = useLingui();
  const sources = new Map(
    brief.sources.map(({ connectionId, name }) => [connectionId, name])
  );
  return (
    <>
      {brief.summary.length === 0 ? null : (
        <Text size="sm">{brief.summary}</Text>
      )}
      {brief.points.length === 0 ? null : (
        <ul {...stylex.props(styles.points)}>
          {brief.points.map(({ text, cites }, index) => {
            const from = formatList([
              ...new Set(
                cites.flatMap(({ connectionId }) => {
                  const name = sources.get(connectionId);
                  return name === undefined ? [] : [name];
                })
              ),
            ]);
            return (
              <li key={index}>
                <Text as="span" size="sm">
                  {text}
                </Text>{" "}
                {from.length === 0 ? null : (
                  <Text as="span" color="muted" size="sm">
                    {t`From ${from}`}
                  </Text>
                )}
              </li>
            );
          })}
        </ul>
      )}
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
    });
    if (saying.current && line.kind === "quiet") {
      setSaid(line.words);
    }
    saying.current = false;
  };
  const shown = view === undefined || view === "failed" ? undefined : view;
  const none = chosen === false;
  const brief = none || shown === undefined ? null : shown.brief;
  const standing =
    view === undefined
      ? undefined
      : standingOf({ view, none, admin, failure, busy });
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
      {standing === undefined ? null : (
        <StandingLine
          onRetry={() => {
            void retry();
          }}
          standing={standing}
        />
      )}
      {brief === null ? null : <BriefText brief={brief} />}
      {/* The settled line, said once after a Make they started, unless Preferences closed meanwhile: a failure says itself. */}
      <output aria-live="polite" {...stylex.props(visuallyHidden)}>
        {said}
      </output>
    </section>
  );
};
