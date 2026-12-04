import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Icon, MailIcon, PaperclipIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  changeOf,
  Draft,
  DraftAddPerson,
  draftEditable,
  DraftFileChip,
  DraftInput,
  draftKeys,
  DraftPersonChip,
  DraftText,
  fieldOf,
  withoutAt,
} from "./draft.tsx";
import type { DraftPerson, DraftStatus } from "./draft.tsx";
import { useDraftWordsAll } from "./words.ts";

// Ported from grasplabs/ui Draft (src/components/draft/email.tsx and
// reply.tsx); to move into Damsko. An email on the draft's frame: To as
// people's chips, the subject, a hairline, the message in place and a
// muted signature; Send at the foot's end. ReplyDraft is the same frame
// with the message it answers folded under it.

/** The email as drafted. */
export interface EmailDraftValue {
  to: readonly DraftPerson[];
  cc?: readonly DraftPerson[];
  bcc?: readonly DraftPerson[];
  subject: string;
  body: string;
  signature?: string;
  /** The files it carries, by name. */
  attachments?: readonly string[];
}

/** Every prop an email on the frame takes. */
export interface EmailDraftProps {
  status?: DraftStatus;
  doneAt?: string | undefined;
  onUndo?: (() => void) | undefined;
  onRestore?: (() => void) | undefined;
  draft: EmailDraftValue;
  onDraftChange?: ((draft: EmailDraftValue) => void) | undefined;
  readOnly?: boolean;
  /** Holds Send back until the host clears it, with the reason beside it ("Read the whole email first"). */
  mainHeld?: string | undefined;
  onSend: (draft: EmailDraftValue) => unknown;
  onDismiss?: (() => void) | undefined;
  /** Why the last send failed and what to do, shown while it is failed. */
  problem?: string | undefined;
  mark?: ReactNode;
  timeZone?: string | undefined;
  /** A row of a list: no edge or ground of its own. */
  flat?: boolean;
  /** In a card: as wide as the card, not the chat's draft width. */
  fill?: boolean;
  /** In a card whose footer carries its actions: no foot of its own until it is done. */
  footless?: boolean;
}

const styles = stylex.create({
  kind: { fontWeight: font.weightNormal },
  fields: {
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    // Each name level with its row's first line, however many lines the row wraps to.
    alignItems: "start",
    columnGap: space["3"],
    rowGap: space["2"],
    paddingBlockEnd: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  fieldsLocked: { alignItems: "baseline" },
  // A one-line field as tall as a row of chips, its words in the middle.
  line: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    minHeight: size.controlSm,
  },
  name: {
    display: "flex",
    alignItems: "center",
    minHeight: size.controlSm,
    color: colors.mutedForeground,
  },
  people: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    minHeight: size.controlSm,
  },
  more: { flexShrink: 0, marginInlineStart: "auto" },
  // To: the people and the field to add one wrap on their own; Cc / Bcc
  // stands at the row's end, on its first line.
  toRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    minWidth: 0,
  },
  toPeople: { flexGrow: 1 },
  files: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
  },
  signature: {
    margin: 0,
    color: colors.mutedForeground,
    whiteSpace: "pre-line",
  },
  // The original, quoted: muted words beside a hairline.
  quote: {
    margin: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    color: colors.mutedForeground,
    whiteSpace: "pre-line",
  },
});

/** A row of addressees: their chips, each removable while the draft can change. */
const People = ({
  people,
  change,
  adding,
  whole = false,
}: {
  people: readonly DraftPerson[];
  change: ((people: readonly DraftPerson[]) => void) | undefined;
  /** The field's name for adding someone; left out, none. */
  adding?: string;
  /** Locked: each chip whole, its address after the name. */
  whole?: boolean;
}) => {
  const keys = draftKeys(people);
  return (
    <>
      {people.map((person, index) => (
        <DraftPersonChip
          key={keys[index]}
          onRemove={
            change === undefined
              ? undefined
              : () => {
                  change(withoutAt(people, index));
                }
          }
          person={person}
          whole={whole}
        />
      ))}
      {change === undefined || adding === undefined ? null : (
        <DraftAddPerson
          label={adding}
          onAdd={(person) => {
            change([...people, person]);
          }}
          quiet={people.length > 0}
          onRemoveLast={
            people.length === 0
              ? undefined
              : () => {
                  change(people.slice(0, -1));
                }
          }
        />
      )}
    </>
  );
};

