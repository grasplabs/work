import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  BellIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleMinusIcon,
  EllipsisIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode, Ref } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { snoozeChoices } from "../home/snooze-choices.ts";
import { useMinute } from "../use-minute.ts";
import { useNarrow } from "../use-narrow.ts";
import { Why } from "../why-tooltip.tsx";
import { Compose } from "./compose.tsx";
import type { LookItem, Mail } from "./fixtures.ts";
import { mailWords, outcomeKind, replyOf, wholeText } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, prose, surface } from "./look-styles.ts";
import { useRewrite } from "./use-rewrite.ts";
import { useTakesFocus } from "./use-takes-focus.ts";

// A mail on `/home-look` and the reply to it, in one white block: who and
// what, a hairline, why it is here, then the tinted block that goes out and
// the actions under it. Everything read is in one size and one weight; only
// its ink says what comes first. The same parts draw one mail in a tray of
// its own (MailCard) and each draft of a bundle (bundle.tsx).

const styles = stylex.create({
  chevron: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.easeInOut,
  },
  turned: { transform: "rotate(180deg)" },
  who: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: "4rem",
    paddingBlock: space["3"],
  },
  first: { display: "flex", alignItems: "center", gap: space["3"] },
  /** A phone has room for the name alone. */
  company: { display: { default: "inline", [media.maxSm]: "none" } },
  // Set apart from who wrote by a hairline, and from the reply by the same
  // room as over it.
  about: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    paddingBlock: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  why: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
    minWidth: 0,
  },
  // Words that open what is under them: the sentence's own size and weight.
  original: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingUi,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  message: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["1"],
  },
  facts: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    columnGap: space["4"],
    minWidth: 0,
  },
  body: { color: colors.bodyForeground },
  angles: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  neutral: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  receipt: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: size.controlLg,
    paddingBlock: space["1"],
  },
  // As wide as the logo it takes the place of, so its words stay in line.
  mark: {
    display: "inline-flex",
    flexShrink: 0,
    justifyContent: "center",
    width: size.avatarSm,
  },
});

/** What turns as a part opens under it. */
export const Chevron = ({ turned }: { turned: boolean }) => (
  <span {...stylex.props(styles.chevron, turned && styles.turned)}>
    <Icon icon={ChevronDownIcon} />
  </span>
);

/**
 * Who wrote, what about and when, beside the logo of the app it came in:
 * two lines, the name in ink and the subject under it. Open, the company
 * stands beside the name.
 */
export const MailLines = ({
  mail,
  open,
  end,
}: {
  mail: Mail;
  open: boolean;
  /** What stands after the time, on the name's line. */
  end?: ReactNode;
}) => (
  <>
    <ProviderMark id="gmail" logo={null} name="Gmail" />
    <span {...stylex.props(layout.grow)}>
      <span {...stylex.props(styles.first)}>
        <Text
          as="span"
          color="muted"
          size="sm"
          style={[layout.grow, layout.inline]}
          truncate
        >
          <span {...stylex.props(layout.strong)}>{mail.from}</span>
          {open ? (
            <span
              {...stylex.props(styles.company)}
            >{` · ${mail.company}`}</span>
          ) : null}
        </Text>
        <Text as="span" color="muted" size="xs">
          {mail.time}
        </Text>
        {end}
      </span>
      <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
        {mail.subject}
      </Text>
    </span>
  </>
);

