/**
 * Inviting participants: a personal link staff copy and share themselves,
 * or email invitations the service sends, up to 20 at once. Either can
 * require a persona revision and its variant, which the service pins when
 * it creates the invite; left open, each participant chooses their own
 * role or a persona. Staff never choose the language: each participant
 * chooses it privately once they open their link.
 */
import {
  labCommandSchema,
  labInviteDays,
  labRetentionDays,
  personaVariants,
  staffInviteSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  LabCommand,
  LabResult,
  PersonaVariant,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import type { AlertVariant } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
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
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { CopyIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { formatDate, formatList, plural, whole } from "../admin/words.ts";
import { Choice } from "./choice.tsx";
import { sendLab } from "./manage.ts";
import { textOf, variantWords } from "./words.ts";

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
  // Where the scrolling fields end and the actions begin: a field cut off
  // at the body's foot reads as scrolled, not as part of the footer.
  // Its room taken back from the body's foot, which runs under the next
  // part, so nothing scrolled shows below the line.
  divide: { flexShrink: 0, marginBlockStart: space["2"] },
  outcomes: { display: "grid", gap: space["3"] },
  // The addresses of one outcome, one a line: an address too long for
  // the alert breaks anywhere rather than pushing it wider.
  addresses: {
    display: "grid",
    marginBlockStart: space["2"],
    marginBlockEnd: 0,
    paddingInlineStart: 0,
    listStyleType: "none",
    overflowWrap: "anywhere",
  },
});

/** Most invitations one email command sends. */
export const emailBatch = 20;
const spread = "spread";
/** The persona choice that leaves the role to the participant. */
const theirChoice = "none";

