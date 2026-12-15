/**
 * Research's settings, set out as the tasks staff do. First what is live:
 * saved settings and environment configuration for personal links and public
 * sign-ups, each missing step with the way to it. Then the interviewer
 * versions staff add and archive (applied immediately). Then one form, each
 * topic on its card: the pause for everything; public sign-ups (whose switch
 * won't turn on until prerequisites are met, and always turns off), the
 * versions they are given and a daily limit; and how long interviews are kept.
 * A bar that stays in view while the form does says whether there are unsaved
 * changes, and saves them (disabled when nothing changed). Saving sends what
 * was read, so a change someone else made meanwhile is refused rather than
 * overwritten.
 */
import {
  labContactRetentionDays,
  labInviteDays,
  labRetentionDays,
  researchSettingsSchema,
} from "@grasp-os/shared/interview-lab";
import type { ResearchSettings } from "@grasp-os/shared/interview-lab";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Link } from "@grasp-os/ui/components/link";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { PagePart } from "../admin/page-part.tsx";
import { plural, whole } from "../admin/words.ts";
import { Checklist, doneWords } from "./checklist.tsx";
import type { Check } from "./checklist.tsx";
import type { Loaded, ResearchSetup } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { InterviewerVersions, versionsPart } from "./versions.tsx";

const styles = stylex.create({
  page: { display: "grid", gap: space["10"], maxWidth: "52rem" },
  form: { display: "grid", gap: space["8"] },
  goals: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))",
    gap: space["4"],
  },
  // A block of a card's rows that isn't one setting: the prerequisites, the
  // versions. A hairline over it, its words where the rows' start.
  block: {
    display: "grid",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    borderTopWidth: size.hairline,
  },
  heading: { display: "grid", gap: space["1"] },
  choices: { display: "grid", gap: space["2"] },
  list: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  details: { paddingBlockStart: space["3"] },
  figure: { fontVariantNumeric: "tabular-nums" },
  number: { width: "12.5rem", maxWidth: "100%" },
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // In view while any of the form is: what is over it scrolls under it.
  bar: {
    position: "sticky",
    insetBlockEnd: 0,
    zIndex: 1,
    display: "grid",
    gap: space["3"],
    paddingBlock: space["3"],
    backgroundColor: colors.background,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    borderTopWidth: size.hairline,
  },
  barRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    alignItems: "center",
  },
});

/** Why public enrollment is closed, or null when it's open. */
export const closedBecause = (
  settings: ResearchSettings,
  {
    versions,
    enrollmentConfigured,
  }: Pick<ResearchSetup, "versions" | "enrollmentConfigured">
): string | null => {
  if (!settings.publicRegistration) {
    return "Public sign-ups are turned off.";
  }
  if (settings.paused) {
    return "Interviews are paused.";
  }
  if (versions.length === 0) {
    return "Add an interviewer version first.";
  }
  if (!settings.versions.some((version) => versions.includes(version))) {
    return "Select at least one active version for public sign-ups.";
  }
  if (!enrollmentConfigured) {
    return "Configure email, Turnstile, ElevenLabs, and audio storage for this environment first.";
  }
  return null;
};

// Where the status's links lead: the parts of this page that do a step.
const availabilityPart = "availability";
const signUpsPart = "public-sign-ups";
const signUpVersionsPart = "sign-up-versions";

const jump = (part: string, words: string) => (
  <Link href={`#${part}`}>{words}</Link>
);

const configured = "Configure in environment.";

/** One goal and how ready it is: its state, the next step, then every step. */
const Goal = ({
  title,
  ready,
  state,
  next,
  checks,
}: {
  title: string;
  ready: boolean;
  state: string;
  /** What the goal does when ready, or the one thing to do next. */
  next: string;
  checks: readonly Check[];
}) => (
  <Card variant="outline" size="sm">
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{next}</CardDescription>
      <CardAction>
        <Badge dot variant={ready ? "success" : "warning"}>
          {state}
        </Badge>
      </CardAction>
    </CardHeader>
    <CardContent>
      <Checklist label={`${title}: ${doneWords(checks)}`} checks={checks} />
    </CardContent>
  </Card>
);

/** One step a goal needs, and what to do while it's missing. */
interface Need {
  check: Check;
  /** The next step, as the goal's one line, while this one is missing. */
  todo: string;
}

