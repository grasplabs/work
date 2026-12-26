/**
 * Research's settings, set out as the tasks staff do. First the status of
 * personal links and public sign-ups from the saved settings and this
 * environment's setup, listing only what is left to do, each with the way
 * to it. Then the interviewer versions staff add and archive (applied
 * immediately). Then one form, each topic on its card: the pause for
 * everything; public sign-ups (whose switch won't turn on until what they
 * need is there, and always turns off), the versions they are given and a
 * daily limit; and how long interviews are kept. A bar that stays in view
 * while the form does says whether there are unsaved changes, and saves
 * them (disabled when nothing changed).
 *
 * Saving sends the saved settings the edits started from, so a change saved
 * meanwhile is refused rather than overwritten. Edits survive the page
 * reading newer saved settings: the bar names what changed and lets staff
 * keep their edits on top of it or take the saved settings.
 */
import {
  labContactRetentionDays,
  labInviteDays,
  labRetentionDays,
  researchSettingsSchema,
} from "@grasp-os/shared/interview-lab";
import type { ResearchSettings } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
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
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { Choice } from "../admin/choice.tsx";
import { PagePart } from "../admin/page-part.tsx";
import { formatList, plural, whole } from "../admin/words.ts";
import { Checklist } from "./checklist.tsx";
import type { Step } from "./checklist.tsx";
import type { Loaded, ResearchSetup } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import {
  changedKeys,
  differs,
  settingNames,
  useSettingsDraft,
} from "./settings-draft.ts";
import type { SettingKey } from "./settings-draft.ts";
import { InterviewerVersions, versionsPart } from "./versions.tsx";

