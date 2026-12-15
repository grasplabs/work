/**
 * Inviting participants: a personal link staff copy and share themselves,
 * or email invitations the service sends, for one address or up to 20 at
 * once. Either can assign a persona revision and its variant; the service
 * pins that revision when it creates the invite.
 */
import {
  labInviteDays,
  labInviteSchema,
  labRetentionDays,
  personaVariants,
} from "@grasp-os/shared/interview-lab";
import type {
  LabInvite,
  PersonaVariant,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import { interviewLocales } from "@grasp-os/shared/onboarding";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { CopyIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { formatDate, formatList, plural, whole } from "../admin/words.ts";
import { Choice } from "./choice.tsx";
import { requestLab } from "./manage.ts";
import {
  kindWords,
  languages,
  ownWork,
  ownWorkLabel,
  textOf,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  // The form holds the dialog's body and footer: it shrinks with the
  // panel, so on a phone or a short window the body scrolls and Cancel
  // and the main action stay in sight under it.
  dialogForm: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  form: { display: "grid", gap: space["6"] },
  figure: { fontVariantNumeric: "tabular-nums" },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  // What sending means for the participant, a line of its own over the
  // actions: in sight however short the window, as the actions are.
  consequence: { flexBasis: "100%" },
});

/** Most invitations one email command sends. */
export const emailBatch = 20;
const spread = "spread";

export interface InviteSetup {
  /** Interviewer versions the service has configured. */
  versions: string[];
  /** Current revisions of personas that aren't archived. */
  personas: PersonaVersion[];
  retentionDays: number;
  paused: boolean;
}

/** Addresses as typed: one per line, or separated by commas or spaces. */
export const addressesOf = (text: string): string[] => {
  const seen = new Set<string>();
  return text.split(/[\s,;]+/u).filter((address) => {
    const key = address.toLowerCase();
    if (address === "" || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

// The invite the form describes. With a persona, the profile is the
// persona's own; the name stays the participant's, for staff to find them.
const inviteOf = (
  form: FormData,
  persona: PersonaVersion | undefined,
  variant: PersonaVariant
): Record<string, unknown> => {
  const fields = Object.fromEntries(form);
  const shared = {
    name: fields.name ?? persona?.name,
    locale: fields.locale,
    version: fields.version,
    retentionDays: Number(fields.retentionDays),
  };
  return persona === undefined
    ? {
        ...shared,
        company: fields.company,
        team: fields.team,
        title: fields.title,
        kind: fields.kind,
      }
    : {
        ...shared,
        company: persona.company,
        team: persona.team,
        title: persona.title,
        kind: persona.kind,
        persona: { id: persona.id, version: persona.version, variant },
      };
};

const day = 86_400_000;

/** A whole number of days from now, as the admin writes a day. */
const daysFrom = (now: number, days: number) =>
  formatDate(new Date(now + days * day).toISOString());

/** How the addresses typed are spread over the variants: "2 open, 1 reserved". */
const spreadWords = (count: number) =>
  formatList(
    personaVariants.flatMap((variant, place) => {
      const each = Math.floor(
        (count + personaVariants.length - 1 - place) / personaVariants.length
      );
      return each === 0
        ? []
        : [`${each} ${variantWords[variant].label.toLowerCase()}`];
    })
  );

/** The days typed, while they are a retention the service takes. */
const keptOf = (days: number | null) =>
  days !== null && days >= 1 && days <= labRetentionDays ? days : null;

const InviteFields = ({
  setup,
  email,
  kept,
  now,
  onDays,
}: {
  setup: InviteSetup;
  email: boolean;
  /** The retention typed, or null while it isn't one. */
  kept: number | null;
  /** The moment the form opened, that days count from. */
  now: number;
  onDays: (days: number | null) => void;
}) => {
  const [persona, setPersona] = useState(ownWork);
  const [variant, setVariant] = useState(email ? spread : "open");
  const [emails, setEmails] = useState("");
  const chosen = setup.personas.find((option) => option.id === persona);
  const count = addressesOf(emails).length;
  const variantNote = () => {
    if (variant !== spread) {
      return variantWords[
        personaVariants.find((option) => option === variant) ?? "open"
      ].cue;
    }
    return count > 0 && count <= emailBatch
      ? `Assigned evenly across variants: ${spreadWords(count)}.`
      : "Assigned evenly across Open, Reserved, and Distracted.";
  };
  const addressNote = () => {
    // The limit, before anything is typed: own work carries one name.
    if (count === 0) {
      return chosen === undefined
        ? `One address for own work, or up to ${emailBatch} with a persona. Each person receives a unique private link.`
        : `Up to ${emailBatch}, one per line or comma-separated. Each person receives a unique private link.`;
    }
    if (count > emailBatch) {
      return `${count} addresses — send at most ${emailBatch} at once.`;
    }
    if (chosen === undefined && count > 1) {
      return `${count} addresses. Own-work invites carry one name — invite one address at a time, or select a persona.`;
    }
    return `${count} ${plural(count, "address", "addresses")}, each with a unique private link.`;
  };
  return (
    <>
      <FieldSet>
        <FieldLegend>{email ? "Who to invite" : "Who it’s for"}</FieldLegend>
        <FieldGroup>
          {email ? (
            <Field>
              <FieldLabel>Email addresses</FieldLabel>
              <Textarea
                name="emails"
                rows={3}
                required
                value={emails}
                onChange={(event) => {
                  setEmails(event.target.value);
                }}
              />
              <FieldDescription>
                <span {...stylex.props(styles.figure)}>{addressNote()}</span>
              </FieldDescription>
            </Field>
          ) : null}
          {email && chosen !== undefined ? null : (
            <Field>
              <FieldLabel>Participant name</FieldLabel>
              <Input name="name" required maxLength={80} />
              <FieldDescription>
                {chosen === undefined
                  ? "Stephen uses this to greet them, and staff use it to find the interview."
                  : "Only staff see this, to identify the interview."}
              </FieldDescription>
            </Field>
          )}
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>What they talk about</FieldLegend>
        <FieldGroup>
          <div {...stylex.props(styles.pair)}>
            <Field>
              <FieldLabel>Persona</FieldLabel>
              <Combobox
                name="persona"
                placeholder="Search personas"
                triggerLabel="Show the personas"
                items={[
                  { value: ownWork, label: ownWorkLabel },
                  ...setup.personas.map((option) => ({
                    value: option.id,
                    label: `${option.name} (revision ${option.version})`,
                  })),
                ]}
                value={persona}
                onValueChange={(next) => {
                  // Cleared, it falls back to the participant's own work.
                  setPersona(next ?? ownWork);
                }}
              />
            </Field>
            {chosen === undefined ? null : (
              <Field>
                <FieldLabel>Variant</FieldLabel>
                <Choice
                  label="Variant"
                  name="variant"
                  items={[
                    ...(email
                      ? [
                          {
                            value: spread,
                            label: "Spread evenly across all three",
                          },
                        ]
                      : []),
                    ...personaVariants.map((option) => ({
                      value: option,
                      label: variantWords[option].label,
                    })),
                  ]}
                  value={variant}
                  onValueChange={setVariant}
                />
              </Field>
            )}
          </div>
          {chosen === undefined ? (
            <FieldDescription>
              Without a persona, the participant talks about their own work.
            </FieldDescription>
          ) : (
            <FieldDescription>
              {`${[chosen.title, chosen.company, chosen.team].filter(Boolean).join(" · ")}${[chosen.title, chosen.company, chosen.team].some(Boolean) ? ". " : ""}The participant plays this role; Stephen sees only the profile, never the background or facts. `}
              {variantNote()}
            </FieldDescription>
          )}
          {chosen === undefined ? (
            <div {...stylex.props(styles.pair)}>
              <Field>
                <FieldLabel>Company</FieldLabel>
                <Input name="company" maxLength={80} />
              </Field>
              <Field>
                <FieldLabel>Team</FieldLabel>
                <Input name="team" maxLength={80} />
              </Field>
              <Field>
                <FieldLabel>Job title</FieldLabel>
                <Input name="title" maxLength={80} />
              </Field>
              <Field>
                <FieldLabel>Interview focus</FieldLabel>
                <Choice
                  label="Interview focus"
                  name="kind"
                  items={[
                    { value: "own", label: kindWords.own },
                    { value: "lead", label: kindWords.lead },
                  ]}
                  defaultValue="own"
                />
              </Field>
            </div>
          ) : null}
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>Interview</FieldLegend>
        <FieldGroup>
          <div {...stylex.props(styles.pair)}>
            <Field>
              <FieldLabel>Language</FieldLabel>
              <Choice
                label="Language"
                name="locale"
                items={interviewLocales.map((locale) => ({
                  value: locale,
                  label: languages[locale],
                }))}
                defaultValue="en"
              />
            </Field>
            <Field>
              <FieldLabel>Interviewer version</FieldLabel>
              <Combobox
                name="version"
                placeholder="Search versions"
                triggerLabel="Show the versions"
                items={setup.versions}
                defaultValue={setup.versions[0] ?? null}
              />
            </Field>
          </div>
          {email ? (
            <Field>
              <FieldLabel>Personal message (optional)</FieldLabel>
              <Textarea name="message" rows={3} maxLength={2000} />
              <FieldDescription>
                Appears as plain text above the invitation.
              </FieldDescription>
            </Field>
          ) : null}
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>Privacy</FieldLegend>
        <FieldGroup>
          <Field>
            <FieldLabel>Keep the interview for</FieldLabel>
            <NumberField
              min={1}
              max={labRetentionDays}
              required
              name="retentionDays"
              suffix="days"
              defaultValue={setup.retentionDays}
              onValueChange={onDays}
            />
            <FieldDescription>
              <span {...stylex.props(styles.figure)}>
                {kept === null
                  ? `Enter 1 to ${whole(labRetentionDays)} days (5 years), counted from today.`
                  : `Counted from today. If they haven’t agreed to take part by ${daysFrom(now, Math.min(labInviteDays, kept))}, the link stops working and the invitation is deleted then.`}
              </span>
            </FieldDescription>
          </Field>
          <Alert>
            <AlertTitle>Recording is required to take part</AlertTitle>
            <AlertDescription>
              Grasp staff can listen for research and quality review. Audio
              training for Stephen is optional and requires separate permission.
            </AlertDescription>
          </Alert>
        </FieldGroup>
      </FieldSet>
    </>
  );
};

const PersonalLink = ({ url, close }: { url: string; close: () => void }) => {
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setFailed(false);
    } catch {
      setFailed(true);
      throw new Error("Copy the link manually.");
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Personal link ready</DialogTitle>
        <DialogDescription>
          Copy this link now — it’s shown only once. Anyone with it can open
          this interview, so share it privately with this participant.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Input
          aria-label="Personal link"
          autoComplete="off"
          readOnly
          value={url}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
        {failed ? (
          <Alert variant="destructive">
            <AlertTitle>
              Copy failed — select the link above and copy it manually.
            </AlertTitle>
          </Alert>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          Done
        </Button>
        <Button
          aria-label="Copy link"
          onClick={copy}
          successText="Copied"
          errorText="Copy failed"
        >
          <Icon icon={CopyIcon} />
          Copy link
        </Button>
      </DialogFooter>
    </>
  );
};

const deliverySummary = (failed: number, refused?: string) => {
  if (failed > 0) {
    return `${failed} couldn’t be delivered. Open ${plural(failed, "that interview", "those interviews")} from the list to check the address and resend.`;
  }
  return refused === undefined
    ? "Each person received their own private link."
    : "The invitations that went through each received a private link.";
};

// What was sent, and why the rest of the batch wasn't: those that went
// out are interviews now, so the form is gone and can't send them twice.
const Delivered = ({
  sent,
  failed,
  refused,
  unsent,
  close,
}: {
  sent: number;
  failed: number;
  refused?: string;
  unsent?: string[];
  close: () => void;
}) => (
  <>
    <DialogHeader>
      <DialogTitle>
        {`${sent} ${plural(sent, "invitation", "invitations")} sent`}
      </DialogTitle>
      <DialogDescription>{deliverySummary(failed, refused)}</DialogDescription>
    </DialogHeader>
    {refused === undefined ? null : (
      <DialogBody>
        <Alert variant="destructive">
          <AlertTitle>{refused}</AlertTitle>
          <AlertDescription>
            {unsent && unsent.length > 0
              ? `Not sent: ${unsent.join(", ")}. Retry only these addresses.`
              : "The remaining addresses weren’t sent. Check the interview list before retrying so you don’t duplicate invites."}
          </AlertDescription>
        </Alert>
      </DialogBody>
    )}
    <DialogFooter>
      <Button onClick={close}>Done</Button>
    </DialogFooter>
  </>
);

type Outcome =
  | { type: "link"; url: string }
  | {
      type: "delivery";
      sent: number;
      failed: number;
      refused?: string;
      unsent?: string[];
    };

// Spread the addresses over the variants in turn, so each gets as many.
const assignments = (
  addresses: string[],
  variant: string
): [PersonaVariant | null, string[]][] => {
  if (variant !== spread) {
    const chosen = personaVariants.find((option) => option === variant);
    return [[chosen ?? null, addresses]];
  }
  return personaVariants
    .map((option, place): [PersonaVariant, string[]] => [
      option,
      addresses.filter((_, index) => index % personaVariants.length === place),
    ])
    .filter(([, group]) => group.length > 0);
};

const send = async (
  form: FormData,
  setup: InviteSetup,
  email: boolean
): Promise<Outcome | string> => {
  const persona = setup.personas.find(
    (option) => option.id === form.get("persona")
  );
  const variant = textOf(form.get("variant"));
  const single = personaVariants.find((option) => option === variant) ?? "open";
  const retention = `Enter a name, choose a version, and set retention between 1 and ${whole(labRetentionDays)} days.`;
  if (!email) {
    const invite = labInviteSchema.safeParse(inviteOf(form, persona, single));
    if (!invite.success) {
      return retention;
    }
    const result = await requestLab({ action: "create", invite: invite.data });
    if (result.type === "created") {
      return { type: "link", url: result.url };
    }
    return result.type === "error"
      ? result.message
      : "Couldn’t create the link. Try again.";
  }
  const addresses = addressesOf(textOf(form.get("emails")));
  if (addresses.length === 0 || addresses.length > emailBatch) {
    return `Enter 1 to ${emailBatch} email addresses.`;
  }
  if (persona === undefined && addresses.length > 1) {
    return "Own-work invitations carry one person’s name. Invite one address at a time, or select a persona.";
  }
  const message = textOf(form.get("message"));
  const batches: { invite: LabInvite; emails: string[] }[] = [];
  for (const [chosen, emails] of assignments(addresses, variant)) {
    const invite = labInviteSchema.safeParse(
      inviteOf(form, persona, chosen ?? "open")
    );
    if (!invite.success) {
      return retention;
    }
    batches.push({ invite: invite.data, emails });
  }
  const results = await Promise.all(
    batches.map(
      async (batch) => await requestLab({ action: "email", message, ...batch })
    )
  );
  const delivered = results.flatMap((result) =>
    result.type === "delivery" ? [result] : []
  );
  const sent = delivered.reduce((sum, result) => sum + result.sent, 0);
  const failed = delivered.reduce((sum, result) => sum + result.failed, 0);
  const refused = results.find((result) => result.type !== "delivery");
  if (refused === undefined) {
    return { type: "delivery", sent, failed };
  }
  const reason =
    refused.type === "error"
      ? refused.message
      : "Couldn’t send the invitations. Try again.";
  const unsent = batches.flatMap((batch, index) =>
    results[index]?.type === "delivery" ? [] : batch.emails
  );
  // Nothing went out: the form stays, to send again as it is.
  return delivered.length === 0
    ? reason
    : { type: "delivery", sent, failed, refused: reason, unsent };
};

/**
 * The form: its fields in the body, which scrolls, and under it what
 * sending means for the participant, then Cancel and the main action.
 * The retention lives here, so that line follows the days typed.
 */
const InviteForm = ({
  setup,
  email,
  busy,
  error,
  submit,
  cancel,
}: {
  setup: InviteSetup;
  email: boolean;
  busy: boolean;
  error: string | null;
  submit: (form: FormData) => void;
  cancel: () => void;
}) => {
  const [days, setDays] = useState<number | null>(setup.retentionDays);
  // oxlint-disable-next-line react/hook-use-state -- the moment the form opened, never set
  const [now] = useState(() => Date.now());
  const consequenceId = useId();
  const kept = keptOf(days);
  const submitLabel = email ? "Send invitations" : "Create link";
  const busyLabel = email ? "Sending…" : "Creating…";
  return (
    <form
      autoComplete="off"
      {...stylex.props(styles.dialogForm)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) {
          submit(new FormData(event.currentTarget));
        }
      }}
    >
      <DialogBody>
        <div {...stylex.props(styles.form)}>
          <InviteFields
            setup={setup}
            email={email}
            kept={kept}
            now={now}
            onDays={setDays}
          />
          {error === null ? null : (
            // Last in a body that may scroll: brought into view
            // each time it says something new.
            <div
              key={error}
              ref={(node) => {
                node?.scrollIntoView({ block: "nearest" });
              }}
            >
              <Alert variant="destructive">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Text
          id={consequenceId}
          size="sm"
          color="muted"
          style={styles.consequence}
        >
          {kept === null
            ? `Recording required. Enter 1 to ${whole(labRetentionDays)} days.`
            : `Recording required. Interview and audio deleted by ${daysFrom(now, kept)}.`}
        </Text>
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          onClick={cancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy} aria-describedby={consequenceId}>
          {busy ? busyLabel : submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
};

/**
 * A dialog that invites by personal link or, with `email`, by email. The
 * page opens it from its own header Button, so the header can fold that
 * Button into its More menu on a phone.
 */
export const Invite = ({
  setup,
  email,
  open,
  onOpenChange,
  refresh,
}: {
  setup: InviteSetup;
  email: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refresh: () => void;
}) => {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    if (busy) {
      return;
    }
    onOpenChange(next);
    setOutcome(null);
    setError(null);
  };
  const submit = async (form: FormData) => {
    setError(null);
    setBusy(true);
    const result = await send(form, setup, email);
    setBusy(false);
    if (typeof result === "string") {
      setError(result);
      return;
    }
    setOutcome(result);
  };
  const done = () => {
    change(false);
    refresh();
  };
  const title = email ? "Invite by email" : "Create personal link";
  return (
    <Dialog
      open={open}
      dismissible={!busy && outcome === null}
      onOpenChange={change}
    >
      <DialogContent showCloseButton={!busy && outcome === null}>
        {outcome?.type === "link" ? (
          <PersonalLink close={done} url={outcome.url} />
        ) : null}
        {outcome?.type === "delivery" ? (
          <Delivered
            close={done}
            sent={outcome.sent}
            failed={outcome.failed}
            refused={outcome.refused}
            unsent={outcome.unsent}
          />
        ) : null}
        {outcome === null ? (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {email
                  ? "Send each person a private voice interview link with Stephen."
                  : "Create a private voice interview link to share yourself. Only a name is required."}
              </DialogDescription>
            </DialogHeader>
            <InviteForm
              setup={setup}
              email={email}
              busy={busy}
              error={error}
              submit={(form) => {
                void submit(form);
              }}
              cancel={() => {
                change(false);
              }}
            />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
