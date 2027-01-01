import {
  directoryErrors,
  directorySuiteSchema,
} from "@grasp-os/shared/directory";
import type {
  DirectorySuite,
  OnboardingDirectoryAccount,
} from "@grasp-os/shared/directory";
import {
  onboardingPeopleMax,
  onboardingTeamsMax,
} from "@grasp-os/shared/onboarding";
import type { Roster, RosterInput } from "@grasp-os/shared/onboarding";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { useHoldHeartbeat, useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { TopError } from "../frame/top-error.tsx";
import { prepare, say } from "../voice/voice.ts";
import {
  connectionReturnOf,
  useConnectionReturn,
} from "./connection-return.ts";
import { pane } from "./pane.ts";
import { readStaffList } from "./read-staff-list.ts";
import { CardStep } from "./setup-card.tsx";
import {
  directoryListOf,
  exampleList,
  StaffListError,
  addedTo,
} from "./staff-list.ts";
import {
  returnedSchema,
  suiteLogos,
  suiteNames,
  useRefresh,
} from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useLeaving } from "./step-voice.tsx";
import { teamLight } from "./team-colours.ts";

// Who works there: from the organization's Microsoft or Google sign-in,
// connected here and read through Grasp's own read-only connection
// (names, teams, jobs and who reports to whom, nothing else), or from a
// staff list the admin shares, a CSV or Excel file with a row per person,
// read in this browser. Either way only names, email addresses, teams and
// jobs are kept, in core. A sign-in is offered for each suite this
// deployment signs in with, as a tile pressed to connect it. Once a list is
// in, it shows on the step as read, Stephen says he has it, and the step
// moves on by itself: no page in between to confirm it (Ruben). Coming back,
// the step shows who he has, and the ways in are behind a press.
// Never forced: without a list the admin skips on, and Grasp's own people
// sort the list out with them in their talks.

const styles = stylex.create({
  ways: { display: "grid", gap: "10px" },
  // The company's name, on one line: the field and its Save.
  name: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    gap: space[2],
  },
  // The ways in, kept mounted (the upload is still settling) but out of sight while the list comes in.
  gone: { display: "none" },
  kind: { display: "grid", gap: space[1], alignContent: "start" },
  done: { marginInlineStart: "auto" },
  // Who he has, as one sheet: how many, where from, and every team's share of them in its colour.
  found: { display: "grid", gap: "14px", padding: "20px" },
  count: {
    fontFamily: font.serif,
    fontSize: "1.625rem",
    lineHeight: 1.15,
    letterSpacing: "-0.02em",
  },
  bar: { display: "flex", gap: "3px", height: "34px" },
  share: (people: number, bright: string, full: string) => ({
    flexGrow: people,
    flexBasis: 0,
    minWidth: "4px",
    borderRadius: "10px",
    backgroundImage: `linear-gradient(150deg, ${bright}, ${full})`,
  }),
});

/** Where connecting a directory comes back to: this step. */
const companyStep = "/setup?step=company";

/** Why the directory could not become a roster. */
type DirectoryProblem = "large" | "empty" | "inactive" | "failed";

/**
 * What core's refusal of a directory read means here: too large, a
 * connection an admin's account must make again, or a failure of the moment.
 */
export const directoryProblemOf = (
  error: unknown
): Exclude<DirectoryProblem, "empty"> => {
  const code = directoryErrors.codeOf(error);
  if (code === "directory.too_large") {
    return "large";
  }
  // Each asks for the directory connected again by an admin's account.
  return code === "directory.inactive" ||
    code === "directory.not_admin" ||
    code === "directory.not_connected"
    ? "inactive"
    : "failed";
};

/**
 * Who works where, from the connected directory, as a roster with what the
 * admin set on the one saved before kept: the same path a staff list
 * takes, so everyone keeps their id and their link. Or why it could not be.
 */
const readDirectoryRoster = async (
  core: ReturnType<typeof useCore>,
  noTeam: string,
  saved: Roster | null,
  connectionId: string | null
): Promise<
  { roster: RosterInput; suite: DirectorySuite } | DirectoryProblem
> => {
  try {
    const { people, suite } = await core.withSession(async (session) =>
      connectionId === null
        ? await session.onboarding.readDirectory()
        : await session.onboarding.readDirectoryAccount(connectionId)
    );
    return {
      roster: addedTo(directoryListOf(people, noTeam), saved),
      suite,
    };
  } catch (error) {
    if (error instanceof StaffListError) {
      return error.reason === "empty" ? "empty" : "large";
    }
    return directoryProblemOf(error);
  }
};