/** Why a mail is here, in one line, and the mail itself a press away: when it came and from which address, then its words. */
export const About = ({ mail }: { mail: Mail }) => {
  const [reading, setReading] = useState(false);
  return (
    <div {...stylex.props(styles.about, layout.edge)}>
      <div {...stylex.props(styles.why)}>
        <Text color="muted" size="sm">
          {mail.why}
        </Text>
        <button
          aria-expanded={reading}
          onClick={() => {
            setReading(!reading);
          }}
          type="button"
          {...stylex.props(styles.original, focusRing)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          Original email
          <Chevron turned={reading} />
        </button>
      </div>
      <CollapsibleSection open={reading}>
        <div {...stylex.props(styles.message)}>
          <div {...stylex.props(styles.facts)}>
            <Text as="span" color="muted" size="xs" wrap="anywhere">
              {`${mail.address} · ${mail.date}`}
            </Text>
            <Text as="span" color="muted" size="xs">
              <Link external href="https://mail.google.com/">
                Open in Gmail
              </Link>
            </Text>
          </div>
          <p {...stylex.props(prose.text, styles.body)}>{mail.original}</p>
        </div>
      </CollapsibleSection>
    </div>
  );
};

/** The answers to pick from, as pills, each with its own reply. */
const Angles = ({ look, mail }: { look: Look; mail: Mail }) => {
  const { choice, pick } = replyOf(look, mail);
  return (
    <fieldset aria-label="Your answer" {...stylex.props(styles.angles)}>
      {mail.angles.map(({ label }, index) => (
        <Toggle
          key={label}
          onPressedChange={() => {
            pick(index);
          }}
          pressed={index === choice}
          size="sm"
          variant="outline"
        >
          {label}
        </Toggle>
      ))}
    </fieldset>
  );
};

const snoozeWords = {
  inAnHour: "In an hour",
  laterToday: "This afternoon",
  tomorrowMorning: "Tomorrow morning",
  nextWeek: "Next week",
};

/** When a mail that is put off comes back, as a menu's items. */
const SnoozeItems = ({ onLeave }: { onLeave: (outcome: Outcome) => void }) =>
  snoozeChoices(useMinute()).map(({ choice, until }) => (
    <DropdownMenuItem
      key={choice}
      onSelect={() => {
        onLeave({ kind: "snoozed", until });
      }}
    >
      {snoozeWords[choice]}
    </DropdownMenuItem>
  ));

/** The ways to settle a mail with no reply: what each is called, and what it says about the mail. */
const settling = [
  {
    kind: "dismissed",
    label: "Dismiss",
    hint: "Dismiss: it needs nothing from you",
    icon: XIcon,
  },
  {
    kind: "done",
    label: "Mark done",
    hint: "Mark done: you took care of it",
    icon: CheckIcon,
  },
] as const;

/** Puts a mail off, dismisses it or marks it done: three quiet icons, or on a phone one menu. */
const QuietActions = ({ onLeave }: { onLeave: (outcome: Outcome) => void }) => {
  const narrow = useNarrow();
  if (narrow) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="More actions" size="icon-sm" variant="ghost">
            <Icon icon={EllipsisIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Snooze</DropdownMenuLabel>
            <SnoozeItems onLeave={onLeave} />
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {settling.map(({ kind, label, icon }) => (
            <DropdownMenuItem
              icon={icon}
              key={kind}
              onSelect={() => {
                onLeave({ kind });
              }}
            >
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label="Snooze"
            size="icon-sm"
            tooltip="Snooze: back here later"
            variant="ghost"
          >
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <SnoozeItems onLeave={onLeave} />
        </DropdownMenuContent>
      </DropdownMenu>
      {settling.map(({ kind, label, hint, icon }) => (
        <Button
          aria-label={label}
          key={kind}
          onClick={() => {
            onLeave({ kind });
          }}
          size="icon-sm"
          tooltip={hint}
          variant="ghost"
        >
          <Icon icon={icon} />
        </Button>
      ))}
    </>
  );
};

/** The reply to a mail, with all that changes it, and under it what can be done with the mail. */
export const Reply = ({
  look,
  mail,
  onLeave,
}: {
  look: Look;
  mail: Mail;
  onLeave: (outcome: Outcome) => void;
}) => {
  const { blocked, key, ready, text } = replyOf(look, mail);
  const rewriting = useRewrite(look, key, ready);
  const send = () => {
    if (blocked === undefined) {
      onLeave({ kind: "sent" });
    }
  };
  return (
    <>
      <div {...stylex.props(layout.stack, surface.inset)}>
        <Compose
          id={mail.id}
          label="Your reply"
          look={look}
          onSend={send}
          ready={mail.envelope}
          rewriting={rewriting}
          wordsKey={key}
        >
          <Angles look={look} mail={mail} />
        </Compose>
      </div>
      <div {...stylex.props(layout.foot)}>
        {/* Sends the reply; while it can't go out, it waits and says why. */}
        <Why why={blocked}>
          <Button
            disabled={blocked !== undefined}
            focusableWhenDisabled
            onClick={send}
            size="sm"
          >
            Send
          </Button>
        </Why>
        <CopyButton value={wholeText(look, mail.id, mail.envelope, text)} />
        <div {...stylex.props(layout.end)}>
          <QuietActions onLeave={onLeave} />
        </div>
      </div>
    </>
  );
};

/** What became of one mail, or of several as one: a tick, a bell or a neutral mark. */
export const OutcomeMark = ({
  look,
  mails,
}: {
  look: Look;
  mails: readonly Mail[];
}) => {
  const kind = outcomeKind(look, mails);
  return kind === "done" ? (
    <CompletionCheckmark />
  ) : (
    <span {...stylex.props(styles.neutral)}>
      <Icon icon={kind === "snoozed" ? BellIcon : CircleMinusIcon} />
    </span>
  );
};

/** One line for what was settled: its mark, what became of it, what it was, and a way back or on. */
export const Receipt = ({
  mark,
  words,
  title,
  heading,
  children,
}: {
  mark: ReactNode;
  words: string;
  title: string;
  /** Given, the line is the card's own heading, to land focus on. */
  heading?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) => {
  const line = (
    <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
      <span {...stylex.props(layout.strong)}>{words}</span>
      {` · ${title}`}
    </Text>
  );
  return (
    <div {...stylex.props(styles.receipt, layout.edge, arrival.fade)}>
      <span {...stylex.props(styles.mark)}>{mark}</span>
      {heading === undefined ? (
        <span {...stylex.props(layout.grow)}>{line}</span>
      ) : (
        <Heading
          level={2}
          ref={heading}
          size="2xs"
          style={layout.grow}
          tabIndex={-1}
        >
          {line}
        </Heading>
      )}
      {children}
    </div>
  );
};

/** On to the next item that waits. */
export const NextButton = ({
  look,
  item,
  onItem,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
}) => {
  const next = look.after(item);
  return next === undefined ? null : (
    <Button
      onClick={() => {
        onItem(next.id);
      }}
      size="sm"
      variant="outline"
    >
      Next
    </Button>
  );
};

/** One mail in a tray of its own. */
export const MailCard = ({
  look,
  mail,
  onItem,
}: {
  look: Look;
  mail: Mail;
  onItem: (id: string) => void;
}) => {
  // What was pressed goes as the card turns into its receipt and back:
  // focus goes to the card's own words then.
  const [turned, setTurned] = useState<object>();
  const words = useTakesFocus<HTMLHeadingElement>(turned);
  const left = look.left(mail);
  return (
    <article aria-label={mail.subject} {...stylex.props(surface.tray)}>
      <div {...stylex.props(surface.block, surface.raised)}>
        {left ? (
          <Receipt
            heading={words}
            mark={<OutcomeMark look={look} mails={[mail]} />}
            title={mail.subject}
            words={mailWords(look, mail)}
          >
            <Button
              onClick={() => {
                look.change({ do: "back", id: mail.id });
                setTurned({});
              }}
              size="sm"
              variant="ghost"
            >
              Undo
            </Button>
            <NextButton item={mail} look={look} onItem={onItem} />
          </Receipt>
        ) : (
          <>
            <Heading level={2} ref={words} size="2xs" tabIndex={-1}>
              <span {...stylex.props(styles.who, layout.edge)}>
                <MailLines mail={mail} open />
              </span>
            </Heading>
            <About mail={mail} />
            <Reply
              look={look}
              mail={mail}
              onLeave={(outcome) => {
                look.change({ do: "leave", id: mail.id, outcome });
                setTurned({});
              }}
            />
          </>
        )}
      </div>
    </article>
  );
};
