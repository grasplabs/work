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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { useHoldHeartbeat, useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { prepare, say } from "../voice/voice.ts";
import {
  connectionReturnOf,
  useConnectionReturn,
} from "./connection-return.ts";
import { useOpenTeam } from "./open-team.ts";
import { pane } from "./pane.ts";
import { noPicks } from "./people-picks.ts";
import { readStaffList } from "./read-staff-list.ts";
import { CardStep } from "./setup-card.tsx";
import { useInnerBack } from "./setup-frame.tsx";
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
import { TeamIn, TeamsIn, teamTitle } from "./who-is-in.tsx";

// Who works there: from the organization's Microsoft or Google sign-in,
// connected here and read through Grasp's own read-only connection
// (names, teams, jobs and who reports to whom, nothing else), or from a
// staff list the admin shares, a CSV or Excel file with a row per person,
// read in this browser. Either way only names, email addresses, teams and
// jobs are kept, in core. A sign-in is offered for each suite this
// deployment signs in with, as a tile pressed to connect it. Once a list is
// in, it shows on the step as read, Stephen says he has it, and the step
// moves on by itself: no page in between to confirm it (Ruben). Coming back,
// the step asks whether that is everyone: every team, opened with a press,
// and the ways in behind "Add people".
// Never forced: without a list the admin skips on, and Grasp's own people
// sort the list out with them in their talks.

const styles = stylex.create({
  ways: { display: "grid", gap: space[2] },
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

/** "1 person", "12 people": the count with its word, in the page's language. */
const peopleWords = (count: number): string =>
  plural(count, { one: "# person", other: "# people" });

/** "1 team", "3 teams". */
const teamWords = (count: number): string =>
  plural(count, { one: "# team", other: "# teams" });

/** What the card holds: the ways in, who he has, or one team of them. */
interface Shows {
  /** Who he has; null before anyone is in. */
  roster: Roster | null;
  /** They came in on this visit, and the step is about to move on. */
  justIn: boolean;
  /** More people are being added to those he has. */
  adding: boolean;
  /** The team looked into, by its name and how many are in it. */
  team: { name: string; people: number } | null;
  /** Team rows show to open, rather than one team's people already expanded. */
  byTeam: boolean;
  /** The work accounts they came from, by name; none while they come from a staff list. */
  from: readonly string[];
}

/** The step's title and line, by what the card holds: what is asked, and what happens with the answer. */
const useWords = ({
  roster,
  justIn,
  adding,
  team,
  byTeam,
  from,
}: Shows): { title: string; body: string } => {
  const { t } = useLingui();
  if (roster === null) {
    return {
      title: t`Who works here?`,
      body: t`I’ll interview them about their work. Nobody hears from me until you’ve picked a day.`,
    };
  }
  if (team !== null) {
    return { title: team.name, body: peopleWords(team.people) };
  }
  const count = roster.people.length;
  const people = peopleWords(count);
  const teams = teamWords(
    new Set(roster.people.map((person) => person.team)).size
  );
  if (justIn) {
    return { title: t`Who works here?`, body: t`${people} in ${teams}` };
  }
  if (adding) {
    return {
      title: t`Add people`,
      body: plural(count, {
        one: "They join the person I already have.",
        other: "They join the # people I already have.",
      }),
    };
  }
  const accounts = formatList(from);
  const where =
    from.length === 0
      ? t`${people} in ${teams}, from your staff list.`
      : t`${people} in ${teams}, from ${accounts}.`;
  return {
    title: t`Is this everyone?`,
    body: byTeam ? `${where} ${t`Open a team to see who’s in it.`}` : where,
  };
};

/** What Stephen says as the step arrives: what he needs and why, or, come back to, who he has. */
const useSpoken = (
  known: boolean,
  byTeam: boolean,
  suites: DirectorySuite[]
): string => {
  const { t } = useLingui();
  if (known) {
    return byTeam
      ? t`These are the people I have. Open a team to see who’s in it. Is someone missing? Then add them here.`
      : t`These are the people I have. Is someone missing? Then add them here.`;
  }
  const why = t`Who works at your company? I need to know that, because I’m going to interview them about their work.`;
  const when = t`Nobody hears from me until you’ve picked a day.`;
  const [suite] = suites;
  if (suite === undefined) {
    return `${why} ${t`Drop in a staff list, with one row per person.`} ${when}`;
  }
  const signIn = suiteNames[suite];
  const how =
    suites.length > 1
      ? t`Connect your work account and I’ll read the names, email addresses, teams, job titles and managers. Nothing else. A staff list works too.`
      : t`Connect your ${signIn} account and I’ll read the names, email addresses, teams, job titles and managers. Nothing else. A staff list works too.`;
  return `${why} ${how} ${when}`;
};

/** An example of a staff list, to copy. */
const ExampleLink = () => {
  const { t } = useLingui();
  return (
    <Button asChild variant="ghost">
      <a
        download="staff-list-example.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(exampleList)}`}
      >
        {t`See an example staff list`}
      </a>
    </Button>
  );
};

/**
 * The step's way on: back out of a team or of adding people, on with who
 * is in, or past it. Never forced: Grasp's own people sort the list out
 * with them in their talks.
 */
const CompanyWay = ({
  known,
  ways,
  onDone,
  onAdd,
  onward,
}: {
  known: boolean;
  /** The ways in are on the card. */
  ways: boolean;
  /** Closes what was opened on the card; null while nothing is. */
  onDone: (() => void) | null;
  /** Opens the ways in; null where they are on the card, or closed off. */
  onAdd: (() => void) | null;
  onward: () => Promise<void>;
}) => {
  const { t } = useLingui();
  return (
    <>
      {onDone === null ? (
        <Button
          onClick={() => {
            void onward();
          }}
          variant={known ? "default" : "outline"}
        >
          {known ? t`Continue` : t`Skip for now`}
        </Button>
      ) : (
        <Button onClick={onDone}>{t`Done`}</Button>
      )}
      {onAdd === null ? null : (
        <Button onClick={onAdd} variant="ghost">
          {t`Add people`}
        </Button>
      )}
      {ways ? <ExampleLink /> : null}
    </>
  );
};

/** Where a staff list goes: dropped or chosen right here. */
const StaffListDrop = ({
  onUpload,
  disabled,
}: {
  onUpload: (file: File) => Promise<void>;
  disabled: boolean;
}) => {
  const { t } = useLingui();
  return (
    <FileUpload
      accept={[".csv", ".tsv", ".txt", ".xlsx"]}
      description={t`A staff list, as a CSV or Excel file with one row per person`}
      disabled={disabled}
      onUpload={onUpload}
    />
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

/** The ways people come in: a sign-in, or a staff list. */
const WaysIn = ({
  accounts,
  suites,
  reading,
  hidden,
  onConnect,
  onUpload,
}: {
  accounts: OnboardingDirectoryAccount[];
  suites: DirectorySuite[];
  /** Where people are being read from now. */
  reading: DirectorySuite | "list" | null;
  /** Out of sight, while a list just in shows in their place. */
  hidden: boolean;
  onConnect: (suite: DirectorySuite, way: SignInWay) => void;
  onUpload: (file: File) => Promise<void>;
}) => (
  <div {...stylex.props(hidden ? styles.gone : styles.ways)}>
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
      onUpload={onUpload}
    />
  </div>
);

/** What the step's card needs to know of what comes in. */
interface Coming {
  accounts: OnboardingDirectoryAccount[];
  /** Where people are being read from now. */
  reading: DirectorySuite | "list" | null;
  /** Kept on this visit. */
  kept: Roster | null;
  /** Kept, and the step didn't move on. */
  stayed: boolean;
  notConnected: NotConnected | null;
}

/** What is on the card: the ways in (`ways`), who he has (`has`), or the team of them looked into, and how each is closed again. */
const useCard = (
  roster: Roster | null,
  { accounts, reading, kept, stayed, notConnected }: Coming
) => {
  // The ways in, opened by an admin who has people already.
  const [adding, setAdding] = useState(false);
  const has = kept ?? roster;
  const opened = useOpenTeam(has ?? noPicks);
  // A sign-in that needs them, or a list being read, keeps the ways in on the card.
  const needed =
    kept === null &&
    (reading !== null ||
      notConnected !== null ||
      accounts.some(({ status }) => status !== "active"));
  const ways = has === null || needed || (adding && kept === null);
  const team = ways ? undefined : opened.team;
  let onDone: (() => void) | null = null;
  if (team !== undefined) {
    onDone = opened.close;
  } else if (has !== null && adding && !needed && ways) {
    onDone = () => {
      setAdding(false);
    };
  }
  useInnerBack(onDone);
  return {
    has,
    ways,
    team,
    opened,
    onDone,
    // Just in, they show in the ways' place, and open only once the step stays.
    justIn: kept !== null && !stayed,
    add: () => {
      setAdding(true);
    },
  };
};

/** Who he has: every team, or the people of the one looked into. */
const PeopleIn = ({
  has,
  justIn,
  noTeam,
  opened: { team, shown, cameFrom, open },
}: {
  has: Roster;
  justIn: boolean;
  noTeam: string;
  opened: ReturnType<typeof useOpenTeam>;
}) =>
  shown === null || justIn ? (
    <TeamsIn
      cameFrom={cameFrom}
      noTeam={noTeam}
      onOpen={justIn ? undefined : open}
      roster={has}
    />
  ) : (
    <TeamIn
      focused={team !== undefined}
      key={shown}
      roster={has}
      team={shown}
    />
  );

/** The step on its card, with its way on. */
const CompanyCard = ({
  step,
  coming,
  comingIn,
  noTeam,
  problem,
  silent,
  onAgain,
  onClose,
  onConnect,
  onUpload,
}: {
  step: StepProps;
  coming: Coming;
  comingIn: boolean;
  noTeam: string;
  problem: string | null;
  silent: boolean;
  /** Another list after the one kept on this visit. */
  onAgain: () => void;
  onClose: () => void;
  onConnect: (suite: DirectorySuite, way: SignInWay) => Promise<void>;
  onUpload: (file: File) => Promise<void>;
}) => {
  const refresh = useRefresh();
  const { suites } = step.data;
  const { roster } = step.data.view;
  const { has, ways, team, opened, onDone, justIn, add } = useCard(
    roster,
    coming
  );
  const { title, body } = useWords({
    roster: has,
    justIn,
    adding: ways,
    byTeam: opened.shown === null,
    from: [
      ...new Set(
        coming.accounts.flatMap(({ suite, status }) =>
          status === "active" ? [suiteNames[suite]] : []
        )
      ),
    ],
    team:
      team === undefined || has === null
        ? null
        : {
            name: teamTitle(team, noTeam),
            people: has.people.filter((person) => person.team === team.id)
              .length,
          },
  });
  // By whether he had anyone and whether teams show to open as the step arrived: he says it once.
  // oxlint-disable-next-line react/hook-use-state -- as it was when the step arrived, never set
  const [arrival] = useState({
    known: roster !== null,
    byTeam: opened.shown === null,
  });
  const spoken = useSpoken(arrival.known, arrival.byTeam, suites);
  return (
    <CardStep
      body={body}
      end={
        // While the list comes in, nothing to press: the step moves on as Stephen finishes.
        !comingIn || coming.stayed ? (
          <CompanyWay
            known={has !== null}
            onAdd={
              ways || team !== undefined
                ? null
                : () => {
                    onAgain();
                    add();
                  }
            }
            onDone={onDone}
            onward={step.onward}
            ways={ways}
          />
        ) : null
      }
      fills={!ways}
      silent={silent}
      spoken={spoken}
      title={title}
    >
      {/* No name of its own yet (only the one core made it with): asked first, as the team's
          message and Stephen use it (a simulated setup never named the company). */}
      {step.data.company === null && !justIn && onDone === null ? (
        <CompanyName onSaved={refresh} />
      ) : null}
      {ways || has === null ? null : (
        <PeopleIn has={has} justIn={justIn} noTeam={noTeam} opened={opened} />
      )}
      {/* Kept while the list shows in its place: the upload is still settling. */}
      {ways || coming.kept !== null ? (
        <WaysIn
          accounts={coming.accounts}
          hidden={coming.kept !== null}
          onConnect={(suite, way) => {
            void onConnect(suite, way);
          }}
          onUpload={onUpload}
          reading={coming.reading}
          suites={suites}
        />
      ) : null}
      <CompanyError
        connect={async (suite) => {
          await onConnect(suite, suites.includes(suite) ? "own" : "any");
        }}
        notConnected={coming.notConnected}
        onClose={onClose}
        problem={problem}
      />
    </CardStep>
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
  // Kept on this visit: shown as read while Stephen says so, then the step moves on.
  const [kept, setKept] = useState<Roster | null>(null);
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
  const keep = async (found: RosterInput): Promise<boolean> => {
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
    setKept(saved.roster);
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
      if (await keep(found)) {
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
    if (typeof found !== "string" && (await keep(found.roster))) {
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
  return (
    <CompanyCard
      coming={{ accounts, reading, kept, stayed, notConnected }}
      comingIn={comingIn}
      noTeam={noTeam}
      onAgain={() => {
        setKept(null);
        setStayed(false);
        setComingIn(false);
      }}
      onClose={() => {
        setNotConnected(null);
        setProblem(null);
      }}
      onConnect={connect}
      onUpload={upload}
      problem={problem}
      // Back from a sign-in, or a list on its way in: he says he has it or what went wrong, not what
      // the step asks.
      silent={returned || cameBack || reading !== null || comingIn}
      step={props}
    />
  );
};