/**
 * Where this tab keeps which suite's directory sign-in it went away to:
 * one that comes back refused names that suite, and Try again starts that
 * one, not the company's first (a Google sign-in from a Microsoft company
 * came back as Microsoft's). Forgotten once back.
 */
const directoryTried = "grasp.setup.directory-sign-in";

/** Keeps `suite` as the directory sign-in this tab goes away to. */
const keepTried = (suite: DirectorySuite): void => {
  try {
    sessionStorage.setItem(directoryTried, suite);
  } catch {
    // Storage refused: one coming back refused names the company's own suite.
  }
};

/** The directory sign-in this tab went away to, if it kept one. */
const triedSuite = (): DirectorySuite | null => {
  try {
    const kept = directorySuiteSchema.safeParse(
      sessionStorage.getItem(directoryTried)
    );
    return kept.success ? kept.data : null;
  } catch {
    // Storage refused: nothing was kept.
    return null;
  }
};

/** Forgets the directory sign-in this tab went away to. */
const forgetTried = (): void => {
  try {
    sessionStorage.removeItem(directoryTried);
  } catch {
    // Storage refused: nothing was kept.
  }
};

/**
 * Starts connecting the directory of `suite`, the company's own or, as
 * `way` says, another of its accounts: the address of its sign-in, which
 * comes back here. Null when it could not start.
 */
const startDirectory = async (
  core: ReturnType<typeof useCore>,
  suite: DirectorySuite,
  way: SignInWay
): Promise<string | null> => {
  keepTried(suite);
  try {
    const { url } = await core.withSession(async (session) =>
      way === "own"
        ? await session.onboarding.connectDirectory(suite, companyStep)
        : await session.onboarding.connectOtherDirectory(
            suite,
            way === "any" ? null : way.again,
            companyStep
          )
    );
    return url;
  } catch {
    forgetTried();
    return null;
  }
};

/** Whoever is new on a list saved while the plan runs gets no link until the admin has chosen again who takes part (the leads step). */
export const WaitingNote = ({ waiting }: { waiting: number }) =>
  waiting > 0 ? (
    <Text>
      {plural(waiting, {
        one: "# person is new on your list. Their link goes out once you’ve chosen who takes part.",
        other:
          "# people are new on your list. Their links go out once you’ve chosen who takes part.",
      })}
    </Text>
  ) : null;

/**
 * The step's title and line: just the ask, the same arriving or coming
 * back. It leads with the sign-in, named for what Grasp reads through it;
 * a staff list is the way in only where this deployment signs in with no
 * suite. What came in, Stephen says as the next step arrives.
 */
const useWords = (
  suites: DirectorySuite[]
): { title: string; body: string | null; spoken: string } => {
  const { t } = useLingui();
  // Just the ask, no line under it (Ruben: what matters is that they connect their account).
  // Both sign-ins are always on the screen, so the title names neither.
  const [suite] = suites;
  if (suite !== undefined) {
    const signIn = suiteNames[suite];
    return {
      title: t`Who works here?`,
      body: null,
      spoken:
        suites.length > 1
          ? t`Next, let’s bring in your company directory. Connect your work account so I can see who works where—that way I’ll know who to reach out to later.`
          : t`Next, let’s bring in your company directory. Connect your ${signIn} account so I can see who works where—that way I’ll know who to reach out to later.`,
    };
  }
  return {
    title: t`Who works here?`,
    body: null,
    spoken: t`Now let’s get to know your company. A staff list works fine for that, one row per person with their team and job. Don’t have one at hand? No problem, skip it and we’ll sort it out together.`,
  };
};

/**
 * The step's way on, in the bottom bar: Continue when a list is already
 * in (coming back), else a way past it. Never forced: Grasp's own people
 * sort the list out with them in their talks.
 */
const CompanyWay = ({
  known,
  onward,
}: {
  known: boolean;
  onward: () => Promise<void>;
}) => {
  const { t } = useLingui();
  return (
    <Button
      onClick={() => {
        void onward();
      }}
      size="lg"
      variant={known ? "default" : "outline"}
    >
      {known ? t`Continue` : t`Skip for now`}
    </Button>
  );
};

