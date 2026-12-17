import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Kbd } from "@grasp-os/ui/components/kbd";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { Why } from "../why-tooltip.tsx";
import { EnvelopeSentence } from "./envelope.tsx";
import { items } from "./fixtures.ts";
import type { Action, LookItem, Mail, Teammate } from "./fixtures.ts";
import { approveBlock, replyOf, standOf } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import {
  ApproveAll,
  ChangeBody,
  Draft,
  Incoming,
  LeftMark,
  QuietActions,
  SeatPrompt,
  SendButton,
  Settled,
  TeammateOrb,
  VerdictMark,
  verdictWords,
} from "./parts.tsx";

// Direction 3, the executive desk: the list and the item are one window
// with a line between them. Rows are one line each; on the pane stand two
// cards, what came in and what goes out. The envelope is one sentence until
// it is pressed (EnvelopeSentence), a teammate's work is a checklist, and
// dealing with an item opens the next. J and K move through the list, E
// marks a mail done, ⌘ or Ctrl and Enter sends the reply.

/** The rail stands beside the item once both have room, else over it. */
const beside = "@container (width >= 52rem)";

const styles = stylex.create({
  desk: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(22rem, 27rem) minmax(0, 1fr)",
    },
    minWidth: 0,
    minHeight: { default: null, [beside]: "31rem" },
    backgroundColor: colors.card,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    overflow: "clip",
  },
  rail: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    padding: space["2"],
    backgroundColor: colors.card,
    borderInlineEndWidth: { default: 0, [beside]: size.hairline },
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    gap: size.hairline,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    height: {
      default: size.controlDefault,
      [media.maxSmOrCoarse]: size.tapTarget,
    },
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: `calc(${radius.xl} - ${space["2"]})`,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    textAlign: "start",
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  rowChosen: { backgroundColor: colors.accentActive },
  // What stands before every name: how pressing the row is.
  beat: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.iconDefault,
  },
  dot: {
    width: size.badgeIcon,
    height: size.badgeIcon,
    transform: "scale(0.6)",
    borderRadius: radius.circle,
    backgroundColor: colors.pine,
  },
  dotUrgent: { backgroundColor: colors.warning },
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc((${size.iconDefault} - ${space["8"]}) / 2)`,
  },
  who: { flexShrink: 0, width: "6.5rem" },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  struck: {
    textDecorationLine: "line-through",
    textDecorationThickness: size.hairline,
  },
  keys: {
    display: {
      default: "none",
      [beside]: { default: "flex", [media.maxSmOrCoarse]: "none" },
    },
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
    marginBlockStart: "auto",
    padding: space["2"],
  },
  key: { display: "inline-flex", alignItems: "center", gap: space["1"] },
  // The pane: a soft ground for the cards that stand on it.
  stage: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    padding: space["3"],
    backgroundColor: colors.muted,
  },
  /** The card that takes the height that is left, so its foot stands at the bottom. */
  fills: { flexGrow: 1 },
  checks: {
    flexGrow: 1,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  check: {
    display: "grid",
    gridTemplateColumns: "auto auto minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderBlockEndWidth: { default: size.hairline, ":last-child": 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The one-line names stand on the box's line, the app's mark too.
  checkMark: {
    display: "inline-flex",
    marginBlock: `calc((${font.textSmLine} - ${size.avatarXs}) / 2)`,
  },
  verdictMark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.checkboxBox,
    height: font.textSmLine,
  },
  checkWords: { minWidth: 0 },
  checkEnd: {
    display: "flex",
    alignItems: "center",
    marginBlock: `calc((${font.textSmLine} - ${size.controlXs}) / 2)`,
  },
  // Under the words of its title, to the block's end.
  checkBody: { gridColumn: "3 / -1", marginBlockStart: space["3"] },
  checkText: { paddingBlock: space["3"], paddingInline: space["4"] },
});

const Beat = ({ look, item }: { look: Look; item: LookItem }) => {
  if (look.left(item)) {
    return (
      <span {...stylex.props(styles.beat)}>
        <LeftMark item={item} look={look} />
      </span>
    );
  }
  if (item.kind === "teammate") {
    return (
      <span {...stylex.props(styles.beat)}>
        <span {...stylex.props(styles.orb)}>
          <TeammateOrb look={look} size="tiny" teammate={item} />
        </span>
      </span>
    );
  }
  return (
    <span {...stylex.props(styles.beat)}>
      <span
        {...stylex.props(
          styles.dot,
          item.due !== undefined && styles.dotUrgent
        )}
      />
    </span>
  );
};

/** What stands at a row's end: a count for a teammate, else by when or when it came. */
const RowEnd = ({ look, item }: { look: Look; item: LookItem }) => {
  if (look.left(item)) {
    return null;
  }
  if (item.kind === "teammate") {
    return (
      <Badge size="sm" variant="secondary">
        {standOf(look, item).waiting.length}
      </Badge>
    );
  }
  return item.due === undefined ? (
    <Text as="span" color="muted" size="xs">
      {item.time}
    </Text>
  ) : (
    <Badge size="sm" variant="warning">
      {item.due}
    </Badge>
  );
};

const DeskRow = ({
  look,
  item,
  selected,
  onItem,
}: {
  look: Look;
  item: LookItem;
  selected: boolean;
  onItem: (id: string) => void;
}) => {
  const left = look.left(item);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        onClick={() => {
          onItem(item.id);
        }}
        type="button"
        {...stylex.props(
          styles.row,
          selected && styles.rowChosen,
          focusRingInset
        )}
      >
        <Beat item={item} look={look} />
        <Text
          as="span"
          color={left ? "muted" : "default"}
          size="sm"
          style={[styles.who, styles.inline]}
          truncate
          weight={left ? "normal" : "medium"}
        >
          {item.kind === "mail" ? item.from : `${item.name} · ${item.role}`}
        </Text>
        <Text
          as="span"
          color="muted"
          size="sm"
          style={[styles.grow, styles.inline]}
          truncate
        >
          <span {...stylex.props(left && styles.struck)}>
            {item.kind === "mail" ? item.subject : "Ready for your sign-off"}
          </span>
        </Text>
        <RowEnd item={item} look={look} />
      </button>
    </li>
  );
};

const DeskMail = ({
  look,
  mail,
  onLeave,
}: {
  look: Look;
  mail: Mail;
  onLeave: (outcome: Outcome) => void;
}) => {
  const reply = replyOf(look, mail);
  const send = () => {
    if (reply.blocked === undefined) {
      onLeave({ kind: "sent" });
    }
  };
  return (
    <>
      <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
        <Incoming compact mail={mail} />
      </div>
      <div
        {...stylex.props(
          surface.block,
          surface.writable,
          surface.raised,
          styles.fills
        )}
      >
        <EnvelopeSentence id={mail.id} look={look} ready={mail.envelope} />
        <div {...stylex.props(layout.angles)}>
          <ToggleGroup
            aria-label="Your answer"
            fullWidth
            onValueChange={([picked]) => {
              if (picked !== undefined) {
                reply.pick(Number(picked));
              }
            }}
            size="sm"
            value={[String(reply.choice)]}
          >
            {mail.angles.map(({ label }, index) => (
              <ToggleGroupItem key={label} value={String(index)}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <Draft look={look} mail={mail} onSend={send} style={layout.words} />
        <div {...stylex.props(layout.foot, layout.inner, layout.ruled)}>
          <SendButton blocked={reply.blocked} onSend={send} />
          <CopyButton value={reply.text} />
          <div {...stylex.props(layout.end)}>
            <QuietActions onLeave={onLeave} />
          </div>
        </div>
      </div>
    </>
  );
};

const DeskVerdict = ({ look, action }: { look: Look; action: Action }) =>
  look.state.verdicts[action.id] === "skipped" ? (
    <Button
      onClick={() => {
        look.change({ do: "unjudge", id: action.id });
      }}
      size="xs"
      variant="ghost"
    >
      Undo
    </Button>
  ) : (
    <Text as="span" color="muted" size="xs">
      {verdictWords.approved}
    </Text>
  );

const DeskCheck = ({
  look,
  teammate,
  action,
}: {
  look: Look;
  teammate: Teammate;
  action: Action;
}) => {
  const { change } = action;
  const verdict = look.state.verdicts[action.id];
  const why = approveBlock(look, teammate, action);
  const settled = verdict !== undefined;
  return (
    <li {...stylex.props(styles.check)}>
      {settled ? (
        <span {...stylex.props(styles.verdictMark)}>
          <VerdictMark verdict={verdict} />
        </span>
      ) : (
        <Why why={why ?? "Approve"}>
          <Checkbox
            aria-label={`Approve: ${action.title}`}
            checked={false}
            disabled={why !== undefined}
            onCheckedChange={() => {
              look.change({
                do: "judge",
                ids: [action.id],
                verdict: "approved",
              });
            }}
          />
        </Why>
      )}
      <span {...stylex.props(styles.checkMark)}>
        <ProviderMark
          id={action.app.id}
          logo={null}
          name={action.app.name}
          size="xs"
        />
      </span>
      <div {...stylex.props(styles.checkWords)}>
        <Text
          color={settled ? "muted" : "default"}
          size="sm"
          weight={settled ? "normal" : "medium"}
        >
          <span {...stylex.props(settled && styles.struck)}>
            {action.title}
          </span>
        </Text>
        {settled ? null : (
          <Text color="muted" size="xs">
            {`“${action.quote}” ${action.said}`}
          </Text>
        )}
      </div>
      <span {...stylex.props(styles.checkEnd)}>
        {settled ? (
          <DeskVerdict action={action} look={look} />
        ) : (
          <Button
            aria-label={`Skip: ${action.title}`}
            onClick={() => {
              look.change({
                do: "judge",
                ids: [action.id],
                verdict: "skipped",
              });
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        )}
      </span>
      {settled ? null : (
        <div
          {...stylex.props(
            change.kind !== "stage" && [surface.block, surface.writable],
            styles.checkBody
          )}
        >
          {change.kind === "stage" ? null : (
            <EnvelopeSentence
              id={action.id}
              look={look}
              ready={change.envelope}
            />
          )}
          <ChangeBody
            action={action}
            look={look}
            style={change.kind === "stage" ? undefined : styles.checkText}
          />
        </div>
      )}
    </li>
  );
};

const DeskTeammate = ({
  look,
  teammate,
}: {
  look: Look;
  teammate: Teammate;
}) => {
  const [seat, setSeat] = useState(false);
  const yours = look.state.seat === "you";
  return (
    <>
      <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
        <div {...stylex.props(layout.row)}>
          <span {...stylex.props(layout.orb)}>
            <TeammateOrb live look={look} teammate={teammate} />
          </span>
          <div {...stylex.props(layout.grow)}>
            <Heading level={2} size="xs">
              {`${teammate.name} · ${teammate.role}`}
            </Heading>
            <Text color="muted" size="sm">
              {`${teammate.about}, ready for your sign-off`}
            </Text>
          </div>
          {yours || seat ? null : (
            <Button
              onClick={() => {
                setSeat(true);
              }}
              size="sm"
              variant="outline"
            >
              {`Step in for ${teammate.name}`}
            </Button>
          )}
        </div>
        <SeatPrompt
          look={look}
          onClose={() => {
            setSeat(false);
          }}
          open={seat}
          teammate={teammate}
        />
      </div>
      <div {...stylex.props(surface.block, surface.raised, styles.fills)}>
        <ul
          aria-label={`What ${teammate.name} made ready`}
          // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
          role="list"
          {...stylex.props(styles.checks)}
        >
          {teammate.actions.map((action) => (
            <DeskCheck
              action={action}
              key={action.id}
              look={look}
              teammate={teammate}
            />
          ))}
        </ul>
        <div {...stylex.props(layout.foot, layout.inner, layout.ruled)}>
          <ApproveAll look={look} teammate={teammate} />
          <Text as="span" color="muted" size="xs" style={layout.atEnd}>
            Nothing goes out before you approve
          </Text>
        </div>
      </div>
    </>
  );
};

const DeskStage = ({
  look,
  item,
  onItem,
  onLeave,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
  onLeave: (outcome: Outcome) => void;
}) => {
  if (look.left(item)) {
    return (
      <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
        <Settled item={item} look={look} onItem={onItem} />
      </div>
    );
  }
  return item.kind === "mail" ? (
    <DeskMail look={look} mail={item} onLeave={onLeave} />
  ) : (
    <DeskTeammate look={look} teammate={item} />
  );
};

/** Whether the person is typing, or in a menu or a dialog: the desk's letters are theirs there. */
const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest("input, textarea, [contenteditable]") !== null;

const isElsewhere = (event: KeyboardEvent): boolean =>
  event.defaultPrevented ||
  (event.target instanceof Element &&
    event.target.closest("[role=menu], [role=dialog]") !== null);

export const Desk = ({
  look,
  item,
  onItem,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
}) => {
  const leave = (outcome: Outcome) => {
    const next = look.after(item);
    look.change({ do: "leave", id: item.id, outcome });
    if (next !== undefined) {
      onItem(next.id);
    }
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isElsewhere(event)) {
        return;
      }
      const isMail = item.kind === "mail" && !look.left(item);
      // Sends from anywhere on the desk, its fields too.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        if (isMail && replyOf(look, item).blocked === undefined) {
          event.preventDefault();
          leave({ kind: "sent" });
        }
        return;
      }
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTyping(event.target)
      ) {
        return;
      }
      const at = items.indexOf(item);
      const to = { j: items[at + 1], k: items[at - 1] }[event.key];
      if (to !== undefined) {
        onItem(to.id);
      } else if (event.key === "e" && isMail) {
        leave({ kind: "done" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });
  return (
    <div {...stylex.props(styles.desk)}>
      <div {...stylex.props(styles.rail)}>
        <ul
          aria-label="What waits on you"
          // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
          role="list"
          {...stylex.props(styles.rows)}
        >
          {items.map((each) => (
            <DeskRow
              item={each}
              key={each.id}
              look={look}
              onItem={onItem}
              selected={each === item}
            />
          ))}
        </ul>
        <div aria-hidden="true" {...stylex.props(styles.keys)}>
          <span {...stylex.props(styles.key)}>
            <Kbd>J</Kbd>
            <Kbd>K</Kbd>
            <Text as="span" color="muted" size="xs">
              move
            </Text>
          </span>
          <span {...stylex.props(styles.key)}>
            <Kbd>E</Kbd>
            <Text as="span" color="muted" size="xs">
              done
            </Text>
          </span>
          <span {...stylex.props(styles.key)}>
            <Kbd>⌘ ↵</Kbd>
            <Text as="span" color="muted" size="xs">
              send
            </Text>
          </span>
        </div>
      </div>
      <article
        aria-label={item.kind === "mail" ? item.subject : item.name}
        key={`${item.id}:${look.state.round}`}
        {...stylex.props(styles.stage)}
      >
        <DeskStage item={item} look={look} onItem={onItem} onLeave={leave} />
      </article>
    </div>
  );
};