/** A step this environment's configuration does, which Research only reads. */
const present = (
  id: string,
  label: string,
  have: boolean | undefined,
  todo: string
): Need => ({
  check: {
    id,
    label,
    done: have === true,
    unconfirmed: have === undefined,
    detail: have === false ? configured : undefined,
  },
  todo,
});

/** What personal links need, with the saved settings. */
const linkNeeds = (saved: ResearchSettings, data: ResearchSetup): Need[] => {
  const setup = data.invitationSetup;
  return [
    {
      check: {
        id: "version",
        label: "Active interviewer version",
        done: data.versions.length > 0,
        detail:
          data.versions.length > 0
            ? `${whole(data.versions.length)} active`
            : undefined,
        action: jump(versionsPart, "Add a version"),
      },
      todo: "Add an interviewer version to create links.",
    },
    {
      check: {
        id: "running",
        label: "Interviews running",
        done: !saved.paused,
        action: jump(availabilityPart, "Resume interviews"),
      },
      todo: "Resume interviews to create links.",
    },
    present(
      "voice",
      "ElevenLabs key configured",
      setup?.voice,
      "Configure the ElevenLabs key in this environment to start interviews."
    ),
    present(
      "audio",
      "Audio storage configured",
      setup?.audio,
      "Configure audio storage in this environment to record interviews."
    ),
  ];
};

/** Personal links and email invites: ready, not ready, or unknown with the setup unread. */
const LinksGoal = ({
  saved,
  data,
}: {
  saved: ResearchSettings;
  data: ResearchSetup;
}) => {
  const needs = linkNeeds(saved, data);
  const missing = needs.find(({ check }) => !check.done);
  const email = data.invitationSetup?.email;
  const personas = new Set(
    data.personas.filter(({ archived }) => !archived).map(({ id }) => id)
  ).size;
  const checks: Check[] = [
    ...needs.map(({ check }) => check),
    {
      id: "email",
      label: "Email sending configured",
      optional: "For email invites",
      done: email === true,
      unconfirmed: email === undefined,
      detail: email === false ? configured : undefined,
    },
    {
      id: "persona",
      label: "Persona to play",
      optional: "Optional",
      done: personas > 0,
      detail:
        personas > 0
          ? `${whole(personas)} active ${plural(personas, "persona", "personas")}`
          : "Without one, participants talk about their own work.",
      action: (
        <Link asChild>
          <RouterLink to="/research/personas">Create a persona</RouterLink>
        </Link>
      ),
    },
  ];
  // The setup says only that the key, the storage and the mail binding are
  // there, not that the provider answers; never ready when it couldn't be read.
  let state = { words: "Ready", ready: true };
  let next =
    email === true
      ? "Create links or send email invites from All interviews."
      : "Create links in All interviews. Configure email sending for email invites.";
  if (data.invitationSetup === undefined) {
    state = { words: "Can’t confirm", ready: false };
    next =
      "Couldn’t check environment config for voice, audio, and email. Reload to try again.";
  } else if (missing !== undefined) {
    state = { words: "Not ready", ready: false };
    next = missing.todo;
  }
  return (
    <Goal
      title="Personal links"
      ready={state.ready}
      state={state.words}
      next={next}
      checks={checks}
    />
  );
};

/** What public sign-ups need, with the saved settings. */
const signUpChecks = (
  saved: ResearchSettings,
  data: ResearchSetup
): Check[] => [
  {
    id: "on",
    label: "Turned on",
    done: saved.publicRegistration,
    action: jump(signUpsPart, "Turn on"),
  },
  {
    id: "chosen",
    label: "Active version selected",
    done: saved.versions.some((version) => data.versions.includes(version)),
    action:
      data.versions.length === 0
        ? jump(versionsPart, "Add a version")
        : jump(signUpVersionsPart, "Select versions"),
  },
  {
    id: "configured",
    label: "Environment config",
    done: data.enrollmentConfigured,
    detail: data.enrollmentConfigured
      ? "Email, Turnstile, ElevenLabs, and audio storage"
      : "Configure email, Turnstile, ElevenLabs, and audio storage.",
  },
  {
    id: "running",
    label: "Interviews running",
    done: !saved.paused,
    action: jump(availabilityPart, "Resume interviews"),
  },
];