/** Where a staff list goes: dropped or chosen right here, with an example to copy. */
const StaffListDrop = ({
  onUpload,
  disabled,
  known,
}: {
  onUpload: (file: File) => Promise<void>;
  disabled: boolean;
  /** Coming back with a roster: another list adds to it. */
  known: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
      <FileUpload
        accept={[".csv", ".tsv", ".txt", ".xlsx"]}
        description={
          known
            ? t`Adds to the people I have.`
            : t`A CSV or Excel file, one row per person`
        }
        disabled={disabled}
        onUpload={onUpload}
      />
      <span {...stylex.props(pane.aside)}>
        <Button asChild size="sm" variant="link">
          <a
            download="staff-list-example.csv"
            href={`data:text/csv;charset=utf-8,${encodeURIComponent(exampleList)}`}
          >
            {t`See an example`}
          </a>
        </Button>
      </span>
    </>
  );
};

/**
 * A sign-in, as a tile pressed to connect it: the company's own account
 * at a suite, or, once connected, any of its accounts, marked done, and
 * pressed again to connect it anew.
 */
const SignInTile = ({
  suite,
  label,
  done,
  onConnect,
}: {
  suite: DirectorySuite;
  label: string;
  done: boolean;
  onConnect: () => void;
}) => (
  <button
    onClick={onConnect}
    type="button"
    {...stylex.props(pane.tile, pane.lifts, focusRing)}
  >
    <span {...stylex.props(pane.mark)}>
      <BrandIcon
        decorative
        logo={suiteLogos[suite]}
        name={suiteNames[suite]}
        size="sm"
      />
    </span>
    <span {...stylex.props(pane.grow)}>{label}</span>
    {done ? <Icon icon={CheckIcon} style={styles.done} /> : null}
  </button>
);

/** An account connected, as its row names it: the company's own by its suite, another by its domain where Google says it. */
const useAccountLabel = (): ((
  account: OnboardingDirectoryAccount
) => string) => {
  const { t } = useLingui();
  return (account) => {
    const signIn = suiteNames[account.suite];
    if (account.status !== "active") {
      return t`Connect ${signIn} again`;
    }
    if (account.own) {
      return t`${signIn} is connected`;
    }
    // Its check says it is connected; the name stays short enough for one line beside the other suite.
    return account.suite === "google"
      ? account.tenant
      : t`Another ${signIn} account`;
  };
};

/**
 * How a sign-in starts: the company's own account at its suite (`own`),
 * any organization's, the one signed in to then counting (`any`), or one
 * connected before, by its tenant, signed in to again.
 */
type SignInWay = "own" | "any" | { again: string };

/**
 * The ways in by sign-in, Microsoft and Google side by side, the suite the
 * company signs in with first. Each holds its accounts connected, or, with
 * none, its "Continue with"; once one is, a quiet way to add another of
 * that kind, through the same sign-in. Every account's people join the
 * one list, each address once.
 */