export interface InviteSetup {
  /** Interviewer versions the service has configured. */
  versions: string[];
  /** Current revisions of personas that aren't archived. */
  personas: PersonaVersion[];
  retentionDays: number;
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

// The invite the form describes: a personal link's name for staff, the
// version, the retention, and the persona revision when one is required.
// Nothing of the participant's own: they choose it once they open it.
const inviteOf = (
  form: FormData,
  persona: PersonaVersion | undefined,
  variant: PersonaVariant,
  named: boolean
): Record<string, unknown> => ({
  ...(named ? { name: form.get("name") } : {}),
  version: form.get("version"),
  retentionDays: Number(form.get("retentionDays")),
  ...(persona === undefined
    ? {}
    : { persona: { id: persona.id, version: persona.version, variant } }),
});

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

/**
 * Under the persona: what the participant does with it, or chooses. With
 * no persona to offer, they can only describe their own work.
 */
const roleNote = (
  personas: readonly PersonaVersion[],
  chosen: PersonaVersion | undefined,
  variantCue: string
) => {
  if (personas.length === 0) {
    return "Once they’ve chosen their language, the participant describes their own work. To give them a role to play, add a persona first.";
  }
  if (chosen === undefined) {
    return "Once they’ve chosen their language, the participant describes their own work, picks a persona, or gets one at random.";
  }
  const profile = [chosen.title, chosen.company, chosen.team]
    .filter(Boolean)
    .join(" · ");
  return `${profile === "" ? "" : `${profile}. `}The participant plays this role in the language they choose; Stephen sees only the profile, never the background or facts. ${variantCue}`;
};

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
  const [persona, setPersona] = useState(theirChoice);
  const [variant, setVariant] = useState(email ? spread : "open");
  const [emails, setEmails] = useState("");
  const chosen = setup.personas.find((option) => option.id === persona);
  const count = addressesOf(emails).length;
  const variantCue = () => {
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
    if (count === 0) {
      return `Up to ${emailBatch}, one per line or comma-separated. Each person receives a unique private link.`;
    }
    if (count > emailBatch) {
      return `${count} addresses — send at most ${emailBatch} at once.`;
    }
    return `${count} ${plural(count, "address", "addresses")}, each with a unique private link.`;
  };
  return (
    <>
      <FieldSet>
        <FieldLegend>{email ? "Who to invite" : "Link"}</FieldLegend>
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
          ) : (
            <Field>
              <FieldLabel>Link name</FieldLabel>
              <Input name="name" required maxLength={80} />
              <FieldDescription>
                Only staff see this, to find the interview. Stephen and the
                participant never do.
              </FieldDescription>
            </Field>
          )}
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>Role</FieldLegend>
        <FieldGroup>
          {setup.personas.length === 0 ? null : (
            <div {...stylex.props(styles.pair)}>
              <Field>
                <FieldLabel>Persona</FieldLabel>
                <Combobox
                  name="persona"
                  placeholder="Search personas"
                  triggerLabel="Show the personas"
                  items={[
                    { value: theirChoice, label: "Participant chooses" },
                    ...setup.personas.map((option) => ({
                      value: option.id,
                      label: `${option.name} (revision ${option.version})`,
                    })),
                  ]}
                  value={persona}
                  onValueChange={(next) => {
                    // Cleared, the role is the participant's to choose.
                    setPersona(next ?? theirChoice);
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
          )}
          <FieldDescription>
            {roleNote(setup.personas, chosen, variantCue())}
          </FieldDescription>
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>Interview</FieldLegend>
        <FieldGroup>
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
          {email ? (
            <Field>
              <FieldLabel>Personal message (optional)</FieldLabel>
              <Textarea name="message" rows={3} maxLength={2000} />
              <FieldDescription>
                Appears as plain text above the invitation, which is in English.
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
          {/* That recording is required, the line over the actions says. */}
          <Alert>
            <AlertTitle>Who hears the recording</AlertTitle>
            <AlertDescription>
              Grasp staff review the recording. To join, participants must agree
              that Grasp may use the audio to train and improve Stephen. They
              can stop future training through their private link.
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

/** Addresses a batch's refusal left uninvited, and the service's reason. */
interface Refusal {
  reason: string;
  addresses: string[];
}

/** Each address of an email batch, by what became of it. */
interface Delivery {
  type: "delivery";
  /** Accepted by the mail service: on its way, not known to have arrived. */
  sent: string[];
  /** Interviews created whose email didn't go out: each a row to resend from. */
  failed: string[];
  /** Emailed in the last 15 minutes: no interview. */
  cooldown: string[];
  /** Over the daily email limit staff share, until midnight UTC: no interview. */
  limited: string[];
  /** Refused with the rest of their batch: no interview. */
  refused: Refusal[];
  /** The interview exists, but the mail service did not confirm acceptance. */
  unconfirmed: string[];
  /** Their batch's answer was lost: they may have been invited, or not. */
  missingReply: string[];
}

/** A personal link whose answer was lost: it may exist, its address unknown. */
interface LinkUnconfirmed {
  type: "link unconfirmed";
  /** The link's name, as staff typed it, to look for in the list. */
  name: string;
}

type Outcome = { type: "link"; url: string } | LinkUnconfirmed | Delivery;

const deliveryTitle = ({
  sent,
  failed,
  cooldown,
  limited,
  refused,
  unconfirmed,
  missingReply,
}: Delivery) => {
  const total =
    sent.length +
    failed.length +
    cooldown.length +
    limited.length +
    unconfirmed.length +
    missingReply.length +
    refused.reduce((sum, { addresses }) => sum + addresses.length, 0);
  if (sent.length === 0) {
    return missingReply.length + unconfirmed.length > 0
      ? "Invitations not confirmed"
      : "No invitations sent";
  }
  return sent.length === total
    ? `${sent.length} ${plural(sent.length, "invitation", "invitations")} sent`
    : `${sent.length} of ${total} invitations sent`;
};

/** One outcome of a batch: how many, what it means, and every address. */
const Addresses = ({
  variant,
  title,
  note,
  addresses,
  action,
}: {
  variant: AlertVariant;
  title: string;
  note?: string;
  addresses: readonly string[];
  action?: ReactNode;
}) => (
  <Alert variant={variant}>
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription>
      {note}
      <ul {...stylex.props(styles.addresses)}>
        {addresses.map((address) => (
          <li key={address}>{address}</li>
        ))}
      </ul>
    </AlertDescription>
    {action === undefined ? null : <AlertAction>{action}</AlertAction>}
  </Alert>
);

/**
 * A personal link whose answer was lost. Nothing is created again by
 * itself: staff look for it in the list, read again, first.
 */
const LinkLost = ({ name, close }: { name: string; close: () => void }) => (
  <>
    <DialogHeader>
      <DialogTitle>Link not confirmed</DialogTitle>
      <DialogDescription>
        The connection dropped before Research answered, so the link may have
        been created. Check the list before you create another.
      </DialogDescription>
    </DialogHeader>
    <DialogBody>
      <Alert variant="warning">
        <AlertTitle>{`Look for “${name}” at the top of the list`}</AlertTitle>
        <AlertDescription>
          If it’s there, its link can’t be shown again: open it, revoke the
          link, and create a new one. If it isn’t, create the link again.
        </AlertDescription>
      </Alert>
    </DialogBody>
    <DialogFooter>
      <Button onClick={close}>Check the list</Button>
    </DialogFooter>
  </>
);

const copyAddresses = (addresses: readonly string[]) => (
  <CopyButton variant="outline" size="xs" value={addresses.join("\n")}>
    Copy addresses
  </CopyButton>
);

/**
 * What became of each address. Those that went out are interviews now, so
 * the form is gone and can't send them twice, and nothing is sent again by
 * itself: a failed email is resent from its interview, an address left
 * uninvited is copied, to invite again later, and one whose answer was lost
 * is looked for in the list, read again, before anyone invites it again.
 */
const Delivered = ({
  outcome,
  close,
  showFailed,
  showUnconfirmed,
}: {
  outcome: Delivery;
  close: () => void;
  showFailed?: () => void;
  showUnconfirmed?: () => void;
}) => {
  const {
    sent,
    failed,
    cooldown,
    limited,
    refused,
    unconfirmed,
    missingReply,
  } = outcome;
  const mixed =
    failed.length > 0 ||
    cooldown.length > 0 ||
    limited.length > 0 ||
    refused.length > 0 ||
    unconfirmed.length > 0 ||
    missingReply.length > 0;
  const description = () => {
    if (sent.length > 0) {
      return "Sent means accepted for delivery, not yet received. If someone can’t find theirs, ask them to check spam.";
    }
    return missingReply.length + unconfirmed.length > 0
      ? "No invitation was confirmed. Each address below says what to do next."
      : "No email went out. Each address below says why.";
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{deliveryTitle(outcome)}</DialogTitle>
        <DialogDescription>{description()}</DialogDescription>
      </DialogHeader>
      {mixed ? (
        <DialogBody>
          <div {...stylex.props(styles.outcomes)}>
            {failed.length > 0 ? (
              <Addresses
                variant="destructive"
                title={`${failed.length} ${plural(failed.length, "email", "emails")} failed`}
                note={`${plural(failed.length, "Its interview was", "Their interviews were")} created, but the email didn’t go out. Check the address, then resend from the interview.`}
                addresses={failed}
                action={
                  showFailed === undefined ? undefined : (
                    <Button size="xs" variant="outline" onClick={showFailed}>
                      Show in list
                    </Button>
                  )
                }
              />
            ) : null}
            {unconfirmed.length > 0 ? (
              <Addresses
                variant="warning"
                title={`${unconfirmed.length} ${plural(unconfirmed.length, "email", "emails")} unconfirmed`}
                note="The interview links are ready, but the mail service didn’t confirm sending. Check with each recipient before resending. A resend replaces the previous link."
                addresses={unconfirmed}
                action={
                  showUnconfirmed === undefined ? undefined : (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={showUnconfirmed}
                    >
                      Review unconfirmed emails
                    </Button>
                  )
                }
              />
            ) : null}
            {missingReply.length > 0 ? (
              <Addresses
                variant="warning"
                title={`${missingReply.length} ${plural(missingReply.length, "address", "addresses")} without a reply`}
                note={
                  missingReply.length === 1
                    ? "We lost the connection. This address may have been invited. Check the list before inviting it again."
                    : "We lost the connection. These addresses may have been invited. Check the list before inviting them again."
                }
                addresses={missingReply}
              />
            ) : null}
            {refused.map(({ reason, addresses }) => (
              <Addresses
                key={reason}
                variant="destructive"
                title={`${addresses.length} not invited`}
                note={`${reason} No interview was created.`}
                addresses={addresses}
                action={copyAddresses(addresses)}
              />
            ))}
            {cooldown.length > 0 ? (
              <Addresses
                variant="warning"
                title={`${cooldown.length} skipped, emailed recently`}
                note={`${plural(cooldown.length, "This address was", "These addresses were")} emailed in the last 15 minutes. No interview was created. Wait 15 minutes after the last email before inviting again.`}
                addresses={cooldown}
                action={copyAddresses(cooldown)}
              />
            ) : null}
            {limited.length > 0 ? (
              <Addresses
                variant="warning"
                title={`${limited.length} skipped, daily limit reached`}
                note="No interview was created. The shared daily email limit resets at midnight UTC."
                addresses={limited}
                action={copyAddresses(limited)}
              />
            ) : null}
            {sent.length > 0 ? (
              <Addresses
                variant="success"
                title={`${sent.length} sent`}
                addresses={sent}
              />
            ) : null}
          </div>
        </DialogBody>
      ) : null}
      <DialogFooter>
        {/* Either way back to the list, refresh the list before considering another send. */}
        <Button onClick={close}>
          {missingReply.length + unconfirmed.length > 0
            ? "Check the list"
            : "Done"}
        </Button>
      </DialogFooter>
    </>
  );
};

// Spread the addresses over the variants in turn, so each gets as many.
const assignments = (
  addresses: string[],
  variant: string
): [PersonaVariant, string[]][] => {
  if (variant !== spread) {
    const chosen = personaVariants.find((option) => option === variant);
    return [[chosen ?? "open", addresses]];
  }
  return personaVariants
    .map((option, place): [PersonaVariant, string[]] => [
      option,
      addresses.filter((_, index) => index % personaVariants.length === place),
    ])
    .filter(([, group]) => group.length > 0);
};

type EmailCommand = Extract<LabCommand, { action: "email" }>;
type Fate = "sent" | "failed" | "unconfirmed" | "cooldown" | "limited";

/** What became of one address of a batch the service answered. */
const fateOf = (
  result: Extract<LabResult, { type: "delivery" }>,
  address: string
): Fate => {
  const key = address.toLowerCase();
  const holds = (list: readonly string[]) =>
    list.some((each) => each.toLowerCase() === key);
  if (holds(result.unconfirmedAddresses)) {
    return "unconfirmed";
  }
  if (holds(result.failedAddresses)) {
    return "failed";
  }
  if (holds(result.cooldown)) {
    return "cooldown";
  }
  return holds(result.limited) ? "limited" : "sent";
};

const refusalOf = (result: Exclude<LabResult, { type: "delivery" }>) =>
  result.type === "error"
    ? result.message
    : "Couldn’t send the invitations. Try again.";

/**
 * What became of each batch's addresses, or, when every batch was
 * refused and nothing went out, the refusal, so the form stays.
 */
const deliveryOf = (
  answered: { emails: string[]; result: LabResult }[]
): Delivery | string => {
  // Refused by Research or by Access: nothing of the batch went out. A
  // batch whose answer was lost is no refusal: it may have gone out.
  const refusals = answered.flatMap(({ emails, result }) =>
    result.type === "delivery" || result.type === "unconfirmed"
      ? []
      : [{ reason: refusalOf(result), addresses: emails }]
  );
  // Every batch refused, nothing went out: the form stays, to send again as it is.
  const [first] = refusals;
  if (first !== undefined && refusals.length === answered.length) {
    return first.reason;
  }
  const fates = answered.flatMap(({ emails, result }) =>
    result.type === "delivery"
      ? emails.map((address) => ({ address, fate: fateOf(result, address) }))
      : []
  );
  const withFate = (wanted: Fate) =>
    fates.flatMap(({ address, fate }) => (fate === wanted ? [address] : []));
  return {
    type: "delivery",
    sent: withFate("sent"),
    failed: withFate("failed"),
    unconfirmed: withFate("unconfirmed"),
    cooldown: withFate("cooldown"),
    limited: withFate("limited"),
    missingReply: answered.flatMap(({ emails, result }) =>
      result.type === "unconfirmed" ? emails : []
    ),
    refused: [...Map.groupBy(refusals, ({ reason }) => reason)].map(
      ([reason, group]) => ({
        reason,
        addresses: group.flatMap(({ addresses: each }) => each),
      })
    ),
  };
};

const send = async (
  form: FormData,
  setup: InviteSetup,
  email: boolean
): Promise<Outcome | string> => {
  const persona = setup.personas.find(
    (option) => option.id === form.get("persona")
  );
  // Without a persona there is no variant: one batch, whatever was chosen.
  const variant =
    persona === undefined ? "open" : textOf(form.get("variant")) || "open";
  const settings = `Choose a version and set retention between 1 and ${whole(labRetentionDays)} days.`;
  if (!email) {
    const invite = staffInviteSchema.safeParse(
      inviteOf(
        form,
        persona,
        personaVariants.find((option) => option === variant) ?? "open",
        true
      )
    );
    if (!invite.success) {
      return `Enter a link name. ${settings}`;
    }
    const result = await sendLab({ action: "create", invite: invite.data });
    if (result.type === "created") {
      return { type: "link", url: result.url };
    }
    if (result.type === "unconfirmed") {
      return { type: "link unconfirmed", name: invite.data.name ?? "" };
    }
    return result.type === "error"
      ? result.message
      : "Couldn’t create the link. Try again.";
  }
  const addresses = addressesOf(textOf(form.get("emails")));
  if (addresses.length === 0 || addresses.length > emailBatch) {
    return `Enter 1 to ${emailBatch} email addresses.`;
  }
  const message = textOf(form.get("message"));
  const batches: EmailCommand[] = [];
  const invalid: string[] = [];
  for (const [chosen, emails] of assignments(addresses, variant)) {
    const invite = staffInviteSchema.safeParse(
      inviteOf(form, persona, chosen, false)
    );
    if (!invite.success) {
      return settings;
    }
    // Checked as the service checks it, so a mistyped address is named
    // before any of the batch goes out.
    const command = labCommandSchema.safeParse({
      action: "email",
      invite: invite.data,
      emails,
      message,
    });
    if (command.success && command.data.action === "email") {
      batches.push(command.data);
    } else {
      const wrong = new Set(
        command.error?.issues.flatMap(({ path: [field, place] }) =>
          field === "emails" && typeof place === "number" ? [place] : []
        )
      );
      if (wrong.size === 0) {
        return "Shorten the personal message to 2,000 characters.";
      }
      invalid.push(...emails.filter((_, place) => wrong.has(place)));
    }
  }
  if (invalid.length > 0) {
    return `Check ${plural(invalid.length, "this address", "these addresses")}: ${formatList(invalid)}. Nothing was sent.`;
  }
  const answered = await Promise.all(
    batches.map(async (command) => ({
      emails: command.emails,
      result: await sendLab(command),
    }))
  );
  return deliveryOf(answered);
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
      <Separator decorative style={styles.divide} />
      <DialogFooter>
        <Text
          id={consequenceId}
          size="sm"
          color="muted"
          style={styles.consequence}
        >
          {kept === null
            ? `Recording and training permission required. Enter 1 to ${whole(labRetentionDays)} days.`
            : `Recording and training permission required. Interview and audio deleted by ${daysFrom(now, kept)}.`}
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
  showFailed,
  showUnconfirmed,
}: {
  setup: InviteSetup;
  email: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refresh: () => void;
  /** Closes on the list's interviews whose email failed, read again. */
  showFailed?: () => void;
  showUnconfirmed?: () => void;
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
  const review = (show: (() => void) | undefined) =>
    show === undefined
      ? undefined
      : () => {
          change(false);
          show();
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
        {outcome?.type === "link unconfirmed" ? (
          <LinkLost close={done} name={outcome.name} />
        ) : null}
        {outcome?.type === "delivery" ? (
          <Delivered
            close={done}
            outcome={outcome}
            showFailed={review(showFailed)}
            showUnconfirmed={review(showUnconfirmed)}
          />
        ) : null}
        {outcome === null ? (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {email
                  ? "Send each person a private voice interview link with Stephen. The email is in English; each person chooses the interview’s language once they open it."
                  : "Create a private voice interview link to share yourself. The participant chooses the interview’s language once they open it."}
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