const styles = stylex.create({
  page: { display: "grid", gap: space["10"], maxWidth: "52rem" },
  form: { display: "grid", gap: space["8"] },
  goals: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))",
    gap: space["4"],
  },
  // A block of a card's rows that isn't one setting: the versions. A
  // hairline over it, its words where the rows' start.
  block: {
    display: "grid",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
    scrollMarginBlockStart: space["16"],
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
  // On wide viewports, stays in view while any of the form is; on narrow
  // screens, flows below the form so it never covers controls or card footers.
  editing: { position: { default: "static", [media.sm]: "sticky" } },
  bar: {
    insetBlockEnd: 0,
    zIndex: 1,
    display: "grid",
    gap: space["3"],
    paddingBlockStart: space["3"],
    paddingBlockEnd: { default: space["4"], [media.sm]: space["3"] },
    backgroundColor: colors.sidebarCard,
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

type PublicService = "voice" | "audio" | "email" | "verification";

const publicServices: Record<PublicService, { label: string; name: string }> = {
  voice: { label: "ElevenLabs key missing", name: "ElevenLabs" },
  audio: { label: "Audio storage missing", name: "audio storage" },
  email: { label: "Email sending missing", name: "email sending" },
  verification: {
    label: "Public verification (Turnstile) missing",
    name: "public verification (Turnstile)",
  },
};

/** Which environment services public sign-ups are missing. */
const missingPublicServices = (
  enrollmentConfigured: boolean,
  setup: ResearchSetup["invitationSetup"]
): PublicService[] => {
  if (enrollmentConfigured) {
    return [];
  }
  const missing: PublicService[] = [];
  if (!setup.voice) {
    missing.push("voice");
  }
  if (!setup.audio) {
    missing.push("audio");
  }
  if (!setup.email) {
    missing.push("email");
  }
  if (!setup.verification) {
    missing.push("verification");
  }
  return missing;
};

const missingSetupSentence = (
  enrollmentConfigured: boolean,
  setup: ResearchSetup["invitationSetup"]
): string => {
  const missing = missingPublicServices(enrollmentConfigured, setup);
  if (missing.length === 0) {
    return "Public sign-up setup is incomplete in this environment.";
  }
  return `Configure ${formatList(missing.map((service) => publicServices[service].name))} in this environment.`;
};

/** Why public sign-ups are closed, or null when they're open. */
const closedBecause = (
  settings: ResearchSettings,
  {
    versions,
    enrollmentConfigured,
    invitationSetup,
  }: Pick<
    ResearchSetup,
    "versions" | "enrollmentConfigured" | "invitationSetup"
  >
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
    return "Choose at least one active version.";
  }
  if (!enrollmentConfigured) {
    return missingSetupSentence(enrollmentConfigured, invitationSetup);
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

type GoalState = "ready" | "waiting" | "off";

const badgeOf: Record<GoalState, "success" | "warning" | "default"> = {
  ready: "success",
  waiting: "warning",
  off: "default",
};

/** One goal: its state, a line when one helps, and what is left to do. */
const Goal = ({
  title,
  state,
  words,
  line,
  steps,
}: {
  title: string;
  state: GoalState;
  /** The state in a word or two: "Ready", "Not ready". */
  words: string;
  line?: ReactNode;
  steps: readonly Step[];
}) => (
  <Card variant="outline" size="sm">
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <CardAction>
        <Badge dot variant={badgeOf[state]}>
          {words}
        </Badge>
      </CardAction>
    </CardHeader>
    <CardContent>
      {line === undefined ? null : (
        <Text size="sm" color="muted">
          {line}
        </Text>
      )}
      {steps.length === 0 ? null : (
        <Checklist label={`${title}: to do`} steps={steps} />
      )}
    </CardContent>
  </Card>
);

const inEnvironment = "Set it in this environment’s configuration.";

const allInterviews = (
  <Link asChild>
    <RouterLink to="/research/interviews">All interviews</RouterLink>
  </Link>
);

/** Personal links and email invitations, from the saved settings and this environment's setup. */
const LinksGoal = ({
  saved,
  data,
}: {
  saved: ResearchSettings;
  data: ResearchSetup;
}) => {
  const setup = data.invitationSetup;
  const needed: Step[] = [];
  if (data.versions.length === 0) {
    needed.push({
      id: "version",
      label: "No active interviewer version",
      action: jump(versionsPart, "Add a version"),
    });
  }
  if (!setup.voice) {
    needed.push({
      id: "voice",
      label: "ElevenLabs key missing",
      detail: inEnvironment,
    });
  }
  if (!setup.audio) {
    needed.push({
      id: "audio",
      label: "Audio storage missing",
      detail: inEnvironment,
    });
  }
  const optional: Step[] = [];
  if (!setup.email) {
    optional.push({
      id: "email",
      label: "Email sending missing",
      optional: "For email invitations",
      detail: inEnvironment,
    });
  }
  const personas = new Set(
    data.personas.filter(({ archived }) => !archived).map(({ id }) => id)
  ).size;
  if (personas === 0) {
    optional.push({
      id: "persona",
      label: "No personas yet",
      optional: "Optional",
      detail: "Participants talk about their own work.",
      action: (
        <Link asChild>
          <RouterLink to="/research/personas">Create a persona</RouterLink>
        </Link>
      ),
    });
  }
  if (needed.length > 0) {
    return (
      <Goal
        title="Personal links and email invitations"
        state="waiting"
        words="Not ready"
        steps={[...needed, ...optional]}
      />
    );
  }
  if (saved.paused) {
    return (
      <Goal
        title="Personal links and email invitations"
        state="waiting"
        words="Paused"
        line="Ready again once interviews resume."
        steps={optional}
      />
    );
  }
  return (
    <Goal
      title="Personal links and email invitations"
      state="ready"
      words="Ready"
      line={
        setup.email ? (
          <>Create links or send email invitations in {allInterviews}.</>
        ) : (
          <>Create links in {allInterviews}.</>
        )
      }
      steps={optional}
    />
  );
};

/** Public sign-ups, from the saved settings and this environment's setup. */
const SignUpsGoal = ({
  saved,
  data,
}: {
  saved: ResearchSettings;
  data: ResearchSetup;
}) => {
  const steps: Step[] = [];
  if (!saved.versions.some((version) => data.versions.includes(version))) {
    steps.push(
      data.versions.length === 0
        ? {
            id: "chosen",
            label: "No version offered",
            action: jump(versionsPart, "Add a version"),
          }
        : {
            id: "chosen",
            label: "No version offered",
            action: jump(signUpVersionsPart, "Choose a version"),
          }
    );
  }
  if (!data.enrollmentConfigured) {
    const missing = missingPublicServices(
      data.enrollmentConfigured,
      data.invitationSetup
    );
    if (missing.length === 0) {
      steps.push({
        id: "setup",
        label: "Environment setup incomplete",
        detail: inEnvironment,
      });
    } else {
      for (const service of missing) {
        steps.push({
          id: service,
          label: publicServices[service].label,
          detail: inEnvironment,
        });
      }
    }
  }
  if (!saved.publicRegistration) {
    return (
      <Goal
        title="Public sign-ups"
        state="off"
        words="Off"
        line={
          steps.length === 0 ? (
            <>Public sign-ups are turned off. {jump(signUpsPart, "Turn on")}</>
          ) : (
            "Public sign-ups are turned off. To turn them on:"
          )
        }
        steps={steps}
      />
    );
  }
  if (steps.length > 0) {
    return (
      <Goal
        title="Public sign-ups"
        state="waiting"
        words="Closed"
        line="Turned on, but closed until these are ready:"
        steps={steps}
      />
    );
  }
  if (saved.paused) {
    return (
      <Goal
        title="Public sign-ups"
        state="waiting"
        words="Paused"
        line="Open again once interviews resume."
        steps={[]}
      />
    );
  }
  return (
    <Goal
      title="Public sign-ups"
      state="ready"
      words="Open"
      line={`Open on Grasp Research. Shared limit of ${whole(saved.dailyLimit)} ${plural(saved.dailyLimit, "email", "emails")} a day (resets at midnight UTC).`}
      steps={[]}
    />
  );
};

/** The saved settings' status, never the form's edits. */
const Status = ({
  saved,
  data,
  changed,
}: {
  saved: ResearchSettings;
  data: ResearchSetup;
  changed: boolean;
}) => (
  <PagePart
    title="Status"
    description={
      saved.paused ? (
        <>
          Interviews are paused. {jump(availabilityPart, "Resume interviews")}
        </>
      ) : (
        "Checks saved settings and service configuration. Service availability can change."
      )
    }
    action={
      changed ? (
        <Badge dot variant="warning">
          Doesn’t include unsaved edits
        </Badge>
      ) : null
    }
  >
    <div {...stylex.props(styles.goals)}>
      <LinksGoal saved={saved} data={data} />
      <SignUpsGoal saved={saved} data={data} />
    </div>
  </PagePart>
);

/** How public sign-ups are assigned across the chosen active versions, in words. */
const splitWords = (count: number): string => {
  if (count === 0) {
    return "Choose at least one. Each sign-up is assigned one at random.";
  }
  return count === 1
    ? "Every sign-up uses this version."
    : `Sign-ups are assigned randomly across the ${whole(count)} chosen versions (about ${Math.round(100 / count)}% each).`;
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

/** A change to the form: the settings it sets, the others kept. */
type Change = (next: Partial<ResearchSettings>) => void;

/** The settings as the form stands, the saved ones they started from and are now, and the way to change them. */
interface Form {
  settings: ResearchSettings;
  /** What the edits started from: a part with edits says "Unsaved". */
  base: ResearchSettings;
  /** What is saved now: what saving would change. */
  saved: ResearchSettings;
  change: Change;
}

const Availability = ({ settings, base, saved, change }: Form) => (
  <FormPart
    id={availabilityPart}
    title="Availability"
    unsaved={differs(settings, base, ["paused"])}
  >
    <FieldGroup controls="fit">
      <Field orientation="responsive">
        <FieldContent>
          <FieldLabel>Pause interviews</FieldLabel>
          <FieldDescription>
            Pausing blocks invitations, resends and sign-ups. No one can join
            while paused. Interviews in progress can still save, and results
            stay available.
          </FieldDescription>
          {settings.paused === saved.paused ? null : (
            <output {...stylex.props(styles.status)}>
              <Badge dot variant="warning">
                {settings.paused
                  ? "Pauses when you save"
                  : "Resumes when you save"}
              </Badge>
            </output>
          )}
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

/** The versions public sign-ups are given: the active ones, and any archived one still checked. */
const SignUpVersions = ({
  settings,
  base,
  saved,
  change,
  active,
}: Form & { active: readonly string[] }) => {
  // Versions checked but no longer active stay listed, to uncheck.
  const unknown = [
    ...new Set([...saved.versions, ...base.versions, ...settings.versions]),
  ].filter((version) => !active.includes(version));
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
                    Archived, so it isn’t assigned to new sign-ups. Uncheck to
                    remove.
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
        <li>Verify the agent’s privacy settings and retention limits.</li>
        <li>
          Complete a staging interview on a phone, then verify the review, audio
          playback, and deletion.
        </li>
      </ol>
    </CollapsibleContent>
  </Collapsible>
);

/** Why the switch can't turn on, and the way to what it needs. */
const unlockHint = ({
  chosen,
  hasActive,
  enrollmentConfigured,
  invitationSetup,
}: {
  chosen: boolean;
  hasActive: boolean;
  enrollmentConfigured: boolean;
  invitationSetup: ResearchSetup["invitationSetup"];
}): ReactNode => {
  let version: ReactNode = null;
  if (!chosen) {
    version = hasActive ? (
      "Choose a version below to turn this on."
    ) : (
      <>{jump(versionsPart, "Add an interviewer version")} to turn this on.</>
    );
  }
  return (
    <>
      {version}
      {!chosen && !enrollmentConfigured ? " " : null}
      {enrollmentConfigured
        ? null
        : missingSetupSentence(enrollmentConfigured, invitationSetup)}
    </>
  );
};

/**
 * What saving does to public sign-ups, beside their switch. Only marked as
 * waiting for a save when it changes them: open or closed, or the versions
 * and limit while they're open.
 */
const signUpState = (
  settings: ResearchSettings,
  saved: ResearchSettings,
  data: ResearchSetup
): {
  words: string;
  variant: "success" | "warning" | "default";
  open: boolean;
} => {
  const open = closedBecause(settings, data) === null;
  const openNow = closedBecause(saved, data) === null;
  if (open && !openNow) {
    return { words: "Sign-ups open when you save", variant: "warning", open };
  }
  if (!open && openNow) {
    return { words: "Sign-ups close when you save", variant: "warning", open };
  }
  if (open && differs(settings, saved, ["versions", "dailyLimit"])) {
    return {
      words: "Sign-ups open, updated when you save",
      variant: "warning",
      open,
    };
  }
  return open
    ? { words: "Sign-ups open", variant: "success", open }
    : { words: "Sign-ups closed", variant: "default", open };
};

/**
 * Public sign-ups: the switch (it won't turn on without what they need, and
 * always turns off), the versions they are given, and the daily limit.
 */
const PublicSignUps = ({ data, ...form }: Form & { data: ResearchSetup }) => {
  const { settings, base, saved, change } = form;
  const active = data.versions;
  const chosen = settings.versions.some((version) => active.includes(version));
  const locked =
    !settings.publicRegistration && !(chosen && data.enrollmentConfigured);
  const state = signUpState(settings, saved, data);
  let detail: ReactNode = null;
  if (locked) {
    detail = unlockHint({
      chosen,
      hasActive: active.length > 0,
      enrollmentConfigured: data.enrollmentConfigured,
      invitationSetup: data.invitationSetup,
    });
  } else if (state.open) {
    detail = `Shared limit of ${whole(settings.dailyLimit)} ${plural(settings.dailyLimit, "email", "emails")} a day.`;
  } else if (settings.publicRegistration) {
    detail = closedBecause(settings, data);
  }
  const limitProblem =
    Number.isInteger(settings.dailyLimit) && settings.dailyLimit >= 1
      ? null
      : "Allow at least 1 email a day.";
  return (
    <FormPart
      id={signUpsPart}
      title="Public sign-ups"
      description="Anyone can request a private link on Grasp Research. To join, participants must agree to recording and to Grasp using their audio to train Stephen."
      unsaved={differs(settings, base, [
        "publicRegistration",
        "versions",
        "dailyLimit",
      ])}
      footer={signUpSteps}
    >
      <FieldGroup controls="fit">
        <Field orientation="responsive" disabled={locked}>
          <FieldContent>
            <FieldLabel>Accept public sign-ups</FieldLabel>
            <output {...stylex.props(styles.status)}>
              <Badge dot variant={state.variant}>
                {state.words}
              </Badge>
              {detail === null ? null : (
                <Text as="span" size="sm" color="muted">
                  {detail}
                </Text>
              )}
            </output>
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
            <FieldLabel>Daily email limit</FieldLabel>
            {limitProblem === null ? (
              <FieldDescription>
                {settings.dailyLimit === saved.dailyLimit
                  ? "Shared across public sign-ups, staff email invitations, and resends. Public sign-ups use at most half, rounded up. Resets at midnight UTC."
                  : `Shared across public sign-ups, staff email invitations, and resends. Public sign-ups use at most half, rounded up. Resets at midnight UTC. Now: ${whole(saved.dailyLimit)} a day.`}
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
      What expires when and anonymous statistics
    </CollapsibleTrigger>
    <CollapsibleContent>
      <ul {...stylex.props(styles.list, styles.details)}>
        <li>
          {`Personal invitations can set any limit from 1 to ${whole(labRetentionDays)} days. Changing the default does not change existing interviews.`}
        </li>
        <li>
          {`Contact details (email, name, personal message, and work profile) are deleted within ${whole(labContactRetentionDays)} days of invitation.`}
        </li>
        <li>
          {`Unaccepted invitations expire within ${whole(labInviteDays)} days of invitation, or sooner if retention is shorter.`}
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

/** The periods staff usually keep interviews for; any other is a custom number of days. */
const retentionPresets = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "6 months (180 days)" },
  { value: "365", label: "1 year (365 days)" },
  { value: "730", label: "2 years (730 days)" },
  {
    value: String(labRetentionDays),
    label: `5 years (${whole(labRetentionDays)} days, default)`,
  },
] as const;

const customRetention = "custom";

const isPreset = (days: number) =>
  retentionPresets.some(({ value }) => value === String(days));

const isValidRetention = (days: number): boolean =>
  Number.isInteger(days) && days >= 1 && days <= labRetentionDays;

/** Approximate years or months when a custom day count is long enough to help. */
const aboutDuration = (days: number): string | null => {
  if (!isValidRetention(days)) {
    return null;
  }
  if (days >= 365) {
    const years = Math.round((days / 365) * 10) / 10;
    return `About ${years} ${plural(years, "year", "years")}`;
  }
  if (days >= 60) {
    return `About ${Math.round(days / 30)} months`;
  }
  return null;
};

/**
 * How long new interviews are kept by default: a usual period, or a custom
 * number of days. Personal invitations can set their own within the range.
 */
const Retention = ({ settings, base, saved, change }: Form) => {
  const days = settings.retentionDays;
  // Custom stays open while its days are typed, even through a preset's number.
  const [customChosen, setCustomChosen] = useState(() => !isPreset(days));
  const custom = customChosen || !isPreset(days);
  const valid = isValidRetention(days);
  const about = aboutDuration(days);
  const savedNote =
    days === saved.retentionDays
      ? ""
      : ` Saved: ${whole(saved.retentionDays)} ${plural(saved.retentionDays, "day", "days")}.`;
  return (
    <FormPart
      id="retention"
      title="Retention"
      description="Grasp records and keeps both voices and transcripts, separate from ElevenLabs."
      unsaved={differs(settings, base, ["retentionDays"])}
      footer={expiries}
    >
      <FieldGroup controls="fit">
        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel>Keep interviews and audio for</FieldLabel>
            <FieldDescription>
              <span {...stylex.props(styles.figure)}>
                {`Default for new invitations and public sign-ups, counted after invitation. Personal invitations can set their own limit.${savedNote}`}
              </span>
            </FieldDescription>
          </FieldContent>
          <Choice
            label="Keep interviews and audio for"
            size="sm"
            items={[
              ...retentionPresets,
              { value: customRetention, label: "Custom number of days" },
            ]}
            value={custom ? customRetention : String(days)}
            onValueChange={(value) => {
              setCustomChosen(value === customRetention);
              if (value !== customRetention) {
                change({ retentionDays: Number(value) });
              }
            }}
          />
        </Field>
        {custom ? (
          <Field
            orientation="responsive"
            {...(valid ? {} : { "data-invalid": true })}
          >
            <FieldContent>
              <FieldLabel>Days to keep</FieldLabel>
              {valid ? (
                <FieldDescription>
                  <span {...stylex.props(styles.figure)}>
                    {about === null
                      ? `1 to ${whole(labRetentionDays)} days.`
                      : `${about}. 1 to ${whole(labRetentionDays)} days.`}
                  </span>
                </FieldDescription>
              ) : (
                <FieldError>{`Enter 1 to ${whole(labRetentionDays)} days.`}</FieldError>
              )}
            </FieldContent>
            <NumberField
              min={1}
              max={labRetentionDays}
              size="sm"
              suffix="days"
              style={styles.number}
              value={days}
              onValueChange={(retentionDays) => {
                change({ retentionDays: retentionDays ?? 0 });
              }}
            />
          </Field>
        ) : null}
      </FieldGroup>
    </FormPart>
  );
};

const names = (keys: readonly SettingKey[]) =>
  formatList(keys.map((key) => settingNames[key]));

/** Saved settings that changed while staff edited: what changed, and the two ways on. */
const Conflict = ({
  draft,
  base,
  latest,
  keep,
  discard,
}: {
  draft: ResearchSettings;
  base: ResearchSettings;
  latest: ResearchSettings;
  keep: () => void;
  discard: () => void;
}) => {
  const theirs = changedKeys(base, latest);
  const mine = new Set(changedKeys(draft, base));
  const replaced = theirs.filter(
    (key) => mine.has(key) && changedKeys(draft, latest, [key]).length > 0
  );
  return (
    <Alert variant="warning">
      <AlertTitle>Settings were saved while you were editing</AlertTitle>
      <AlertDescription>
        {`Changed: ${names(theirs)}. ${
          replaced.length === 0
            ? "Your edits are still here."
            : `Keeping your edits replaces ${names(replaced)}.`
        }`}
      </AlertDescription>
      <AlertAction>
        <Button type="button" size="xs" onClick={keep}>
          Keep my edits
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={discard}>
          Use saved settings
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** Keep pending edits and conflicts in view without covering saved settings. */
const SaveBar = ({
  changed,
  blocked,
  notice,
  save,
  discard,
}: {
  changed: boolean;
  /** Saving waits for staff to settle a change saved meanwhile. */
  blocked: boolean;
  notice: ReactNode;
  save: () => Promise<void>;
  discard: () => void;
}) => (
  <div
    {...stylex.props(
      styles.bar,
      (changed || notice !== null) && styles.editing
    )}
  >
    {notice}
    <div {...stylex.props(styles.barRow)}>
      <output {...stylex.props(styles.status)}>
        <Badge dot variant={changed ? "warning" : "success"}>
          {changed ? "Unsaved changes" : "All changes saved"}
        </Badge>
      </output>
      <div {...stylex.props(styles.actions)}>
        <Button
          variant="ghost"
          disabled={!changed && notice === null}
          onClick={discard}
        >
          Discard changes
        </Button>
        <Button
          disabled={!changed || blocked}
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
  const draft = useSettingsDraft(data.settings);
  const [error, setError] = useState<string | null>(null);
  const form: Form = {
    settings: draft.settings,
    base: draft.base,
    saved: draft.latest,
    change: draft.change,
  };
  const save = async () => {
    if (!draft.changed || draft.stale) {
      return;
    }
    const next = researchSettingsSchema.safeParse(draft.settings);
    if (!next.success) {
      setError("Fix the highlighted settings, then save again.");
      throw new Error("Not saved");
    }
    setError(null);
    // Sent with the saved settings the edits started from, so a change
    // saved meanwhile is refused.
    const result = await requestLab({
      action: "settings",
      settings: next.data,
      expected: draft.base,
    });
    if (result.type === "error") {
      // Refused for a change saved meanwhile: show it beside the edits,
      // which stay, rather than the refusal.
      const now = await requestLab({ action: "research" });
      if (now.type === "research" && differs(now.settings, draft.base)) {
        draft.found(now.settings);
        refresh();
        throw new Error("Not saved");
      }
      setError(result.message);
      throw new Error(result.message);
    }
    draft.saved(next.data);
    refresh();
  };
  const discard = () => {
    draft.discard();
    setError(null);
  };
  let notice: ReactNode = null;
  if (draft.stale) {
    notice = (
      <Conflict
        draft={draft.settings}
        base={draft.base}
        latest={draft.latest}
        keep={draft.keep}
        discard={discard}
      />
    );
  } else if (error !== null) {
    notice = (
      <Alert variant="destructive">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  return (
    <div {...stylex.props(styles.page)}>
      <Status saved={draft.latest} data={data} changed={draft.changed} />
      <InterviewerVersions versions={data.interviewers} changed={refresh} />
      <div {...stylex.props(styles.form)}>
        <Availability {...form} />
        <PublicSignUps {...form} data={data} />
        <Retention {...form} />
        <SaveBar
          changed={draft.changed}
          blocked={draft.stale}
          notice={notice}
          save={save}
          discard={discard}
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
        <SettingsForm data={data} refresh={refresh} />
      </ResearchPage>
    )}
  </ResearchLoad>
);