/** What is live: the saved settings, never the form's changes. */
const Status = ({
  saved,
  data,
  changed,
}: {
  saved: ResearchSettings;
  data: ResearchSetup;
  changed: boolean;
}) => {
  const closed = closedBecause(saved, data);
  return (
    <PagePart
      title="Live now"
      description={
        changed
          ? "Saved settings and environment config (setup only, not live provider health). Unsaved changes below aren’t live yet."
          : "Saved settings and environment config. Checks setup only, not live provider health."
      }
      action={
        changed ? (
          <Badge dot variant="warning">
            Unsaved edits below
          </Badge>
        ) : null
      }
    >
      <div {...stylex.props(styles.goals)}>
        <LinksGoal saved={saved} data={data} />
        <Goal
          title="Public sign-ups"
          ready={closed === null}
          state={closed === null ? "Open" : "Closed"}
          next={
            closed ??
            `Up to ${whole(saved.dailyLimit)} sign-ups a day on Grasp Research.`
          }
          checks={signUpChecks(saved, data)}
        />
      </div>
    </PagePart>
  );
};

/** A retention as a deadline in the units people plan in, or nothing while it's out of range. */
const retentionWords = (days: number): string | null => {
  if (!Number.isInteger(days) || days < 1 || days > labRetentionDays) {
    return null;
  }
  let about = "";
  if (days >= 365) {
    const years = Math.round((days / 365) * 10) / 10;
    about = `, about ${years} ${plural(years, "year", "years")}`;
  } else if (days >= 60) {
    about = `, about ${Math.round(days / 30)} months`;
  }
  return `Deleted ${whole(days)} ${plural(days, "day", "days")} from invite${about}.`;
};

/** How public sign-ups are shared over the checked active versions, in words. */
const splitWords = (count: number): string => {
  if (count === 0) {
    return "Check at least one. Sign-ups are randomly assigned a checked version.";
  }
  return count === 1
    ? "Every sign-up uses this version."
    : `Sign-ups are split randomly across ${whole(count)} checked versions (about ${Math.round(100 / count)}% each).`;
};

