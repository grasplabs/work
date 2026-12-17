import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { Why } from "../why-tooltip.tsx";
import { items } from "./fixtures.ts";
import type { Action, LookItem, Mail, Teammate } from "./fixtures.ts";
import { outcomeWords, replyOf, standOf } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import {
  Angles,
  ApproveAll,
  ChangeBody,
  heldWhy,
  Original,
  QuietActions,
  SeatPrompt,
  SendButton,
  Settled,
  TeammateOrb,
  VerdictMark,
  verdictWords,
  Words,
} from "./parts.tsx";

// Direction 2, an editorial brief: the list is a page of contents and the
// card one sheet of paper. Type does the work: a serif title, a narrow
// column that names each part, hairlines between them, the reply set large
// enough to read as the letter it is. No boxes inside the sheet.

/** Room for the column of names beside the parts; else each name stands over its part. */
const columns = "@container (width >= 32rem)";

const styles = stylex.create({
  contents: {
    margin: 0,
    padding: 0,
    listStyleType: "none",
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  entry: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  when: { flexShrink: 0, whiteSpace: "nowrap" },
  press: {
    display: "flex",
    alignItems: "center",
    gap: space["4"],
    boxSizing: "border-box",
    width: "100%",
    minHeight: space["20"],
    margin: 0,
    paddingBlock: space["4"],
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    textAlign: "start",
    cursor: "pointer",
  },
  entryWords: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  entryTitle: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontFamily: font.serif,
    fontSize: font.headingSm,
    lineHeight: font.headingSmLine,
    letterSpacing: font.trackingTitle,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: colors.foreground,
      },
    },
    transitionProperty: "color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  entryLeft: {
    color: colors.mutedForeground,
    textDecorationLine: "line-through",
    textDecorationThickness: size.hairline,
  },
  entryChosen: { color: colors.foreground },
  sheet: {
    containerType: "inline-size",
    minWidth: 0,
    backgroundColor: colors.card,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    boxShadow: shadow.sm,
  },
  page: {
    paddingBlock: { default: space["6"], [columns]: space["8"] },
    paddingInline: { default: space["6"], [columns]: space["10"] },
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["4"],
    paddingBlockEnd: space["6"],
  },
  headWords: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  // Level with the title's own line, its canvas's air outside the sheet's room.
  headOrb: {
    display: "inline-flex",
    flexShrink: 0,
    marginBlock: `calc(-1 * ${space["2"]})`,
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  part: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [columns]: "5rem minmax(0, 1fr)",
    },
    columnGap: space["6"],
    rowGap: space["2"],
    paddingBlock: space["5"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  partBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  // Pills stand on the name's line, not under it.
  pills: { marginBlock: `calc((${font.textSmLine} - ${size.controlSm}) / 2)` },
  quiet: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
  },
  // A quiet button's words stand on the column's line.
  flush: { marginInlineStart: `calc(-1 * ${space["3"]})` },
  copy: { display: "flex", justifyContent: "flex-end" },
  figure: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
  },
  quote: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingSm,
    lineHeight: font.headingSmLine,
    letterSpacing: font.trackingTitle,
    color: colors.foreground,
    textWrap: "pretty",
  },
  numeral: {
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingSmLine,
    color: colors.mutedForeground,
  },
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
  quietEnd: { marginInlineEnd: `calc(-1 * ${space["2"]})` },
  proposal: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlockStart: space["6"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minHeight: font.headingSmLine,
  },
  grow: { flexGrow: 1 },
});

