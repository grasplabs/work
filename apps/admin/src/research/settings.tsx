/**
 * Research's settings: the interviewer versions staff add and archive,
 * one pause for everything, public enrollment (off until staff turn it
 * on), which interviewer versions public enrollments are randomly given, a
 * daily limit and how long interviews are kept. Saving the settings sends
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
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Switch } from "@grasp-os/ui/components/switch";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { PagePart, PartNote } from "../admin/page-part.tsx";
import type { Loaded, ResearchSetup } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { InterviewerVersions } from "./versions.tsx";

const styles = stylex.create({
  page: { display: "grid", gap: space["10"], maxWidth: "48rem" },
  form: { display: "grid", gap: space["10"], maxWidth: "40rem" },
  stack: { display: "grid", gap: space["4"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
    gap: space["4"],
  },
  actions: { display: "flex", gap: space["2"], alignItems: "center" },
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
    return "Public enrollment is off.";
  }
  if (settings.paused) {
    return "Interviews are paused.";
  }
  if (versions.length === 0) {
    return "Add an interviewer version above before opening sign-ups.";
  }
  if (!settings.versions.some((version) => versions.includes(version))) {
    return "Choose an active interviewer version for public sign-ups.";
  }
  if (!enrollmentConfigured) {
    return "Configure email, Turnstile and audio storage for this environment to open enrollment.";
  }
  return null;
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
  const change = (next: Partial<ResearchSettings>) => {
    setSettings((now) => ({ ...now, ...next }));
  };
  const save = async () => {
    const next = researchSettingsSchema.safeParse(settings);
    if (!next.success) {
      setError(
        `Keep interviews for 1 to ${labRetentionDays} days and allow at least one enrollment a day.`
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
    <div {...stylex.props(styles.form)}>
      <PagePart title="Availability">
        <div {...stylex.props(styles.stack)}>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>Pause interviews</FieldLabel>
              <FieldDescription>
                Stops new invitations, resends, enrollments and joining. Started
                interviews can still be saved, show their results and be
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
              <FieldLabel>Public enrollment</FieldLabel>
              <FieldDescription>
                Anyone can sign up by email. Every new participant must agree to
                audio recording to take part. Before enabling this, verify the
                EU processing agreements, arrangements for US voice processing
                by ElevenLabs, agent settings and retention limits. Run a graded
                staging interview and check recording playback and deletion on a
                phone.
              </FieldDescription>
            </FieldContent>
            <Switch
              checked={settings.publicRegistration}
              onCheckedChange={(publicRegistration) => {
                change({ publicRegistration });
              }}
            />
          </Field>
          <div {...stylex.props(styles.actions)}>
            <Badge dot variant={closed === null ? "success" : "default"}>
              {closed === null ? "Enrollment open" : "Enrollment closed"}
            </Badge>
            {closed === null ? null : <PartNote>{closed}</PartNote>}
          </div>
        </div>
      </PagePart>
      <PagePart
        title="Versions for public sign-ups"
        description="Each public enrollment is randomly given one of the checked versions when it is created."
      >
        {active.length === 0 && unknown.length === 0 ? (
          <PartNote>
            Add an interviewer version above before opening sign-ups.
          </PartNote>
        ) : null}
        <div {...stylex.props(styles.stack)}>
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
                    No longer active. This version won’t receive new
                    enrollments.
                  </FieldDescription>
                )}
              </FieldContent>
            </Field>
          ))}
        </div>
      </PagePart>
      <PagePart title="Limits and retention">
        <div {...stylex.props(styles.pair)}>
          <Field>
            <FieldLabel>Public enrollments a day</FieldLabel>
            <NumberField
              min={1}
              value={settings.dailyLimit}
              onValueChange={(dailyLimit) => {
                change({ dailyLimit: dailyLimit ?? 0 });
              }}
            />
          </Field>
          <Field>
            <FieldLabel>Keep interviews for (days)</FieldLabel>
            <NumberField
              min={1}
              max={labRetentionDays}
              value={settings.retentionDays}
              onValueChange={(retentionDays) => {
                change({ retentionDays: retentionDays ?? 0 });
              }}
            />
            <FieldDescription>
              {`The default for new invites and public enrollment. Grasp deletes interviews and audio within ${labRetentionDays} days (five years) of invitation, or sooner if set here. Contact details expire within ${labContactRetentionDays} days and unaccepted invites within ${labInviteDays} days. If the agreement allows it, completed interviews leave anonymous statistics at expiry unless the participant left the study or staff revoked access. Withdrawing training permission alone does not affect statistics.`}
            </FieldDescription>
          </Field>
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
          onClick={() => {
            setSettings(read);
            setError(null);
          }}
        >
          Discard changes
        </Button>
      </div>
    </div>
  );
};

export const Settings = ({ loaded }: { loaded: Loaded<ResearchSetup> }) => (
  <ResearchLoad loaded={loaded} title="Interviews">
    {(data, refresh) => (
      <ResearchPage
        title="Interviews"
        description="Interviewer versions, availability, public enrollment and how long interviews are kept."
        paused={data.settings.paused}
      >
        <div {...stylex.props(styles.page)}>
          <InterviewerVersions versions={data.interviewers} changed={refresh} />
          <SettingsForm
            key={JSON.stringify(data.settings)}
            data={data}
            refresh={refresh}
          />
        </div>
      </ResearchPage>
    )}
  </ResearchLoad>
);
