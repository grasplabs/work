import { MessageCircleIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { changeOf, Draft, DraftText, fieldOf } from "./draft.tsx";
import type { DraftStatus } from "./draft.tsx";
import { useDraftWordsAll } from "./words.ts";

// Ported from grasplabs/ui Draft (src/components/draft/message.tsx); to
// move into Damsko. A message drafted for a channel or a person ("tell
// #finance the Kestrel terms changed"), on the draft's frame: where it
// goes as a chip with the service's mark, then the message in place, then
// Discard and Send message.

/** Where a message goes: a channel or a person, by the name the service shows, with its mark. */
export interface MessageDraftPlace {
  /** Its name as the service shows it ("#finance"). */
  name: string;
  /** The service's mark (a BrandIcon at xs with no tile), or the person's face. */
  mark?: ReactNode;
}

/** The message as drafted: where it goes and its words. */
export interface MessageDraftValue {
  to: MessageDraftPlace;
  text: string;
}

/** Every prop a MessageDraft takes. */
export interface MessageDraftProps {
  status?: DraftStatus;
  doneAt?: string | undefined;
  onUndo?: (() => void) | undefined;
  onRestore?: (() => void) | undefined;
  draft: MessageDraftValue;
  onDraftChange?: ((draft: MessageDraftValue) => void) | undefined;
  readOnly?: boolean;
  mainHeld?: string | undefined;
  onSend: (draft: MessageDraftValue) => unknown;
  onDismiss?: (() => void) | undefined;
  /** The service's mark in the head; left out, the message icon. */
  mark?: ReactNode;
  timeZone?: string | undefined;
  /** In a card: as wide as the card, not the chat's draft width. */
  fill?: boolean;
}

const styles = stylex.create({
  kind: { fontWeight: font.weightNormal },
  // Where it goes: a quiet name beside a chip, then a hairline before the words, as an email's head.
  to: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    minHeight: size.controlSm,
    paddingBlockEnd: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  name: { color: colors.mutedForeground },
  // The place: a pill with the service's mark and the name, as a person's chip.
  place: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    height: size.controlXs,
    boxSizing: "border-box",
    paddingInline: space["2"],
    borderRadius: radius.full,
    cornerShape: "round",
    backgroundColor: colors.muted,
    boxShadow: size.borderStrong,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.foreground,
  },
  placeMark: { display: "inline-flex", flexShrink: 0 },
  placeName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Locked: a long name wraps inside the chip, never cut.
  placeWhole: {
    alignItems: "flex-start",
    height: "auto",
    minHeight: size.controlXs,
    paddingBlock: `calc((${size.controlXs} - ${font.textXsLine}) / 2)`,
    borderRadius: `calc(${size.controlXs} / 2)`,
  },
  placeMarkWhole: { alignItems: "center", height: font.textXsLine },
  placeNameWhole: {
    overflow: "visible",
    textOverflow: "clip",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
  },
});

/** A message drafted for a channel or a person, ready to change and send. */
export const MessageDraft = ({
  draft,
  onDraftChange,
  readOnly,
  mainHeld,
  onSend,
  onDismiss,
  mark,
  timeZone,
  fill,
  status = "ready",
  doneAt,
  onUndo,
  onRestore,
}: MessageDraftProps) => {
  const words = useDraftWordsAll().message;
  const change = changeOf(readOnly, onDraftChange);
  const locked = change === undefined;
  const field = fieldOf(draft, change, status);
  const { to } = draft;
  return (
    <Draft
      aria-label={`${words.kind}: ${to.name}`}
      done={
        doneAt === undefined
          ? words.sent
          : `${words.sent} · ${words.time(doneAt, timeZone)}`
      }
      fill={fill}
      icon={MessageCircleIcon}
      main={{ label: words.send, onPress: () => onSend(draft) }}
      mainHeld={mainHeld}
      mark={mark}
      onDismiss={onDismiss}
      onRestore={onRestore}
      onUndo={onUndo}
      readOnly={locked}
      status={status}
      title={<span {...stylex.props(styles.kind)}>{words.kind}</span>}
    >
      <div {...stylex.props(styles.to)}>
        <span {...stylex.props(styles.name)}>{words.to}</span>
        <span
          data-slot="draft-place"
          {...stylex.props(styles.place, locked && styles.placeWhole)}
        >
          {to.mark === undefined ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.placeMark,
                locked && styles.placeMarkWhole
              )}
            >
              {to.mark}
            </span>
          )}
          <span
            {...stylex.props(styles.placeName, locked && styles.placeNameWhole)}
          >
            {to.name}
          </span>
        </span>
      </div>
      <DraftText
        label={words.text}
        onValueChange={field("text")}
        placeholder={locked ? undefined : words.text}
        readOnly={locked}
        value={draft.text}
      />
    </Draft>
  );
};
