/**
 * Interviewer versions, as staff manage them in Settings: each one
 * ElevenLabs agent with the public labels of its prompt, model, voice and
 * conversation settings, and staff's word that the provider records
 * nothing and keeps a conversation at most so many days. A version never
 * changes: a new configuration is a new version under a new label, so
 * results stay comparable. Archiving takes a version off new invites and
 * public sign-ups; its interviews and results stay.
 */
import { productionInterviewAgent } from "@grasp-os/shared/interview-context";
import { interviewerVersionInputSchema } from "@grasp-os/shared/interview-lab";
import type {
  InterviewerVersion,
  InterviewerVersionInput,
} from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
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
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { ArchiveIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { PagePart } from "../admin/page-part.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { requestLab } from "./manage.ts";

const styles = stylex.create({
  list: { display: "grid", gap: space["3"] },
  card: { display: "grid", gap: space["3"] },
  form: { display: "grid", gap: space["5"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  badges: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

/** What staff confirmed of the provider when they added the version, in a few words. */
const attestationOf = ({
  providerRetentionDays: days,
}: Pick<InterviewerVersion, "providerRetentionDays">): string =>
  days === 0
    ? "Provider recording off · no retention"
    : `Provider recording off · ≤ ${days}d retention`;

const dateOf = (at: number) => formatDate(new Date(at).toISOString());

// Staff are named by their Access email. A version imported from the
// lab's earlier configuration names no one.
const addedWords = ({ createdAt, createdBy }: InterviewerVersion) =>
  createdBy.includes("@")
    ? `Added ${dateOf(createdAt)} by ${createdBy}`
    : `Imported ${dateOf(createdAt)} from the earlier configuration`;

const ArchiveVersion = ({
  version,
  archived,
}: {
  version: InterviewerVersion;
  archived: () => void;
}) => (
  <ConfirmDialog
    trigger={
      <Button size="sm" variant="ghost" aria-label={`Archive ${version.label}`}>
        <Icon icon={ArchiveIcon} />
        Archive
      </Button>
    }
    title={`Archive ${version.label}?`}
    description="It can no longer be used for new invites or public sign-ups, and public sign-ups stop giving it out (closing sign-ups if it was the last enabled version). Invites already sent with it still work, and every interview and result it has stays. A label is never reused."
    confirm="Archive version"
    command={{ action: "archiveVersion", label: version.label }}
    done={archived}
  />
);

const VersionCard = ({
  version,
  changed,
}: {
  version: InterviewerVersion;
  changed: () => void;
}) => {
  const { archivedAt, archivedBy } = version;
  return (
    <Card asChild variant="outline" size="sm">
      <section>
        <CardHeader>
          <CardTitle>{version.label}</CardTitle>
          <CardDescription>
            {archivedAt === null
              ? addedWords(version)
              : `${addedWords(version)} · Archived ${dateOf(archivedAt)}${archivedBy === null ? "" : ` by ${archivedBy}`}`}
          </CardDescription>
          {archivedAt === null ? (
            <CardAction>
              <ArchiveVersion version={version} archived={changed} />
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.card)}>
            <div {...stylex.props(styles.badges)}>
              <Badge dot variant={archivedAt === null ? "success" : "default"}>
                {archivedAt === null ? "Active" : "Archived"}
              </Badge>
              <Badge variant="outline">{attestationOf(version)}</Badge>
            </div>
            <KeyValueList
              orientation="horizontal"
              divided
              items={[
                {
                  id: "agent",
                  label: "ElevenLabs agent",
                  value: version.agentId,
                  mono: true,
                  copyable: true,
                },
                {
                  id: "prompt",
                  label: "Prompt version",
                  value: version.promptVersion,
                },
                { id: "model", label: "Model", value: version.model },
                { id: "voice", label: "Voice", value: version.voice },
                {
                  id: "settings",
                  label: "Conversation settings",
                  value: version.conversationSettings,
                },
              ]}
            />
          </div>
        </CardContent>
      </section>
    </Card>
  );
};

/** The add form's fields as typed: words, the retention days and the attestation. */
interface Draft {
  label: string;
  agentId: string;
  promptVersion: string;
  model: string;
  voice: string;
  conversationSettings: string;
  providerRetentionDays: number | null;
  providerRecordingOff: boolean;
}
type DraftField = keyof Draft;
const blank: Draft = {
  label: "",
  agentId: "",
  promptVersion: "",
  model: "",
  voice: "",
  conversationSettings: "",
  providerRetentionDays: 0,
  providerRecordingOff: false,
};

const identifierWords =
  "Use up to 128 letters, digits, spaces and . _ : / -, starting with a letter or a digit. “unspecified” is taken.";
/** What to fix in a field the version's schema refused. */
const fieldWords: Record<DraftField, string> = {
  label: "Enter a label of up to 64 characters, such as “Stephen v2”.",
  agentId:
    "Enter the agent’s ID from ElevenLabs: “agent_” followed by letters and digits.",
  promptVersion: identifierWords,
  model: identifierWords,
  voice: identifierWords,
  conversationSettings: identifierWords,
  providerRetentionDays: "Enter 0 to 30 days.",
  providerRecordingOff:
    "Confirm the provider settings in ElevenLabs before adding the version.",
};
const isField = (key: PropertyKey | undefined): key is DraftField =>
  typeof key === "string" && Object.hasOwn(fieldWords, key);

/**
 * The version to add, or what to fix in each field: the shared schema's
 * checks, the lab's own, said here first in words of each field. A label
 * is never reused, archived versions' included, and the agent is never
 * the one client interviews use.
 */
const versionOf = (
  draft: Draft,
  taken: readonly InterviewerVersion[]
):
  | { version: InterviewerVersionInput }
  | { problems: Partial<Record<DraftField, string>> } => {
  const typed = {
    ...draft,
    label: draft.label.trim(),
    agentId: draft.agentId.trim(),
    promptVersion: draft.promptVersion.trim(),
    model: draft.model.trim(),
    voice: draft.voice.trim(),
    conversationSettings: draft.conversationSettings.trim(),
  };
  const parsed = interviewerVersionInputSchema.safeParse(typed);
  const problems: Partial<Record<DraftField, string>> = {};
  for (const { path } of parsed.success ? [] : parsed.error.issues) {
    const [field] = path;
    if (isField(field)) {
      problems[field] ??= fieldWords[field];
    }
  }
  const owner = taken.find(({ label }) => label === typed.label);
  if (owner !== undefined) {
    problems.label = `${owner.archivedAt === null ? "A version" : "An archived version"} already has this label. Labels are never reused: give this configuration a new one.`;
  }
  if (typed.agentId === productionInterviewAgent) {
    problems.agentId =
      "This is the agent client interviews use. Create a separate ElevenLabs agent for Research.";
  }
  return parsed.success && Object.keys(problems).length === 0
    ? { version: parsed.data }
    : { problems };
};

const TextField = ({
  field,
  label,
  description,
  placeholder,
  draft,
  problems,
  change,
  mono = false,
}: {
  field: Exclude<DraftField, "providerRetentionDays" | "providerRecordingOff">;
  label: string;
  description?: string;
  placeholder?: string;
  draft: Draft;
  problems: Partial<Record<DraftField, string>>;
  change: (next: Partial<Draft>) => void;
  mono?: boolean;
}) => (
  <Field data-invalid={problems[field] !== undefined}>
    <FieldLabel>{label}</FieldLabel>
    <Input
      name={field}
      autoComplete="off"
      spellCheck={false}
      maxLength={field === "label" ? 64 : 128}
      placeholder={placeholder}
      value={draft[field]}
      mono={mono}
      onChange={(event) => {
        change({ [field]: event.currentTarget.value });
      }}
    />
    {problems[field] === undefined ? null : (
      <FieldError>{problems[field]}</FieldError>
    )}
    {problems[field] !== undefined || description === undefined ? null : (
      <FieldDescription>{description}</FieldDescription>
    )}
  </Field>
);

/** Adds an interviewer version: its labels, its agent and staff's word on the provider. */
const AddVersion = ({
  taken,
  added,
}: {
  taken: readonly InterviewerVersion[];
  added: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(blank);
  const [problems, setProblems] = useState<Partial<Record<DraftField, string>>>(
    {}
  );
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<Draft>) => {
    setDraft((now) => ({ ...now, ...next }));
    // A field changed is checked again on the next submit.
    setProblems((now) =>
      Object.fromEntries(
        Object.entries(now).filter(([field]) => !Object.hasOwn(next, field))
      )
    );
  };
  const reset = (next: boolean) => {
    if (busy) {
      return;
    }
    setOpen(next);
    setDraft(blank);
    setProblems({});
    setError(null);
  };
  const submit = async () => {
    const checked = versionOf(draft, taken);
    if ("problems" in checked) {
      setProblems(checked.problems);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await requestLab({
      action: "addVersion",
      version: checked.version,
    });
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    reset(false);
    added();
  };
  const field = { draft, problems, change };
  return (
    <Dialog open={open} dismissible={!busy} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Icon icon={PlusIcon} />
          Add version
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Add an interviewer version</DialogTitle>
          <DialogDescription>
            One ElevenLabs agent and the labels of its configuration. A version
            can’t be changed once added: for a new prompt, model, voice or
            setting, add a new version.
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) {
              void submit();
            }
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
              <TextField
                {...field}
                field="label"
                label="Label"
                placeholder="Stephen v2"
                description="How invites, results and comparisons name it. Never reused."
              />
              <TextField
                {...field}
                field="agentId"
                label="ElevenLabs agent ID"
                placeholder="agent_…"
                description="A Research agent of its own, never the one client interviews use."
                mono
              />
              <div {...stylex.props(styles.pair)}>
                <TextField
                  {...field}
                  field="promptVersion"
                  label="Prompt version"
                  placeholder="prompt-1"
                />
                <TextField
                  {...field}
                  field="model"
                  label="Model"
                  placeholder="The agent’s LLM"
                />
                <TextField
                  {...field}
                  field="voice"
                  label="Voice"
                  placeholder="The voice’s name"
                />
                <TextField
                  {...field}
                  field="conversationSettings"
                  label="Conversation settings"
                  placeholder="settings-1"
                />
              </div>
              <FieldDescription>
                Public labels only, as results show them: never a prompt’s text,
                a key or a provider’s raw settings.
              </FieldDescription>
              <Field
                data-invalid={problems.providerRetentionDays !== undefined}
              >
                <FieldLabel>Provider retention (days)</FieldLabel>
                <NumberField
                  name="providerRetentionDays"
                  min={0}
                  max={30}
                  value={draft.providerRetentionDays}
                  onValueChange={(providerRetentionDays) => {
                    change({
                      providerRetentionDays,
                      providerRecordingOff: false,
                    });
                  }}
                />
                {problems.providerRetentionDays === undefined ? (
                  <FieldDescription>
                    The most days ElevenLabs keeps a conversation, as its
                    agent’s privacy settings say: 0 to 30. Participants are told
                    this.
                  </FieldDescription>
                ) : (
                  <FieldError>{problems.providerRetentionDays}</FieldError>
                )}
              </Field>
              <Field
                orientation="horizontal"
                data-invalid={problems.providerRecordingOff !== undefined}
              >
                <Checkbox
                  name="providerRecordingOff"
                  checked={draft.providerRecordingOff}
                  onCheckedChange={(checked) => {
                    change({ providerRecordingOff: checked === true });
                  }}
                />
                <FieldContent>
                  <FieldLabel>
                    {`I confirmed in ElevenLabs that provider-side recording is turned off and retention is at most ${draft.providerRetentionDays ?? 0} ${plural(draft.providerRetentionDays ?? 0, "day", "days")}.`}
                  </FieldLabel>
                  {problems.providerRecordingOff === undefined ? null : (
                    <FieldError>{problems.providerRecordingOff}</FieldError>
                  )}
                </FieldContent>
              </Field>
              {error === null ? null : (
                <Alert variant="destructive">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                reset(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Add version
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** Settings' interviewer versions: the active ones, a way to add one, then the archived ones. */
export const InterviewerVersions = ({
  versions,
  changed,
}: {
  /** Every version, archived ones included, oldest first. */
  versions: readonly InterviewerVersion[];
  /** Reads Research again after a version was added or archived. */
  changed: () => void;
}) => {
  const active = versions.filter(({ archivedAt }) => archivedAt === null);
  const archived = versions.filter(({ archivedAt }) => archivedAt !== null);
  return (
    <PagePart
      title="Interviewer versions"
      description="The ElevenLabs agents participants talk to. Invites and public sign-ups use only active versions."
      action={<AddVersion taken={versions} added={changed} />}
    >
      {active.length === 0 ? (
        <Alert variant="warning">
          <AlertTitle>No active interviewer version</AlertTitle>
          <AlertDescription>
            Add one before inviting participants or opening public sign-ups.
          </AlertDescription>
        </Alert>
      ) : (
        <div {...stylex.props(styles.list)}>
          {active.map((version) => (
            <VersionCard
              key={version.label}
              version={version}
              changed={changed}
            />
          ))}
        </div>
      )}
      {archived.length === 0 ? null : (
        <Accordion>
          <AccordionItem value="archived">
            <AccordionTrigger>
              {`${archived.length} archived ${plural(archived.length, "version", "versions")}`}
            </AccordionTrigger>
            <AccordionContent>
              <div {...stylex.props(styles.list)}>
                {archived.map((version) => (
                  <VersionCard
                    key={version.label}
                    version={version}
                    changed={changed}
                  />
                ))}
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </PagePart>
  );
};