const EditorialRow = ({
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
  const about =
    item.kind === "mail"
      ? `${item.from}, ${item.company}`
      : `${item.name}, ${item.role}`;
  const title =
    item.kind === "mail"
      ? item.subject
      : `${item.about}: ${standOf(look, item).waiting.length} for your sign-off`;
  return (
    <li {...stylex.props(stylex.defaultMarker(), styles.entry)}>
      <button
        aria-current={selected ? "true" : undefined}
        onClick={() => {
          onItem(item.id);
        }}
        type="button"
        {...stylex.props(styles.press, focusRingInset)}
      >
        <span {...stylex.props(styles.entryWords)}>
          <Text as="span" color="muted" size="sm">
            {left ? outcomeWords(look, item) : about}
          </Text>
          <span
            {...stylex.props(
              styles.entryTitle,
              selected && styles.entryChosen,
              left && styles.entryLeft
            )}
          >
            {left && item.kind === "teammate" ? item.about : title}
          </span>
        </span>
        {item.kind === "teammate" ? (
          <span {...stylex.props(styles.orb)}>
            <TeammateOrb look={look} teammate={item} />
          </span>
        ) : (
          <span {...stylex.props(styles.when)}>
            <Text as="span" color="muted" size="sm">
              {left ? null : (item.due ?? item.time)}
            </Text>
          </span>
        )}
      </button>
    </li>
  );
};

export const EditorialList = ({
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
    {...stylex.props(styles.contents)}
  >
    {items.map((item) => (
      <EditorialRow
        item={item}
        key={item.id}
        look={look}
        onItem={onItem}
        selected={item.id === selected}
      />
    ))}
  </ul>
);

/** One part of the sheet under its hairline, with its name in the narrow column. */
const Part = ({ name, children }: { name: ReactNode; children: ReactNode }) => (
  <div {...stylex.props(styles.part)}>
    <Text as="div" color="muted" size="sm">
      {name}
    </Text>
    <div {...stylex.props(styles.partBody)}>{children}</div>
  </div>
);

const EditorialMail = ({ look, mail }: { look: Look; mail: Mail }) => {
  const [reading, setReading] = useState(false);
  const [editing, setEditing] = useState(false);
  const reply = replyOf(look, mail);
  return (
    <>
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headWords)}>
          <Text color="muted" size="sm">
            {`${mail.from}, ${mail.company} · ${mail.time}`}
          </Text>
          <Heading level={2}>{mail.subject}</Heading>
        </div>
      </div>
      <Part name="Context">
        <Text size="sm">{mail.why}</Text>
        <CollapsibleSection open={reading}>
          <Original mail={mail} />
        </CollapsibleSection>
        <div {...stylex.props(styles.quiet)}>
          <Button
            aria-expanded={reading}
            onClick={() => {
              setReading(!reading);
            }}
            size="xs"
            style={styles.flush}
            variant="ghost"
          >
            {reading ? "Close the email" : "Read the email"}
          </Button>
        </div>
      </Part>
      <Part name="Answer">
        <div {...stylex.props(styles.pills, styles.flush)}>
          <Angles
            choice={reply.choice}
            mail={mail}
            onPick={(choice) => {
              reply.pick(choice);
            }}
            quiet
          />
        </div>
      </Part>
      <Part name="Draft">
        <Words
          editing={editing}
          label="Your reply"
          onChange={(text) => {
            reply.write(text);
          }}
          size="lg"
          text={reply.text}
        />
        <div {...stylex.props(styles.quiet, styles.copy, styles.quietEnd)}>
          <CopyButton value={reply.text} />
        </div>
      </Part>
      <div {...stylex.props(styles.foot)}>
        <div {...stylex.props(styles.quiet)}>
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
            variant="ghost"
          >
            {editing ? "Preview" : "Edit"}
          </Button>
        </div>
        <div {...stylex.props(styles.quiet, styles.quietEnd)}>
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

const EditorialAction = ({
  look,
  teammate,
  action,
  number,
}: {
  look: Look;
  teammate: Teammate;
  action: Action;
  number: number;
}) => {
  const [editing, setEditing] = useState(false);
  const verdict = look.state.verdicts[action.id];
  const why = heldWhy(look, teammate);
  const numeral = <span {...stylex.props(styles.numeral)}>{number}</span>;
  if (verdict !== undefined) {
    return (
      <Part name={numeral}>
        <div {...stylex.props(styles.line, arrival.fade)}>
          <VerdictMark verdict={verdict} />
          <Text as="span" color="muted" size="sm" style={styles.grow}>
            {`${verdictWords[verdict]}: ${action.title}`}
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
          ) : null}
        </div>
      </Part>
    );
  }
  return (
    <Part name={numeral}>
      <figure {...stylex.props(styles.figure)}>
        <blockquote {...stylex.props(styles.quote)}>
          {`“${action.quote}”`}
        </blockquote>
        <figcaption>
          <Text as="span" color="muted" size="xs">
            {action.said}
          </Text>
        </figcaption>
      </figure>
      <div {...stylex.props(styles.proposal)}>
        <Text color="default" size="sm" weight="medium">
          {action.title}
        </Text>
        <ChangeBody action={action} editing={editing} look={look} />
      </div>
      <div {...stylex.props(styles.quiet)}>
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
            variant="outline"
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
    </Part>
  );
};

const EditorialTeammate = ({
  look,
  teammate,
}: {
  look: Look;
  teammate: Teammate;
}) => {
  const yours = look.state.seat === "you";
  const { waiting } = standOf(look, teammate);
  return (
    <>
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headWords)}>
          <Text color="muted" size="sm">
            {`${teammate.name}, ${teammate.role} · ${teammate.time}`}
          </Text>
          <Heading level={2}>
            {waiting.length === 1
              ? `One thing left for ${teammate.about}`
              : `${waiting.length} things ready for ${teammate.about}`}
          </Heading>
        </div>
        <span {...stylex.props(styles.headOrb)}>
          <TeammateOrb live look={look} size="card" teammate={teammate} />
        </span>
      </div>
      {yours ? (
        <Part name="Your seat">
          <SeatPrompt
            look={look}
            onClose={() => {
              look.change({ do: "seat", seat: "teammate" });
            }}
            open
            teammate={teammate}
          />
        </Part>
      ) : null}
      {teammate.actions.map((action, index) => (
        <EditorialAction
          action={action}
          key={action.id}
          look={look}
          number={index + 1}
          teammate={teammate}
        />
      ))}
      <div {...stylex.props(styles.foot)}>
        <ApproveAll look={look} teammate={teammate} />
        {yours ? null : (
          <div {...stylex.props(styles.quiet)}>
            <Button
              onClick={() => {
                look.change({ do: "seat", seat: "you" });
              }}
              variant="ghost"
            >
              {`Step in for ${teammate.name}`}
            </Button>
          </div>
        )}
      </div>
    </>
  );
};

export const EditorialCard = ({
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
      <div {...stylex.props(styles.sheet)}>
        <div {...stylex.props(styles.page)}>
          <Settled item={item} look={look} onItem={onItem} />
        </div>
      </div>
    );
  }
  return (
    <article
      aria-label={item.kind === "mail" ? item.subject : item.name}
      {...stylex.props(styles.sheet)}
    >
      <div {...stylex.props(styles.page)}>
        {item.kind === "mail" ? (
          <EditorialMail look={look} mail={item} />
        ) : (
          <EditorialTeammate look={look} teammate={item} />
        )}
      </div>
    </article>
  );
};