/** A Cc or Bcc row; locked, none while it has no one. */
const Copies = ({
  name,
  people,
  change,
  locked,
  adding,
}: {
  name: string;
  people: readonly DraftPerson[];
  change: ((people: readonly DraftPerson[]) => void) | undefined;
  locked: boolean;
  adding: string;
}) =>
  locked && people.length === 0 ? null : (
    <>
      <span {...stylex.props(styles.name)}>{name}</span>
      <div {...stylex.props(styles.people)}>
        <People
          adding={adding}
          change={change}
          people={people}
          whole={locked}
        />
      </div>
    </>
  );

/** The email's frame, shared by EmailDraft and ReplyDraft. */
const EmailFrame = ({
  draft,
  onDraftChange,
  readOnly,
  mainHeld,
  onSend,
  onDismiss,
  problem,
  mark,
  timeZone,
  status = "ready",
  doneAt,
  onUndo,
  onRestore,
  flat = false,
  fill,
  footless,
  kind,
  send,
  sent,
  after,
}: EmailDraftProps & {
  kind: string;
  send: string;
  sent: string;
  after?: ReactNode;
}) => {
  const words = useDraftWordsAll().email;
  const change = changeOf(readOnly, onDraftChange);
  const locked = change === undefined;
  const cc = draft.cc ?? [];
  const bcc = draft.bcc ?? [];
  const [asked, setAsked] = useState(false);
  const copies = asked || cc.length + bcc.length > 0;
  const field = fieldOf(draft, change, status);
  const { subject } = draft;
  const files = draft.attachments ?? [];
  const attach = field("attachments");
  const picker = useRef<HTMLInputElement>(null);
  // Attach: in the foot, or, footless in a card, at the body's end.
  const attachControl =
    attach === undefined ? undefined : (
      <>
        <Button
          aria-label={words.attach}
          onClick={() => {
            picker.current?.click();
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={PaperclipIcon} />
        </Button>
        <input
          hidden
          multiple
          onChange={(event) => {
            const chosen = [...(event.currentTarget.files ?? [])].map(
              ({ name }) => name
            );
            event.currentTarget.value = "";
            if (chosen.length > 0) {
              attach([...files, ...chosen]);
            }
          }}
          ref={picker}
          tabIndex={-1}
          type="file"
        />
      </>
    );
  const [inFoot, inBody] =
    footless === true ? [undefined, attachControl] : [attachControl, undefined];
  return (
    <Draft
      aria-label={`${kind}: ${subject}`}
      done={
        doneAt === undefined
          ? sent
          : `${sent} · ${words.time(doneAt, timeZone)}`
      }
      fill={fill}
      footless={footless}
      flat={flat}
      icon={MailIcon}
      main={{ label: send, onPress: () => onSend(draft) }}
      mainHeld={mainHeld}
      mark={mark}
      onDismiss={onDismiss}
      onRestore={onRestore}
      onUndo={onUndo}
      problem={problem}
      readOnly={locked}
      secondary={inFoot}
      tools={inBody}
      status={status}
      title={<span {...stylex.props(styles.kind)}>{kind}</span>}
    >
      <div {...stylex.props(styles.fields, locked && styles.fieldsLocked)}>
        <span {...stylex.props(styles.name)}>{words.to}</span>
        <div {...stylex.props(styles.toRow)}>
          <div {...stylex.props(styles.people, styles.toPeople)}>
            <People
              adding={words.addPerson}
              change={field("to")}
              people={draft.to}
              whole={locked}
            />
          </div>
          {copies || locked || !draftEditable(status) ? null : (
            <span {...stylex.props(styles.more)}>
              <Button
                onClick={() => {
                  setAsked(true);
                }}
                size="sm"
                variant="ghost"
              >
                {words.addCc}
              </Button>
            </span>
          )}
        </div>
        {copies ? (
          <>
            <Copies
              adding={words.addPerson}
              change={field("cc")}
              locked={locked || !draftEditable(status)}
              name={words.cc}
              people={cc}
            />
            <Copies
              adding={words.addPerson}
              change={field("bcc")}
              locked={locked || !draftEditable(status)}
              name={words.bcc}
              people={bcc}
            />
          </>
        ) : null}
        <span {...stylex.props(styles.name)}>{words.subject}</span>
        <div {...stylex.props(styles.line)}>
          <DraftInput
            label={words.subject}
            onValueChange={field("subject")}
            readOnly={locked}
            value={draft.subject}
          />
        </div>
      </div>
      <DraftText
        label={words.body}
        onValueChange={field("body")}
        placeholder={locked ? undefined : words.body}
        readOnly={locked}
        value={draft.body}
      />
      {files.length === 0 ? null : (
        <div data-slot="draft-files" {...stylex.props(styles.files)}>
          {files.map((name, index) => (
            <DraftFileChip
              // A file's place among the draft's: two may share a name.
              key={`${index}-${name}`}
              name={name}
              onRemove={
                attach === undefined
                  ? undefined
                  : () => {
                      attach(withoutAt(files, index));
                    }
              }
            />
          ))}
        </div>
      )}
      {draft.signature === undefined ? null : (
        <p data-slot="draft-signature" {...stylex.props(styles.signature)}>
          {draft.signature}
        </p>
      )}
      {after}
    </Draft>
  );
};

/** An email drafted, ready to change and send. */
export const EmailDraft = (props: EmailDraftProps) => {
  const words = useDraftWordsAll().email;
  return (
    <EmailFrame
      {...props}
      kind={words.kind}
      send={words.send}
      sent={words.sent}
    />
  );
};

/** The message a reply answers: who wrote it, when (ISO), and its words. */
export interface ReplyDraftOriginal {
  from: DraftPerson;
  at: string;
  text: string;
}

/** The reply as drafted, and the message it answers. */
export interface ReplyDraftValue extends EmailDraftValue {
  original: ReplyDraftOriginal;
}

/** Every prop a ReplyDraft takes. */
export interface ReplyDraftProps extends Omit<
  EmailDraftProps,
  "draft" | "onDraftChange" | "onSend"
> {
  draft: ReplyDraftValue;
  onDraftChange?: ((draft: ReplyDraftValue) => void) | undefined;
  onSend: (draft: ReplyDraftValue) => unknown;
}

/** A reply drafted in a thread, the message it answers folded under it. */
export const ReplyDraft = ({
  draft,
  onDraftChange,
  onSend,
  timeZone,
  ...rest
}: ReplyDraftProps) => {
  // The head says it is a reply: its main action is Send alone, which fits
  // the narrowest card beside Discard and Attach.
  const { reply: words, email } = useDraftWordsAll();
  const { original } = draft;
  return (
    <EmailFrame
      {...rest}
      after={
        <Collapsible>
          <CollapsibleTrigger>
            {words.wrote(original.from.name, original.at, timeZone)}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p data-slot="draft-original" {...stylex.props(styles.quote)}>
              {original.text}
            </p>
          </CollapsibleContent>
        </Collapsible>
      }
      draft={draft}
      kind={words.kind}
      onDraftChange={
        onDraftChange === undefined
          ? undefined
          : (next) => {
              onDraftChange({ ...next, original });
            }
      }
      onSend={() => onSend(draft)}
      send={email.send}
      sent={words.sent}
      timeZone={timeZone}
    />
  );
};