const SignIns = ({
  suites,
  accounts,
  reading,
  onConnect,
}: {
  /** The suites the company signs in with. */
  suites: DirectorySuite[];
  accounts: OnboardingDirectoryAccount[];
  reading: DirectorySuite | "list" | null;
  onConnect: (suite: DirectorySuite, way: SignInWay) => void;
}) => {
  const { t } = useLingui();
  const labelOf = useAccountLabel();
  const kinds = [
    ...suites,
    ...directorySuiteSchema.options.filter((each) => !suites.includes(each)),
  ];
  return (
    <div {...stylex.props(pane.two)}>
      {kinds.map((suite) => {
        const connected = accounts.filter((each) => each.suite === suite);
        const signIn = suiteNames[suite];
        return (
          <div key={suite} {...stylex.props(styles.kind)}>
            {connected.map((account) => (
              <SignInTile
                done={account.status === "active"}
                key={account.id}
                label={labelOf(account)}
                onConnect={() => {
                  onConnect(
                    suite,
                    account.own ? "own" : { again: account.tenant }
                  );
                }}
                suite={suite}
              />
            ))}
            {connected.length === 0 ? (
              <SignInTile
                done={false}
                label={
                  reading === suite
                    ? t`Waiting for ${signIn}`
                    : t`Continue with ${signIn}`
                }
                onConnect={() => {
                  onConnect(suite, suites.includes(suite) ? "own" : "any");
                }}
                suite={suite}
              />
            ) : (
              <span {...stylex.props(pane.aside)}>
                <Button
                  disabled={reading !== null}
                  onClick={() => {
                    onConnect(suite, "any");
                  }}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {suite === "microsoft"
                    ? t`Add another Microsoft account`
                    : t`Add another Google account`}
                </Button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
};

/**
 * On a local stack only, which has no directory to sign in to: accounts as
 * if connected, named in the address (`?devAccounts=microsoft,google`),
 * the first of the company's suite its own. Null anywhere else.
 */
const devAccounts = (): OnboardingDirectoryAccount[] | null => {
  if (!import.meta.env.DEV || typeof window === "undefined") {
    return null;
  }
  const named = new URLSearchParams(window.location.search).get("devAccounts");
  if (named === null) {
    return null;
  }
  return named.split(",").flatMap((each, at) => {
    const suite = directorySuiteSchema.safeParse(each.trim());
    if (!suite.success) {
      return [];
    }
    const own = at === 0;
    return [
      {
        id: `dev-${String(at)}`,
        suite: suite.data,
        tenant:
          suite.data === "google"
            ? `team-${String(at)}.test`
            : `dev-${String(at)}`,
        own,
        status: "active" as const,
      },
    ];
  });
};

/** Offered on this step, where it always is, when the same sign-in again may not help. */
const staffListWay = msg`Or use a staff list.`;

/** What this step says of a directory sign-in that came back with `code`: why, and the staff list where it may serve better. */
export const staffStepReturn = (code: string, i18n: I18n): string => {
  const returned = connectionReturnOf(code);
  return returned.otherWay
    ? `${returned.said} ${i18n._(staffListWay)}`
    : returned.said;
};

/** A directory sign-in that didn't connect: its suite, when known, and why. */
interface NotConnected {
  /** Null when the step can't tell which sign-in it was: said, with no Try again. */
  suite: DirectorySuite | null;
  why: string;
}

/** A directory sign-in that didn't connect, and why: one that came back refused (`useConnectionReturn`), or one the step couldn't start. */
const useNotConnected = (suites: readonly DirectorySuite[]) => {
  const { i18n } = useLingui();
  const returned = useConnectionReturn();
  const returnedWhy =
    returned === null ? null : staffStepReturn(returned.code, i18n);
  const [notConnected, setNotConnected] = useState<NotConnected | null>(null);
  const [returnSeen, setReturnSeen] = useState<string | null>(null);
  // The sign-in this tab went away to, as the step opened: the one that came back. Else the
  // company's own suite, where it has one; else none named. Read once, then forgotten whether one
  // came back or not: a sign-in left with the browser's Back names nothing later.
  const tried = useMemo(() => triedSuite(), []);
  useEffect(() => {
    forgetTried();
  }, []);
  if (returnedWhy !== null && returnedWhy !== returnSeen) {
    setReturnSeen(returnedWhy);
    setNotConnected({ suite: tried ?? suites[0] ?? null, why: returnedWhy });
  }
  return [notConnected, setNotConnected] as const;
};

/** What went wrong on the step, across the top of the window: a sign-in that didn't connect, with Try again, or any other problem. */
const CompanyError = ({
  notConnected,
  problem,
  connect,
  onClose,
}: {
  notConnected: NotConnected | null;
  problem: string | null;
  connect: (suite: DirectorySuite) => Promise<void>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const suite = notConnected?.suite ?? null;
  let title: string | undefined;
  if (notConnected !== null) {
    const signIn = suite === null ? null : suiteNames[suite];
    title =
      signIn === null
        ? t`The sign-in didn’t connect`
        : t`${signIn} didn't connect`;
  }
  return (
    <TopError
      action={
        suite === null
          ? undefined
          : {
              label: t`Try again`,
              run: () => {
                void connect(suite);
              },
            }
      }
      onClose={onClose}
      title={title}
    >
      {notConnected?.why ?? problem}
    </TopError>
  );
};

/** What came in on this visit: from where, and how many in how many teams. */
interface Kept {
  from: DirectorySuite | "list";
  people: number;
  teams: number;
  shares: { id: string; people: number }[];
}

/** "1 person", "12 people": the count with its word, in the page's language. */
const peopleWords = (count: number): string =>
  plural(count, { one: "# person", other: "# people" });

/** "1 team", "3 teams". */
const teamWords = (count: number): string =>
  plural(count, { one: "# team", other: "# teams" });

/** Who he has: how many in how many teams, where from, and the teams' shares of them as one bar. */
const Found = ({
  people,
  teams,
  source,
  shares,
}: {
  people: number;
  teams: number;
  /** Where they came from, in words; null where the step can't say. */
  source: string | null;
  /** How many each team has. */
  shares: readonly { id: string; people: number }[];
}) => {
  const { t } = useLingui();
  const peopleText = peopleWords(people);
  const teamsText = teamWords(teams);
  return (
    <section
      aria-label={t`What came in`}
      {...stylex.props(pane.sheet, styles.found)}
    >
      <div>
        <div
          {...stylex.props(styles.count)}
        >{t`${peopleText} in ${teamsText}`}</div>
        {source === null ? null : (
          <Text color="muted" size="sm">
            {source}
          </Text>
        )}
      </div>
      <div aria-hidden="true" {...stylex.props(styles.bar)}>
        {shares.map((team, place) => {
          const { bright, full } = teamLight(place);
          return (
            <span
              key={team.id}
              {...stylex.props(styles.share(team.people, bright, full))}
            />
          );
        })}
      </div>
    </section>
  );
};

/** How many people each team of a list has, the teams in its own order; a team nobody is in left out. */
const sharesOf = (
  list: Pick<Roster | RosterInput, "people" | "teams">
): { id: string; people: number }[] =>
  list.teams
    .map(({ id }) => ({
      id,
      people: list.people.filter(({ team }) => team === id).length,
    }))
    .filter(({ people }) => people > 0);

/** What Stephen says of the company: known by now, as the list comes in; or, as the next step arrives, left for later. */
const companyLeft = {
  known: msg`Good, now I have a clear picture of who works where.`,
  later: msg`No staff list for now—that’s fine. We’ll add it together later.`,
};

/** The company's name, when it has none of its own yet: saved as the organization's name. */
const CompanyName = ({ onSaved }: { onSaved: () => Promise<void> }) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [name, setName] = useState("");
  const save = async (): Promise<void> => {
    const next = name.trim();
    if (next === "") {
      return;
    }
    const saved = await run(
      async (session) => await session.organization.update({ name: next })
    );
    if (saved !== undefined) {
      await onSaved();
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      {...stylex.props(styles.name)}
    >
      <Input
        aria-label={t`Your company’s name`}
        onValueChange={setName}
        placeholder={t`Your company’s name`}
        value={name}
      />
      <Button
        disabled={busy || name.trim() === ""}
        type="submit"
        variant="outline"
      >
        {t`Save`}
      </Button>
      {failure === undefined ? null : <TopError>{failure}</TopError>}
    </form>
  );
};

/** Who came in: as they come, or, come back to, who Grasp has. */
const WhoIsIn = ({
  kept,
  roster,
  connected,
}: {
  kept: Kept | null;
  roster: Roster | null;
  /** The sign-in the people came from, when one is connected. */
  connected: DirectorySuite | null;
}) => {
  const { t } = useLingui();
  const words = (from: DirectorySuite | "list"): string => {
    if (from === "list") {
      return t`Your staff list is in`;
    }
    const signIn = suiteNames[from];
    return t`${signIn} is connected`;
  };
  if (kept !== null) {
    return (
      <Found
        people={kept.people}
        shares={kept.shares}
        source={words(kept.from)}
        teams={kept.teams}
      />
    );
  }
  return roster === null ? null : (
    <Found
      people={roster.people.length}
      shares={sharesOf(roster)}
      source={connected === null ? null : words(connected)}
      teams={roster.teams.length}
    />
  );
};

/** The ways people come in: a sign-in, or a staff list. Coming back, who he has shows, and these only on a press, or while a sign-in needs them. */
const WaysIn = ({
  accounts,
  suites,
  reading,
  known,
  kept,
  needed,
  onConnect,
  onUpload,
}: {
  accounts: OnboardingDirectoryAccount[];
  suites: DirectorySuite[];
  /** Where people are being read from now. */
  reading: DirectorySuite | "list" | null;
  /** Grasp has people already. */
  known: boolean;
  /** Read on this visit, and shown as such. */
  kept: boolean;
  /** A sign-in didn't connect. */
  needed: boolean;
  onConnect: (suite: DirectorySuite, way: SignInWay) => void;
  onUpload: (file: File) => Promise<void>;
}) => {
  const { t } = useLingui();
  const [another, setAnother] = useState(false);
  const open =
    !known ||
    another ||
    reading !== null ||
    needed ||
    accounts.some(({ status }) => status !== "active");
  return open || kept ? (
    <div {...stylex.props(kept ? styles.gone : styles.ways)}>
      {suites.length > 0 || accounts.length > 0 ? (
        <SignIns
          accounts={accounts}
          onConnect={(suite, way) => {
            if (reading === null) {
              onConnect(suite, way);
            }
          }}
          reading={reading}
          suites={suites}
        />
      ) : null}
      <StaffListDrop
        disabled={reading !== null && reading !== "list"}
        known={known}
        onUpload={onUpload}
      />
    </div>
  ) : (
    <span {...stylex.props(pane.aside)}>
      <Button
        onClick={() => {
          setAnother(true);
        }}
        size="sm"
        variant="link"
      >
        {t`Add another list`}
      </Button>
    </span>
  );
};

export const CompanyStep = (props: StepProps) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const { run } = useCoreAction();
  const refresh = useRefresh();
  const navigate = useNavigate();
  const search: unknown = useSearch({ strict: false });
  const returned = returnedSchema.safeParse(search).success;
  // Back from a sign-in on this visit: from the moment it is seen for as long as the step stays,
  // after the read clears the connection from the address.
  const [cameBack, setCameBack] = useState(false);
  const [reading, setReading] = useState<DirectorySuite | "list" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Kept on this visit, from where and how many: shown as read while Stephen says so, then the step moves on.
  const [kept, setKept] = useState<Kept | null>(null);
  // A list on its way in, or in: from the moment it is read; over only if it can't be read or kept.
  const [comingIn, setComingIn] = useState(false);
  // Kept, and the step didn't move on: going on from the last screen didn't go through.
  const [stayed, setStayed] = useState(false);
  // A connection that dies while the list comes in is noticed, so the way on comes back.
  useKeepAlive(comingIn);
  const holdHeartbeat = useHoldHeartbeat();
  // Whether the step still shows: a list or a sign-in ready after the admin left it moves them nowhere.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const { roster } = props.data.view;
  const { directory, suites } = props.data;
  const accounts = devAccounts() ?? props.data.directoryAccounts ?? [];
  // A sign-in that didn't connect, back refused or not started: said over the step, with the way on.
  const [notConnected, setNotConnected] = useNotConnected(suites);
  // He says it's in right here, as it comes in; the next step only says it can wait, when skipped.
  useLeaving(roster === null ? companyLeft.later : null);
  const gotIt = i18n._(companyLeft.known);
  useEffect(() => {
    prepare(gotIt);
  }, [gotIt]);
  const noTeam = t({
    message: "Other",
    context: "the team for people a staff list gives no team",
  });
  const peopleMost = onboardingPeopleMax;
  const teamsMost = onboardingTeamsMax;
  // Kept in core and shown as read, Stephen says he has it, and on to the next step by itself:
  // nothing in between to confirm.
  const keep = async (
    found: RosterInput,
    from: DirectorySuite | "list"
  ): Promise<boolean> => {
    // A ping waits behind a long list going out: that is no dead connection.
    const letGo = holdHeartbeat();
    const saved = await run(
      async (session) => await session.onboarding.saveRoster(found),
      () => {
        setProblem(t`I could not keep it. Try again in a moment.`);
      }
    );
    letGo();
    if (saved === undefined) {
      setComingIn(false);
      return false;
    }
    setKept({
      from,
      people: found.people.length,
      teams: found.teams.length,
      shares: sharesOf(found),
    });
    await refresh();
    if (!here.current) {
      return true;
    }
    await say(gotIt);
    if (!here.current) {
      return true;
    }
    await props.onward();
    // Still here: the last screen, whose finish didn't go through. The way
    // on comes back, to try again; the list stays kept, and he silent.
    setStayed(true);
    return true;
  };
  // A staff list, read here and kept in core; a refusal says why across the top.
  const upload = async (file: File): Promise<void> => {
    setReading("list");
    setComingIn(true);
    setProblem(null);
    const found = await readStaffList(file, noTeam, (read) =>
      addedTo(read, roster)
    );
    setReading(null);
    if (typeof found !== "string") {
      if (await keep(found, "list")) {
        return;
      }
      throw new Error(t`I could not keep it. Try again in a moment.`);
    }
    setComingIn(false);
    const why = {
      headings: t`I could not find the columns. The first row should name them: name, email, team and job.`,
      empty: t`There is nobody in this list.`,
      large: t`This list is too large. I can take up to ${peopleMost} people in up to ${teamsMost} teams.`,
      unreadable: t`I could not read this file. A CSV or an Excel file works.`,
    }[found];
    setProblem(why);
    throw new Error(why);
  };
  const connect = async (suite: DirectorySuite, way: SignInWay) => {
    setReading(suite);
    setProblem(null);
    const signIn = suiteNames[suite];
    const address = await startDirectory(core, suite, way);
    // Gone on meanwhile: no sign-in takes them away.
    if (!here.current) {
      return;
    }
    if (address === null) {
      setNotConnected({
        suite,
        why: t`I could not reach ${signIn} just now. Try again in a moment, or use a staff list.`,
      });
      setReading(null);
      return;
    }
    window.location.assign(address);
  };
  // Back from the sign-in: the directory is read once, made a roster and kept, and the step moves on;
  // when it can't be, the step stays, says why, and the address forgets the connection.
  const readOnReturn = async () => {
    setCameBack(true);
    setComingIn(true);
    forgetTried();
    // The account whose sign-in came back: the connection in the address, one of several.
    const connectionId =
      returnedSchema.safeParse(search).data?.connection ?? null;
    const account = accounts.find(({ id }) => id === connectionId);
    const suite = account?.suite ?? directory?.suite ?? null;
    setReading(suite ?? "list");
    setProblem(null);
    const found = await readDirectoryRoster(
      core,
      noTeam,
      roster,
      account === undefined ? null : account.id
    );
    const signIn = suite === null ? "" : suiteNames[suite];
    if (typeof found !== "string" && (await keep(found.roster, found.suite))) {
      return;
    }
    if (found === "large") {
      setProblem(
        t`There are more people in ${signIn} than I can take: up to ${peopleMost} people in up to ${teamsMost} teams. A staff list of those taking part works.`
      );
    } else if (found === "empty") {
      setProblem(t`I found nobody in ${signIn}.`);
    } else if (found === "inactive") {
      setProblem(
        t`I could not read who works where from ${signIn}. Connect it again with an administrator’s account.`
      );
    } else if (found === "failed") {
      setProblem(
        t`I could not read ${signIn} just now. Try again in a moment, or use a staff list.`
      );
    }
    setReading(null);
    setComingIn(false);
    if (!here.current) {
      return;
    }
    void navigate({ to: "/setup", search: { step: "company" }, replace: true });
  };
  const readOnce = useRef(false);
  useEffect(() => {
    if (returned && !readOnce.current) {
      readOnce.current = true;
      void readOnReturn();
    }
  });
  const { title, body, spoken } = useWords(suites);
  const connected = accounts.find(({ status }) => status === "active");
  return (
    <CardStep
      body={body}
      end={
        // While the list comes in, nothing to press: the step moves on as Stephen finishes.
        !comingIn || stayed ? (
          <CompanyWay
            known={roster !== null || kept !== null}
            onward={props.onward}
          />
        ) : null
      }
      // Back from a sign-in, or a list on its way in: he says he has it or what went wrong, not what
      // the step asks.
      silent={returned || cameBack || reading !== null || comingIn}
      spoken={spoken}
      title={title}
    >
      <WhoIsIn
        connected={connected?.suite ?? null}
        kept={kept}
        roster={roster}
      />
      {/* No name of its own yet (only the one core made it with): asked first, as the team's
          message and Stephen use it (a simulated setup never named the company). */}
      {props.data.company === null && kept === null ? (
        <CompanyName onSaved={refresh} />
      ) : null}
      <WaysIn
        accounts={accounts}
        kept={kept !== null}
        known={roster !== null}
        needed={notConnected !== null}
        onConnect={(suite, way) => {
          void connect(suite, way);
        }}
        onUpload={upload}
        reading={reading}
        suites={suites}
      />
      <CompanyError
        connect={async (suite) => {
          await connect(suite, suites.includes(suite) ? "own" : "any");
        }}
        notConnected={notConnected}
        onClose={() => {
          setNotConnected(null);
          setProblem(null);
        }}
        problem={problem}
      />
    </CardStep>
  );
};
