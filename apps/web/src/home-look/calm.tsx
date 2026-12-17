import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { listStyles } from "../home/home-list-styles.ts";
import { Why } from "../why-tooltip.tsx";
import { items } from "./fixtures.ts";
import type { Action, LookItem, Mail, Teammate } from "./fixtures.ts";
import { replyOf } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import {
  Angles,
  ApproveAll,
  ChangeBody,
  heldWhy,
  LeftMark,
  Original,
  QuietActions,
  readyWords,
  SeatPrompt,
  SendButton,
  Settled,
  TeammateOrb,
  VerdictMark,
  verdictWords,
  Words,
} from "./parts.tsx";

/** A block's ground: white by day, a clear step over the tray by night. */
const ground = `light-dark(${colors.card}, color-mix(in oklab, ${colors.card} 94%, ${colors.foreground}))`;

/** The ground of what goes out: the mint of the person's own words in a chat, softened. */
const outgoing = `color-mix(in oklab, ${colors.bubbleTinted} 60%, ${colors.card})`;

// Direction 1, calm contrast blocks: the card is a soft tray that holds a
// few blocks with a hair of room between them, told apart by tone alone.
// White is what came in. The one mint ground is what goes out in the
// person's name, in a mail and in a teammate's work alike.

const styles = stylex.create({
  tray: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    padding: space["2"],
    backgroundColor: colors.muted,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  block: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    padding: space["4"],
    backgroundColor: ground,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  outgoing: { backgroundColor: outgoing },
  // A white block with its mint ground inside: the same corner, a hair in.
  action: { padding: space["1"], gap: 0 },
  actionHead: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    padding: space["3"],
  },
  actionGround: {
    minWidth: 0,
    padding: space["3"],
    backgroundColor: outgoing,
    borderRadius: `calc(${radius.lg} - ${space["1"]})`,
    cornerShape: radius.shape,
  },
  actionFoot: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["2"],
  },
  settled: {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: space["3"],
    minHeight: size.controlLg,
    paddingInline: space["3"],
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  // The disclosure's words, quiet, stand on the block's own line.
  disclosure: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignSelf: "flex-start",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
  },
  turned: { transform: "rotate(180deg)" },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    padding: space["2"],
  },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: "auto",
  },
  atEnd: { marginInlineStart: "auto" },
  // The Orb in its canvas's own air: its ball as wide as a row's tile.
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
  who: { color: colors.foreground },
});

const CalmTile = ({ look, item }: { look: Look; item: LookItem }) =>
  item.kind === "mail" ? (
    <ProviderMark id="gmail" logo={null} name="Gmail" />
  ) : (
    <span {...stylex.props(styles.orb)}>
      <TeammateOrb look={look} teammate={item} />
    </span>
  );

const CalmRow = ({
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
  const who = item.kind === "mail" ? item.from : `${item.name} · ${item.role}`;
  const what = item.kind === "mail" ? item.subject : readyWords(look, item);
  return (
    <li>
      <Item active={selected} asChild showChevron={false} size="sm">
        <button
          aria-current={selected ? "true" : undefined}
          onClick={() => {
            onItem(item.id);
          }}
          type="button"
        >
          <ItemMedia>
            {left ? (
              <span {...stylex.props(listStyles.tick)}>
                <LeftMark item={item} look={look} />
              </span>
            ) : (
              <CalmTile item={item} look={look} />
            )}
          </ItemMedia>
          <ItemContent style={styles.grow}>
            <ItemTitle>
              <span
                {...stylex.props(
                  listStyles.rowTitle,
                  selected && listStyles.rowChosen,
                  left && listStyles.struck
                )}
              >
                <span {...stylex.props(!left && styles.who)}>{who}</span>
                {"\u2002"}
                {left && item.kind === "teammate" ? item.about : what}
              </span>
            </ItemTitle>
          </ItemContent>
          {item.kind === "mail" && item.due !== undefined && !left ? (
            <Badge size="sm" variant="warning">
              {item.due}
            </Badge>
          ) : null}
        </button>
      </Item>
    </li>
  );
};

export const CalmList = ({
  look,
  selected,
  onItem,
}: {
  look: Look;
  selected: string;
  onItem: (id: string) => void;
}) => (
  <ul
    aria-label="What waits on you"
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(listStyles.list, listStyles.listOutset)}
  >
    {items.map((item) => (
      <CalmRow
        item={item}
        key={item.id}
        look={look}
        onItem={onItem}
        selected={item.id === selected}
      />
    ))}
  </ul>
);

