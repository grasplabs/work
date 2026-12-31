import type { Mailbox } from "@grasp-os/shared/teammates";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { look } from "./look-styles.ts";

// Over the words of a reply that can be sent from here: which mailbox it
// goes out from, to choose where the person has more than one, and its
// subject to write in, and whom it goes to where its request didn't say.
// Lines as Home's envelope has them (home/mail/mail-envelope.tsx).

const lineHeight = {
  default: size.controlSm,
  [media.maxSmOrCoarse]: size.controlDefault,
};

const styles = stylex.create({
  lines: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space["3"],
    minWidth: 0,
    paddingBlock: space["1"],
    paddingInline: space["4"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  one: {
    display: "flex",
    alignItems: "center",
    minHeight: lineHeight,
    overflowWrap: "anywhere",
  },
  // Its words stand where the subject's do.
  from: { justifySelf: "start", marginInlineStart: `calc(-1 * ${space["2"]})` },
  subject: {
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    height: lineHeight,
    margin: 0,
    padding: 0,
    appearance: "none",
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
    caretColor: colors.pine,
    textOverflow: "ellipsis",
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
});

export const SendLines = ({
  to,
  onTo,
  subject,
  readOnly,
  onSubject,
  mailboxes,
  mailbox,
  reading,
  onMailbox,
}: {
  /** Whom it goes to, to write in; none where that is known. */
  to: string | undefined;
  onTo: (to: string) => void;
  subject: string;
  readOnly: boolean;
  onSubject: (subject: string) => void;
  mailboxes: readonly Mailbox[];
  /** The one it goes from; none where that one is gone. */
  mailbox: Mailbox | undefined;
  /** Which there are isn't known yet. */
  reading: boolean;
  onMailbox: (connectionId: string) => void;
}) => {
  const { t } = useLingui();
  const from = t({ message: "From", context: "an email's field" });
  const whom = t({ message: "To", context: "an email's field" });
  const about = t({ message: "Subject", context: "an email's field" });
  const chooses = !reading && (mailboxes.length > 1 || mailbox === undefined);
  return (
    <div {...stylex.props(styles.lines)}>
      <Text aria-hidden={chooses} as="span" color="muted" size="sm">
        {from}
      </Text>
      {chooses ? (
        <Select
          items={mailboxes.map((each) => ({
            value: each.connectionId,
            label: each.from,
          }))}
          onValueChange={(value: string | null) => {
            if (value !== null) {
              onMailbox(value);
            }
          }}
          readOnly={readOnly}
          value={mailbox?.connectionId ?? null}
        >
          <SelectTrigger
            aria-label={from}
            size="sm"
            style={styles.from}
            truncate
            variant="ghost"
          >
            <SelectValue placeholder={t`Choose a mailbox`} />
          </SelectTrigger>
          <SelectContent />
        </Select>
      ) : (
        <span {...stylex.props(look.small, styles.one)}>{mailbox?.from}</span>
      )}
      {to === undefined ? null : (
        <>
          <Text aria-hidden="true" as="span" color="muted" size="sm">
            {whom}
          </Text>
          <input
            aria-label={whom}
            autoComplete="off"
            maxLength={254}
            onChange={({ currentTarget }) => {
              onTo(currentTarget.value);
            }}
            readOnly={readOnly}
            type="email"
            value={to}
            {...stylex.props(styles.subject)}
          />
        </>
      )}
      <Text aria-hidden="true" as="span" color="muted" size="sm">
        {about}
      </Text>
      <input
        aria-label={about}
        autoComplete="off"
        maxLength={255}
        onChange={({ currentTarget }) => {
          onSubject(currentTarget.value);
        }}
        readOnly={readOnly}
        type="text"
        value={subject}
        {...stylex.props(styles.subject)}
      />
    </div>
  );
};