/** A part of the form on its card, with "Unsaved" beside its title while it holds changes. */
const FormPart = ({
  id,
  title,
  description,
  unsaved,
  footer,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  unsaved: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) => (
  <PagePart
    id={id}
    title={title}
    description={description}
    action={
      unsaved ? (
        <Badge dot variant="warning">
          Unsaved
        </Badge>
      ) : null
    }
  >
    <Card size="sm">
      <CardContent flush>{children}</CardContent>
      {footer === undefined ? null : <CardFooter>{footer}</CardFooter>}
    </Card>
  </PagePart>
);

const settingKeys: readonly (keyof ResearchSettings)[] = [
  "paused",
  "publicRegistration",
  "versions",
  "retentionDays",
  "dailyLimit",
];

const sameKey = (
  a: ResearchSettings,
  b: ResearchSettings,
  key: keyof ResearchSettings
): boolean => {
  if (key !== "versions") {
    return a[key] === b[key];
  }
  return (
    a.versions.length === b.versions.length &&
    a.versions.every((version) => b.versions.includes(version))
  );
};

const differs = (
  a: ResearchSettings,
  b: ResearchSettings,
  keys: readonly (keyof ResearchSettings)[]
) => keys.some((key) => !sameKey(a, b, key));

/** A change to the form: the settings it sets, the others kept. */
type Change = (next: Partial<ResearchSettings>) => void;

/** The settings as the form stands, as read, and the way to change them. */
interface Form {
  settings: ResearchSettings;
  read: ResearchSettings;
  change: Change;
}

const Availability = ({ settings, read, change }: Form) => {
  const unsaved = differs(settings, read, ["paused"]);
  return (
    <FormPart id={availabilityPart} title="Availability" unsaved={unsaved}>
      <FieldGroup controls="fit">
        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel>Pause interviews</FieldLabel>
            <FieldDescription>
              Stops new invites, resends, sign-ups, and joining. Started
              interviews still save, and results stay available.
            </FieldDescription>
            {unsaved ? (
              <output {...stylex.props(styles.status)}>
                <Badge dot variant="warning">
                  {settings.paused
                    ? "Will pause after saving"
                    : "Will resume after saving"}
                </Badge>
                <Text as="span" size="sm" color="muted">
                  {settings.paused
                    ? "Interviews are still running live."
                    : "Interviews are still paused live."}
                </Text>
              </output>
            ) : null}
          </FieldContent>
          <Switch
            checked={settings.paused}
            onCheckedChange={(paused) => {
              change({ paused });
            }}
          />
        </Field>
      </FieldGroup>
    </FormPart>
  );
};

/** The versions public sign-ups are given: the active ones, and any archived one still checked. */
const SignUpVersions = ({
  settings,
  read,
  change,
  active,
}: Form & { active: readonly string[] }) => {
  // Include both persisted and locally checked versions that are no longer
  // active so an unsaved selection archived above stays visible to uncheck.
  const unknown = [...new Set([...read.versions, ...settings.versions])].filter(
    (version) => !active.includes(version)
  );
  const chosen = settings.versions.filter((version) =>
    active.includes(version)
  ).length;
  return (
    <div id={signUpVersionsPart} {...stylex.props(styles.block)}>
      <div {...stylex.props(styles.heading)}>
        <Text as="span" size="sm" weight="medium">
          Versions offered
        </Text>
        <Text as="span" size="xs" color="muted">
          {splitWords(chosen)}
        </Text>
      </div>
      {active.length === 0 && unknown.length === 0 ? (
        <Text as="span" size="sm" color="muted">
          No active versions yet. {jump(versionsPart, "Add a version")}
        </Text>
      ) : (
        <div {...stylex.props(styles.choices)}>
          {[...active, ...unknown].map((version) => (
            <Field key={version} orientation="horizontal">
              <Checkbox
                checked={settings.versions.includes(version)}
                onCheckedChange={(checked) => {
                  change({
                    versions:
                      checked === true
                        ? [...settings.versions, version]
                        : settings.versions.filter((item) => item !== version),
                  });
                }}
              />
              <FieldContent>
                <FieldLabel>{version}</FieldLabel>
                {active.includes(version) ? null : (
                  <FieldDescription>
                    Archived — gets no new sign-ups. Uncheck to remove.
                  </FieldDescription>
                )}
              </FieldContent>
            </Field>
          ))}
        </div>
      )}
    </div>
  );
};

const signUpSteps = (
  <Collapsible variant="plain" fitContent>
    <CollapsibleTrigger>Before turning on public sign-ups</CollapsibleTrigger>
    <CollapsibleContent>
      <ol {...stylex.props(styles.list, styles.details)}>
        <li>Confirm the EU processing agreements.</li>
        <li>Confirm the US voice processing terms with ElevenLabs.</li>
        <li>
          Check that the agent’s privacy settings are verified and the retention
          limits are right.
        </li>
        <li>
          Run one graded staging interview on a phone, then verify audio
          playback and deletion.
        </li>
      </ol>
    </CollapsibleContent>
  </Collapsible>
);

const signUpDetail = ({
  pending,
  savedClosed,
  draftClosed,
  settings,
  read,
}: {
  pending: boolean;
  savedClosed: string | null;
  draftClosed: string | null;
  settings: ResearchSettings;
  read: ResearchSettings;
}): string => {
  if (!pending) {
    return draftClosed ?? `Up to ${whole(settings.dailyLimit)} a day.`;
  }
  if (savedClosed !== null && draftClosed === null) {
    return `Closed live until saved. Will allow up to ${whole(settings.dailyLimit)} a day.`;
  }
  if (savedClosed === null && draftClosed !== null) {
    return `Open live until saved. ${draftClosed}`;
  }
  if (savedClosed === null && draftClosed === null) {
    return settings.dailyLimit === read.dailyLimit
      ? "Open live; saving updates the versions offered."
      : `Open live at ${whole(read.dailyLimit)}/day; saving changes to ${whole(settings.dailyLimit)}/day.`;
  }
  return `Closed live. ${draftClosed}`;
};

const unlockHint = ({
  chosen,
  hasActive,
  enrollmentConfigured,
}: {
  chosen: boolean;
  hasActive: boolean;
  enrollmentConfigured: boolean;
}): ReactNode => {
  if (!chosen && !enrollmentConfigured) {
    return hasActive ? (
      "Check at least one active version below and configure email, Turnstile, ElevenLabs, and audio storage in this environment to turn on."
    ) : (
      <>
        {jump(versionsPart, "Add an interviewer version")} and configure email,
        Turnstile, ElevenLabs, and audio storage in this environment to turn on.
      </>
    );
  }
  if (!chosen) {
    return hasActive ? (
      "Check at least one active version below to turn on."
    ) : (
      <>{jump(versionsPart, "Add an interviewer version")} first to turn on.</>
    );
  }
  return "Configure email, Turnstile, ElevenLabs, and audio storage in this environment to turn on.";
};

/**
 * Public sign-ups: the switch (it won't turn on without prerequisites, and
 * always turns off), the versions they are given, and the daily limit.
 */
const PublicSignUps = ({ data, ...form }: Form & { data: ResearchSetup }) => {
  const { settings, read, change } = form;
  const active = data.versions;
  const chosen = settings.versions.some((version) => active.includes(version));
  const canOpen = chosen && data.enrollmentConfigured;
  const locked = !settings.publicRegistration && !canOpen;
  const savedClosed = closedBecause(read, data);
  const draftClosed = closedBecause(settings, data);
  const unsaved = differs(settings, read, [
    "publicRegistration",
    "versions",
    "dailyLimit",
  ]);
  // Whether the state said is the saved one or what saving would make it.
  const pending = unsaved || settings.paused !== read.paused;
  const limitProblem =
    Number.isInteger(settings.dailyLimit) && settings.dailyLimit >= 1
      ? null
      : "Allow at least 1 sign-up a day.";
  const badgeVariant = (() => {
    if (pending) {
      return "warning";
    }
    return draftClosed === null ? "success" : "default";
  })();
  return (
    <FormPart
      id={signUpsPart}
      title="Public sign-ups"
      description="Anyone can request a private interview link on Grasp Research. Audio recording is required."
      unsaved={unsaved}
      footer={signUpSteps}
    >
      <FieldGroup controls="fit">
        <Field orientation="responsive" disabled={locked}>
          <FieldContent>
            <FieldLabel>Accept public sign-ups</FieldLabel>
            <output {...stylex.props(styles.status)}>
              <Badge dot variant={badgeVariant}>
                {`${draftClosed === null ? "Sign-ups open" : "Sign-ups closed"}${pending ? " after saving" : ""}`}
              </Badge>
              <Text as="span" size="sm" color="muted">
                {signUpDetail({
                  pending,
                  savedClosed,
                  draftClosed,
                  settings,
                  read,
                })}
              </Text>
            </output>
            {locked ? (
              <FieldDescription>
                {unlockHint({
                  chosen,
                  hasActive: active.length > 0,
                  enrollmentConfigured: data.enrollmentConfigured,
                })}
              </FieldDescription>
            ) : null}
          </FieldContent>
          <Switch
            checked={settings.publicRegistration}
            disabled={locked}
            onCheckedChange={(publicRegistration) => {
              change({ publicRegistration });
            }}
          />
        </Field>
      </FieldGroup>
      <SignUpVersions {...form} active={active} />
      <FieldGroup controls="fit">
        <Field
          orientation="responsive"
          {...(limitProblem === null ? {} : { "data-invalid": true })}
        >
          <FieldContent>
            <FieldLabel>Sign-ups per day</FieldLabel>
            {limitProblem === null ? (
              <FieldDescription>
                {settings.dailyLimit === read.dailyLimit
                  ? "New sign-ups stop for the day at this limit."
                  : `New sign-ups stop for the day at this limit. Live now: ${whole(read.dailyLimit)} a day.`}
              </FieldDescription>
            ) : (
              <FieldError>{limitProblem}</FieldError>
            )}
          </FieldContent>
          <NumberField
            min={1}
            size="sm"
            style={styles.number}
            value={settings.dailyLimit}
            onValueChange={(dailyLimit) => {
              change({ dailyLimit: dailyLimit ?? 0 });
            }}
          />
        </Field>
      </FieldGroup>
    </FormPart>
  );
};

const expiries = (
  <Collapsible variant="plain" fitContent>
    <CollapsibleTrigger>
      What expires when & anonymous statistics
    </CollapsibleTrigger>
    <CollapsibleContent>
      <ul {...stylex.props(styles.list, styles.details)}>
        <li>
          {`Contact details (email, name, personal message, and own-work profile) are deleted within ${whole(labContactRetentionDays)} days of invitation.`}
        </li>
        <li>
          {`Unaccepted invites expire within ${whole(labInviteDays)} days.`}
        </li>
        <li>
          When a completed interview reaches its deletion date, Grasp keeps
          anonymous statistics only if its consent terms allow it and it wasn’t
          withdrawn, revoked, or deleted before then.
        </li>
        <li>
          Withdrawing audio training permission alone does not affect anonymous
          statistics.
        </li>
      </ul>
    </CollapsibleContent>
  </Collapsible>
);

/** How long new interviews are kept by default; personal invites can override within the allowed range. */
const Retention = ({ settings, read, change }: Form) => {
  const deadline = retentionWords(settings.retentionDays);
  const unsaved = differs(settings, read, ["retentionDays"]);
  return (
    <FormPart
      id="retention"
      title="Retention"
      unsaved={unsaved}
      footer={expiries}
    >
      <FieldGroup controls="fit">
        <Field
          orientation="responsive"
          {...(deadline === null ? { "data-invalid": true } : {})}
        >
          <FieldContent>
            <FieldLabel>Keep interviews and audio for</FieldLabel>
            {deadline === null ? (
              <FieldError>{`Enter 1 to ${whole(labRetentionDays)} days.`}</FieldError>
            ) : (
              <FieldDescription>
                <span {...stylex.props(styles.figure)}>
                  {`${deadline} Default for new invites and public sign-ups; personal invites can set any limit from 1 to ${whole(labRetentionDays)} days.${unsaved ? ` Live default: ${whole(read.retentionDays)} ${plural(read.retentionDays, "day", "days")}.` : ""}`}
                </span>
              </FieldDescription>
            )}
          </FieldContent>
          <NumberField
            min={1}
            max={labRetentionDays}
            size="sm"
            suffix="days"
            style={styles.number}
            value={settings.retentionDays}
            onValueChange={(retentionDays) => {
              change({ retentionDays: retentionDays ?? 0 });
            }}
          />
        </Field>
      </FieldGroup>
    </FormPart>
  );
};

/** In view while any of the form is: whether it has unsaved changes, and saving them. */
const SaveBar = ({
  changed,
  error,
  save,
  discard,
}: {
  changed: boolean;
  error: string | null;
  save: () => Promise<void>;
  discard: () => void;
}) => (
  <div {...stylex.props(styles.bar)}>
    {error === null ? null : (
      <Alert variant="destructive">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    )}
    <div {...stylex.props(styles.barRow)}>
      <output {...stylex.props(styles.status)}>
        <Badge dot variant={changed ? "warning" : "success"}>
          {changed ? "Unsaved changes" : "All changes saved"}
        </Badge>
        {changed ? (
          <Text as="span" size="xs" color="muted">
            Not live until you save.
          </Text>
        ) : null}
      </output>
      <div {...stylex.props(styles.actions)}>
        <Button
          variant="ghost"
          disabled={!changed && error === null}
          onClick={discard}
        >
          Discard changes
        </Button>
        <Button
          disabled={!changed}
          onClick={save}
          successText="Saved"
          errorText="Not saved"
        >
          Save settings
        </Button>
      </div>
    </div>
  </div>
);

const SettingsForm = ({
  data,
  refresh,
}: {
  data: ResearchSetup;
  refresh: () => void;
}) => {
  const read = data.settings;
  const [settings, setSettings] = useState(read);
  const [error, setError] = useState<string | null>(null);
  const changed = differs(settings, read, settingKeys);
  const form: Form = {
    settings,
    read,
    change: (next) => {
      setSettings((now) => ({ ...now, ...next }));
    },
  };
  const save = async () => {
    if (!changed) {
      return;
    }
    const next = researchSettingsSchema.safeParse(settings);
    if (!next.success) {
      setError("Fix the highlighted settings, then save again.");
      throw new Error("Not saved");
    }
    if (!differs(next.data, read, settingKeys)) {
      return;
    }
    setError(null);
    // Sent with what was read, so a change made meanwhile is refused.
    const result = await requestLab({
      action: "settings",
      settings: next.data,
      expected: read,
    });
    if (result.type === "error") {
      setError(result.message);
      throw new Error(result.message);
    }
    refresh();
  };
  return (
    <div {...stylex.props(styles.page)}>
      <Status saved={read} data={data} changed={changed} />
      <InterviewerVersions versions={data.interviewers} changed={refresh} />
      <div {...stylex.props(styles.form)}>
        <Availability {...form} />
        <PublicSignUps {...form} data={data} />
        <Retention {...form} />
        <SaveBar
          changed={changed}
          error={error}
          save={save}
          discard={() => {
            setSettings(read);
            setError(null);
          }}
        />
      </div>
    </div>
  );
};

export const Settings = ({ loaded }: { loaded: Loaded<ResearchSetup> }) => (
  <ResearchLoad loaded={loaded} title="Interviews">
    {(data, refresh) => (
      <ResearchPage
        title="Interviews"
        description="Manage interviewer versions, availability, public sign-ups, and retention defaults."
        paused={data.settings.paused}
      >
        <SettingsForm
          key={JSON.stringify(data.settings)}
          data={data}
          refresh={refresh}
        />
      </ResearchPage>
    )}
  </ResearchLoad>
);
