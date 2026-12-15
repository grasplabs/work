/**
 * Research's settings, set out as the tasks staff do. First how ready the
 * lab is, for personal invites and for public sign-ups, each step with the
 * way to it; then the interviewer versions staff add and archive; then one
 * form: the pause for everything and public sign-ups (off until staff turn
 * them on), which versions public sign-ups are randomly given, a daily
 * limit and how long interviews are kept. The readiness and the sign-ups'
 * status read the form as it stands, saved or not. Saving the form sends
 * what was read, so a change someone else made meanwhile is refused rather
 * than overwritten.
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
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Link } from "@grasp-os/ui/components/link";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";

import { PagePart, PartNote } from "../admin/page-part.tsx";
import { plural, whole } from "../admin/words.ts";
import { Checklist, doneWords } from "./checklist.tsx";
import type { Check } from "./checklist.tsx";
import type { Loaded, ResearchSetup } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { InterviewerVersions, versionsPart } from "./versions.tsx";

const styles = stylex.create({
  page: { display: "grid", gap: space["10"], maxWidth: "52rem" },
  form: { display: "grid", gap: space["10"] },
  stack: { display: "grid", gap: space["5"] },
  goals: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))",
    gap: space["4"],
  },
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 15rem), 1fr))",
    gap: space["4"],
    alignItems: "start",
  },
  choices: { display: "grid", gap: space["3"] },
  steps: {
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
  // Public sign-ups' state as the form stands, said when it changes.
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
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

// Where the readiness's links lead: the parts of this page that do a step.
const availabilityPart = "availability";
const signUpVersionsPart = "sign-up-versions";

const jump = (part: string, words: string) => (
  <Link href={`#${part}`}>{words}</Link>
);

/** What personal invites need, as the form stands. */
const inviteChecks = (
  settings: ResearchSettings,
  data: ResearchSetup
): Check[] => {
  const personas = new Set(
    data.personas.filter(({ archived }) => !archived).map(({ id }) => id)
  ).size;
  return [
    {
      id: "version",
      label: "Interviewer version added",
      done: data.versions.length > 0,
      detail:
        data.versions.length > 0
          ? `${whole(data.versions.length)} active ${plural(data.versions.length, "version", "versions")}`
          : "The voice agent participants talk to.",
      action: jump(versionsPart, "Add a version"),
    },
    {
      id: "running",
      label: "Interviews running",
      done: !settings.paused,
      detail: settings.paused ? "Paused: nobody can join." : undefined,
      action: jump(availabilityPart, "Resume interviews"),
    },
    {
      id: "persona",
      label: "Persona to play",
      done: personas > 0,
      optional: true,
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
};

/** What public sign-ups need, as the form stands. */
const signUpChecks = (
  settings: ResearchSettings,
  data: ResearchSetup
): Check[] => [
  {
    id: "version",
    label: "Interviewer version added",
    done: data.versions.length > 0,
    action: jump(versionsPart, "Add a version"),
  },
  {
    id: "chosen",
    label: "Versions selected for public sign-ups",
    done: settings.versions.some((version) => data.versions.includes(version)),
    action: jump(signUpVersionsPart, "Select versions"),
  },
  {
    id: "configured",
    label: "Email, Turnstile, ElevenLabs, and audio storage configured",
    done: data.enrollmentConfigured,
    detail: data.enrollmentConfigured
      ? undefined
      : "Set in this environment’s configuration, not on this page.",
  },
  {
    id: "on",
    label: "Public sign-ups turned on",
    done: settings.publicRegistration,
    action: jump(availabilityPart, "Turn them on"),
  },
  {
    id: "running",
    label: "Interviews running",
    done: !settings.paused,
    action: jump(availabilityPart, "Resume interviews"),
  },
];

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

const Readiness = ({
  settings,
  data,
  changed,
}: {
  settings: ResearchSettings;
  data: ResearchSetup;
  /** The form has changes not yet saved, which the readiness already shows. */
  changed: boolean;
}) => {
  const closed = closedBecause(settings, data);
  const open = closed === null;
  const invites = inviteChecks(settings, data);
  const inviteReady = invites.every(
    ({ done, optional }) => done || optional === true
  );
  let inviteNext =
    "Send private links by email, or share them yourself, from All interviews.";
  if (data.versions.length === 0) {
    inviteNext = "Add an interviewer version to start inviting people.";
  } else if (settings.paused) {
    inviteNext = "Resume interviews to send invitations again.";
  }
  return (
    <PagePart
      title="Readiness"
      description={
        changed
          ? "What’s in place for invites and public sign-ups, including changes you haven’t saved yet."
          : "What’s in place for invites and public sign-ups, and what’s left to do."
      }
    >
      <div {...stylex.props(styles.goals)}>
        <Goal
          title="Personal invites"
          ready={inviteReady}
          state={inviteReady ? "Ready" : "Not ready"}
          next={inviteNext}
          checks={invites}
        />
        <Goal
          title="Public sign-ups"
          ready={open}
          state={open ? "Open" : "Closed"}
          next={
            closed ??
            "Anyone can request a private interview link on Grasp Research."
          }
          checks={signUpChecks(settings, data)}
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
  return `New interviews and audio are deleted ${whole(days)} ${plural(days, "day", "days")} after invitation${about}.`;
};

/** How public sign-ups are shared over the checked active versions, in words. */
const splitWords = (count: number): string => {
  if (count === 0) {
    return "Each public sign-up is randomly assigned one of the checked versions.";
  }
  return count === 1
    ? "Every public sign-up gets the checked version."
    : `Each public sign-up is randomly assigned one of the ${whole(count)} checked versions, about ${Math.round(100 / count)}% each.`;
};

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
  const active = data.versions;
  // Include both persisted and locally checked versions that are no longer
  // active so an unsaved selection archived above stays visible to uncheck.
  const unknown = [...new Set([...read.versions, ...settings.versions])].filter(
    (version) => !active.includes(version)
  );
  const closed = closedBecause(settings, data);
  const changed = JSON.stringify(settings) !== JSON.stringify(read);
  const chosen = settings.versions.filter((version) =>
    active.includes(version)
  ).length;
  const deadline = retentionWords(settings.retentionDays);
  const change = (next: Partial<ResearchSettings>) => {
    setSettings((now) => ({ ...now, ...next }));
  };
  const save = async () => {
    const next = researchSettingsSchema.safeParse(settings);
    if (!next.success) {
      setError(
        `Set retention between 1 and ${whole(labRetentionDays)} days and allow at least 1 public sign-up per day.`
      );
      throw new Error("Not saved");
    }
    setError(null);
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
      <Readiness settings={settings} data={data} changed={changed} />
      <InterviewerVersions versions={data.interviewers} changed={refresh} />
      <div {...stylex.props(styles.form)}>
        <PagePart
          id={availabilityPart}
          title="Availability"
          description="Who can take part right now."
        >
          <div {...stylex.props(styles.stack)}>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel>Pause interviews</FieldLabel>
                <FieldDescription>
                  Stops new invites, resends, public sign-ups, and joining.
                  Started interviews can still be saved, view results, and be
                  deleted.
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={settings.paused}
                onCheckedChange={(paused) => {
                  change({ paused });
                }}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel>Public sign-ups</FieldLabel>
                <FieldDescription>
                  Allow anyone to request a private interview link on Grasp
                  Research. Every new participant must agree to audio recording.
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={settings.publicRegistration}
                onCheckedChange={(publicRegistration) => {
                  change({ publicRegistration });
                }}
              />
            </Field>
            <Collapsible variant="plain" fitContent>
              <CollapsibleTrigger>
                Before turning on public sign-ups
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ol {...stylex.props(styles.steps, styles.details)}>
                  <li>Confirm the EU processing agreements.</li>
                  <li>
                    Confirm the US voice processing terms with ElevenLabs.
                  </li>
                  <li>
                    Check that the agent’s privacy settings are verified and the
                    retention limits are right.
                  </li>
                  <li>
                    Run one graded staging interview on a phone, then verify
                    audio playback and deletion.
                  </li>
                </ol>
              </CollapsibleContent>
            </Collapsible>
            <output {...stylex.props(styles.status)}>
              <Badge dot variant={closed === null ? "success" : "default"}>
                {closed === null ? "Sign-ups open" : "Sign-ups closed"}
              </Badge>
              {closed === null ? (
                <PartNote>
                  {`Up to ${whole(settings.dailyLimit)} public ${plural(settings.dailyLimit, "sign-up", "sign-ups")} a day.`}
                </PartNote>
              ) : (
                <PartNote>{closed}</PartNote>
              )}
            </output>
          </div>
        </PagePart>
        <PagePart
          id={signUpVersionsPart}
          title="Versions for public sign-ups"
          description={splitWords(chosen)}
        >
          {active.length === 0 && unknown.length === 0 ? (
            <PartNote>
              Add an interviewer version above before opening public sign-ups.
            </PartNote>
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
                            : settings.versions.filter(
                                (item) => item !== version
                              ),
                      });
                    }}
                  />
                  <FieldContent>
                    <FieldLabel>{version}</FieldLabel>
                    {active.includes(version) ? null : (
                      <FieldDescription>
                        Archived — won’t receive new sign-ups. Uncheck to tidy
                        up.
                      </FieldDescription>
                    )}
                  </FieldContent>
                </Field>
              ))}
            </div>
          )}
        </PagePart>
        <PagePart title="Limits and retention">
          <div {...stylex.props(styles.stack)}>
            <div {...stylex.props(styles.fields)}>
              <Field>
                <FieldLabel>Public sign-ups per day</FieldLabel>
                <NumberField
                  min={1}
                  value={settings.dailyLimit}
                  onValueChange={(dailyLimit) => {
                    change({ dailyLimit: dailyLimit ?? 0 });
                  }}
                />
              </Field>
              <Field>
                <FieldLabel>Default retention (days)</FieldLabel>
                <NumberField
                  min={1}
                  max={labRetentionDays}
                  value={settings.retentionDays}
                  onValueChange={(retentionDays) => {
                    change({ retentionDays: retentionDays ?? 0 });
                  }}
                />
                <FieldDescription>
                  {`Default for new invites and public sign-ups (1–${whole(labRetentionDays)} days / 5 years max).`}
                </FieldDescription>
              </Field>
            </div>
            {deadline === null ? null : (
              <Text size="sm" color="muted">
                <span {...stylex.props(styles.figure)}>{deadline}</span>
              </Text>
            )}
            <Collapsible variant="plain" fitContent>
              <CollapsibleTrigger>
                What expires when & anonymous statistics
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul {...stylex.props(styles.steps, styles.details)}>
                  <li>
                    {`Contact details (email, name, personal message, and own-work profile) are deleted within ${whole(labContactRetentionDays)} days of invitation.`}
                  </li>
                  <li>
                    {`Unaccepted invites expire within ${whole(labInviteDays)} days.`}
                  </li>
                  <li>
                    When a completed interview reaches its deletion date, Grasp
                    keeps anonymous statistics only if its consent terms allow
                    it and it wasn’t withdrawn, revoked, or deleted before then.
                  </li>
                  <li>
                    Withdrawing audio training permission alone does not affect
                    anonymous statistics.
                  </li>
                </ul>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </PagePart>
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <div {...stylex.props(styles.actions)}>
          <Button onClick={save} successText="Saved" errorText="Not saved">
            Save settings
          </Button>
          <Button
            variant="ghost"
            disabled={!changed && error === null}
            onClick={() => {
              setSettings(read);
              setError(null);
            }}
          >
            Discard changes
          </Button>
          {changed ? (
            <Text as="span" size="sm" color="muted">
              Unsaved changes
            </Text>
          ) : null}
        </div>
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
