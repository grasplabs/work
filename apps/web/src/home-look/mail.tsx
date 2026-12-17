import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { snoozeChoices } from "../home/snooze-choices.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { Compose, RewriteButton } from "./compose.tsx";
import type { LookItem, Mail } from "./fixtures.ts";
import { mailWords, replyOf, wholeText } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, prose, surface } from "./look-styles.ts";
import { useRewrite } from "./use-rewrite.ts";

// A mail on `/home-look` and the reply to it: white is what came in, the
// tinted block is what goes out, the actions stand under both. The same
// parts draw one mail in a tray of its own (MailCard) and each draft of a
// bundle (bundle.tsx).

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
  // The disclosure's words stand on the block's own line, its room taken
  // from the lines round it.
  disclosure: {
    [ghostVars.ink]: colors.mutedForeground,
    alignSelf: "flex-start",
    marginBlockStart: space["1"],
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
    marginInlineStart: `calc(-1 * ${space["3"]})`,
  },
  message: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    marginBlockStart: space["3"],
    paddingBlockStart: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  facts: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
  fact: {
    display: "grid",
    gridTemplateColumns: "2.75rem minmax(0, 1fr)",
  },
  factValue: { margin: 0, overflowWrap: "anywhere" },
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
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
  },
});

/** What turns as a part opens under it. */
export const Chevron = ({ turned }: { turned: boolean }) => (
  <span {...stylex.props(styles.chevron, turned && styles.turned)}>
    <Icon icon={ChevronDownIcon} />
  </span>
);

/** Who wrote and when, on one line; `children` stand under the name. */
export const SenderLine = ({
  mail,
  children,
}: {
  mail: Mail;
  children?: ReactNode;
}) => (
  <>
    <Avatar decorative name={mail.from} size="sm">
      <AvatarFallback />
    </Avatar>
    <span {...stylex.props(layout.grow)}>
      <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
        <span {...stylex.props(layout.strong)}>{mail.from}</span>
        {` · ${mail.company}`}
      </Text>
      {children}
    </span>
    <Text as="span" color="muted" size="xs">
      {mail.time}
    </Text>
  </>
);

/**
 * Why a mail is here, in one line, and the mail itself a press away, as it
 * came: from whom, to whom and when in small words, then its message in
 * the type of the reply under it.
 */
export const About = ({ mail }: { mail: Mail }) => {
  const [reading, setReading] = useState(false);
  return (
    <div {...stylex.props(layout.stack)}>
      <Text color="muted" size="sm">
        {mail.why}
      </Text>
      <span {...stylex.props(styles.disclosure)}>
        <Button
          aria-expanded={reading}
          onClick={() => {
            setReading(!reading);
          }}
          size="xs"
          variant="ghost"
        >
          Original email
          <Chevron turned={reading} />
        </Button>
      </span>
      <CollapsibleSection open={reading}>
        <div {...stylex.props(styles.message)}>
          <dl {...stylex.props(styles.facts)}>
            {[
              { name: "From", value: `${mail.from} <${mail.address}>` },
              { name: "To", value: mail.sentTo },
              { name: "Date", value: mail.date },
            ].map(({ name, value }) => (
              <div key={name} {...stylex.props(styles.fact)}>
                <dt>{name}</dt>
                <dd {...stylex.props(styles.factValue)}>{value}</dd>
              </div>
            ))}
          </dl>
          <p {...stylex.props(prose.text, styles.body)}>{mail.original}</p>
          <Text size="xs">
            <Link external href="https://mail.google.com/">
              Open in Gmail
            </Link>
          </Text>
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

/** Puts a mail off, marks it done or dismisses it: three quiet icons. */
const QuietActions = ({ onLeave }: { onLeave: (outcome: Outcome) => void }) => {
  const now = useMinute();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="Snooze" size="icon-sm" variant="ghost">
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {snoozeChoices(now).map(({ choice, until }) => (
            <DropdownMenuItem
              key={choice}
              onSelect={() => {
                onLeave({ kind: "snoozed", until });
              }}
            >
              {snoozeWords[choice]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        aria-label="Dismiss"
        onClick={() => {
          onLeave({ kind: "dismissed" });
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
      <Button
        aria-label="Mark done"
        onClick={() => {
          onLeave({ kind: "done" });
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={CheckIcon} />
      </Button>
    </>
  );
};

/**
 * The reply to a mail and what can be done with it. `inset` is for one
 * inside a white block, where the tinted one keeps the tray's room round it.
 */
export const Reply = ({
  look,
  mail,
  inset = false,
  onLeave,
}: {
  look: Look;
  mail: Mail;
  inset?: boolean;
  onLeave: (outcome: Outcome) => void;
}) => {
  const { blocked, key, text } = replyOf(look, mail);
  const rewriting = useRewrite(look, key, text);
  const send = () => {
    if (blocked === undefined) {
      onLeave({ kind: "sent" });
    }
  };
  return (
    <>
      <div {...stylex.props(layout.stack, inset && surface.inset)}>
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
        <RewriteButton rewriting={rewriting} />
        <div {...stylex.props(layout.end)}>
          <QuietActions onLeave={onLeave} />
        </div>
      </div>
    </>
  );
};

/** What became of a mail: a tick, a bell or a neutral mark. */
export const MailMark = ({ look, mail }: { look: Look; mail: Mail }) => {
  const kind = look.state.outcomes[mail.id]?.kind;
  if (kind === "snoozed" || kind === "dismissed") {
    return (
      <span {...stylex.props(styles.neutral)}>
        <Icon icon={kind === "snoozed" ? BellIcon : CircleMinusIcon} />
      </span>
    );
  }
  return <CompletionCheckmark />;
};

/** One line for what was settled: its mark, what became of it, what it was, and a way back or on. */
export const Receipt = ({
  mark,
  words,
  title,
  children,
}: {
  mark: ReactNode;
  words: string;
  title: string;
  children?: ReactNode;
}) => (
  <div {...stylex.props(styles.receipt, arrival.fade)}>
    {mark}
    <Text
      as="span"
      color="muted"
      size="sm"
      style={[layout.grow, layout.inline]}
      truncate
    >
      <span {...stylex.props(layout.strong)}>{words}</span>
      {` · ${title}`}
    </Text>
    {children}
  </div>
);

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
}) => (
  <article aria-label={mail.subject} {...stylex.props(surface.tray)}>
    {look.left(mail) ? (
      <div {...stylex.props(surface.block, surface.raised)}>
        <Receipt
          mark={<MailMark look={look} mail={mail} />}
          title={mail.subject}
          words={mailWords(look, mail)}
        >
          <Button
            onClick={() => {
              look.change({ do: "back", id: mail.id });
            }}
            size="sm"
            variant="ghost"
          >
            Undo
          </Button>
          <NextButton item={mail} look={look} onItem={onItem} />
        </Receipt>
      </div>
    ) : (
      <>
        <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
          <div {...stylex.props(layout.row)}>
            <SenderLine mail={mail} />
          </div>
          <div>
            <Heading level={2} size="xs">
              {mail.subject}
            </Heading>
            <About mail={mail} />
          </div>
        </div>
        <Reply
          look={look}
          mail={mail}
          onLeave={(outcome) => {
            look.change({ do: "leave", id: mail.id, outcome });
          }}
        />
      </>
    )}
  </article>
);