const CalmMail = ({ look, mail }: { look: Look; mail: Mail }) => {
  const [reading, setReading] = useState(false);
  const [editing, setEditing] = useState(false);
  const reply = replyOf(look, mail);
  return (
    <>
      <div {...stylex.props(styles.block)}>
        <div {...stylex.props(styles.row)}>
          <Avatar decorative name={mail.from} size="sm">
            <AvatarFallback />
          </Avatar>
          <Text
            as="span"
            size="sm"
            style={[styles.grow, styles.inline]}
            truncate
          >
            <span {...stylex.props(styles.who)}>{mail.from}</span>
            {` · ${mail.company}`}
          </Text>
          <Text as="span" color="muted" size="xs">
            {mail.time}
          </Text>
        </div>
        <div>
          <Heading level={2} size="xs">
            {mail.subject}
          </Heading>
          <Text color="muted" size="sm">
            {mail.why}
          </Text>
        </div>
        <div {...stylex.props(styles.disclosure)}>
          <Button
            aria-expanded={reading}
            onClick={() => {
              setReading(!reading);
            }}
            size="sm"
            variant="ghost"
          >
            Original email
            <span {...stylex.props(styles.chevron, reading && styles.turned)}>
              <Icon icon={ChevronDownIcon} />
            </span>
          </Button>
        </div>
        <CollapsibleSection open={reading}>
          <Original mail={mail} />
        </CollapsibleSection>
      </div>
      <div {...stylex.props(styles.block, styles.outgoing)}>
        <Angles
          choice={reply.choice}
          mail={mail}
          onPick={(choice) => {
            reply.pick(choice);
          }}
        />
        <Words
          editing={editing}
          label="Your reply"
          onChange={(text) => {
            reply.write(text);
          }}
          text={reply.text}
        />
        <div {...stylex.props(styles.row)}>
          <Text
            as="span"
            color="muted"
            size="xs"
            style={[styles.grow, styles.inline]}
            truncate
          >
            {`To ${mail.address}`}
          </Text>
          <CopyButton value={reply.text} />
        </div>
      </div>
      <div {...stylex.props(styles.foot)}>
        <SendButton
          onSend={() => {
            look.change({
              do: "leave",
              id: mail.id,
              outcome: { kind: "sent" },
            });
          }}
          text={reply.text}
        />
        <Button
          onClick={() => {
            setEditing(!editing);
          }}
          variant="outline"
        >
          {editing ? "Preview" : "Edit"}
        </Button>
        <div {...stylex.props(styles.end)}>
          <QuietActions
            onLeave={(outcome) => {
              look.change({ do: "leave", id: mail.id, outcome });
            }}
          />
        </div>
      </div>
    </>
  );
};

const CalmAction = ({
  look,
  teammate,
  action,
}: {
  look: Look;
  teammate: Teammate;
  action: Action;
}) => {
  const [editing, setEditing] = useState(false);
  const verdict = look.state.verdicts[action.id];
  const why = heldWhy(look, teammate);
  if (verdict !== undefined) {
    return (
      <div
        {...stylex.props(
          styles.block,
          styles.action,
          styles.settled,
          arrival.fade
        )}
      >
        <VerdictMark verdict={verdict} />
        <Text
          as="span"
          color="muted"
          size="sm"
          style={[styles.grow, styles.inline]}
          truncate
        >
          {verdict === "skipped"
            ? `${verdictWords.skipped}: ${action.title}`
            : action.title}
        </Text>
        {verdict === "skipped" ? (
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
            {verdictWords[verdict]}
          </Text>
        )}
      </div>
    );
  }
  return (
    <section
      aria-label={action.title}
      {...stylex.props(styles.block, styles.action)}
    >
      <div {...stylex.props(styles.actionHead)}>
        <ProviderMark
          id={action.app.id}
          logo={null}
          name={action.app.name}
          size="xs"
        />
        <div {...stylex.props(styles.grow)}>
          <Text color="default" size="sm" weight="medium">
            {action.title}
          </Text>
          <Text color="muted" size="xs">
            {`“${action.quote}” ${action.said}`}
          </Text>
        </div>
      </div>
      <div {...stylex.props(styles.actionGround)}>
        <ChangeBody action={action} editing={editing} look={look} />
      </div>
      <div {...stylex.props(styles.actionFoot)}>
        <Why why={why}>
          <Button
            aria-label={`Approve: ${action.title}`}
            disabled={why !== undefined}
            focusableWhenDisabled
            onClick={() => {
              look.change({
                do: "judge",
                ids: [action.id],
                verdict: "approved",
              });
            }}
            size="sm"
            variant="secondary"
          >
            Approve
          </Button>
        </Why>
        <Button
          onClick={() => {
            setEditing(!editing);
          }}
          size="sm"
          variant="ghost"
        >
          {editing ? "Done" : "Edit"}
        </Button>
        <Button
          onClick={() => {
            look.change({ do: "judge", ids: [action.id], verdict: "skipped" });
          }}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
      </div>
    </section>
  );
};

const CalmTeammate = ({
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
      <div {...stylex.props(styles.block)}>
        <div {...stylex.props(styles.row)}>
          <span {...stylex.props(styles.orb)}>
            <TeammateOrb live look={look} teammate={teammate} />
          </span>
          <div {...stylex.props(styles.grow)}>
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
              Step in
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
      {teammate.actions.map((action) => (
        <CalmAction
          action={action}
          key={action.id}
          look={look}
          teammate={teammate}
        />
      ))}
      <div {...stylex.props(styles.foot)}>
        <ApproveAll look={look} teammate={teammate} />
        <Text as="span" color="muted" size="xs" style={styles.atEnd}>
          Nothing goes out before you approve
        </Text>
      </div>
    </>
  );
};

export const CalmCard = ({
  look,
  item,
  onItem,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
}) => {
  if (look.left(item)) {
    return (
      <div {...stylex.props(styles.tray)}>
        <div {...stylex.props(styles.block)}>
          <Settled item={item} look={look} onItem={onItem} />
        </div>
      </div>
    );
  }
  return (
    <article
      aria-label={item.kind === "mail" ? item.subject : item.name}
      {...stylex.props(styles.tray)}
    >
      {item.kind === "mail" ? (
        <CalmMail look={look} mail={item} />
      ) : (
        <CalmTeammate look={look} teammate={item} />
      )}
    </article>
  );
};
