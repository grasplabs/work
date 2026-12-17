import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  CircleMinusIcon,
  FilePdfIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { Why } from "../why-tooltip.tsx";
import { Compose, RewriteButton } from "./compose.tsx";
import type { Action, Change, Teammate } from "./fixtures.ts";
import { approveBlock, standOf, workWords } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import { NextButton, Receipt } from "./mail.tsx";
import { useRewrite } from "./use-rewrite.ts";

// A teammate's work in the tray: who made it, a white block for each thing
// that waits, and one press for all of it. What goes out stands on the same
// tinted ground as the person's own reply, and is written in the same way.

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
  },
  stage: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
  },
  arrow: { display: "inline-flex", color: colors.mutedForeground },
  file: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlockEnd: space["3"],
    paddingInline: space["4"],
    color: colors.mutedForeground,
  },
  neutral: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  seat: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
});

/** How much of a teammate's work waits, as its row says it. */
export const readyWords = (look: Look, teammate: Teammate): string => {
  const { length } = standOf(look, teammate).waiting;
  return length === 1
    ? "1 thing ready for your sign-off"
    : `${length} things ready for your sign-off`;
};

/** A teammate's Orb: it listens while the person has the seat, and smiles once all is settled. */
export const TeammateOrb = ({
  look,
  teammate,
  live = false,
}: {
  look: Look;
  teammate: Teammate;
  live?: boolean;
}) => {
  const resting = look.state.seat === "you" ? "listen" : "idle";
  return (
    <AgentOrb
      live={live}
      nodOn={look.state.seat}
      palette={teammate.palette}
      size="sm"
      state={look.left(teammate) ? "complete" : resting}
    />
  );
};

/**
 * Taking a teammate's place in a conversation, right where its work is
 * shown: what happens to both, a note to leave, and one press. Once taken,
 * who has it and the way back.
 */
export const SeatPrompt = ({
  look,
  teammate: { name, about, contact },
  open,
  onClose,
}: {
  look: Look;
  teammate: Teammate;
  open: boolean;
  onClose: () => void;
}) => {
  const yours = look.state.seat === "you";
  return (
    <CollapsibleSection open={open || yours}>
      <div data-home-look-seat="" {...stylex.props(styles.seat)}>
        <div>
          <Text color="default" size="sm" weight="medium">
            {yours ? `You have ${about} now` : `Step in on ${about}`}
          </Text>
          <Text color="muted" size="sm">
            {yours
              ? `${name} watches and sends nothing until you hand back.`
              : `You write to ${contact} yourself. ${name} pauses, keeps watching, and goes on when you hand back.`}
          </Text>
        </div>
        <Textarea
          aria-label={`Note for ${name}`}
          onValueChange={(note) => {
            look.change({ do: "note", note });
          }}
          placeholder={
            yours
              ? `What should ${name} know when you hand back?`
              : `Leave ${name} a note, if you like`
          }
          rows={2}
          value={look.state.note}
        />
        <div {...stylex.props(styles.row)}>
          <Button
            onClick={() => {
              look.change({ do: "seat", seat: yours ? "teammate" : "you" });
              if (yours) {
                onClose();
              }
            }}
            size="sm"
            variant="outline"
          >
            {yours ? `Hand back to ${name}` : "Take over"}
          </Button>
          {yours ? null : (
            <Button onClick={onClose} size="sm" variant="ghost">
              Not now
            </Button>
          )}
        </div>
      </div>
    </CollapsibleSection>
  );
};

/** Approves all that is left at once; while the person has the seat, it says why not. */
export const ApproveAll = ({
  look,
  teammate,
}: {
  look: Look;
  teammate: Teammate;
}) => {
  const { waiting } = standOf(look, teammate);
  const [why] = waiting.flatMap(
    (action) => approveBlock(look, teammate, action) ?? []
  );
  return (
    <Why why={why}>
      <Button
        disabled={why !== undefined}
        focusableWhenDisabled
        onClick={() => {
          look.change({
            do: "judge",
            ids: waiting.map(({ id }) => id),
            verdict: "approved",
          });
        }}
      >
        {waiting.length === 1 ? "Approve" : `Approve all ${waiting.length}`}
      </Button>
    </Why>
  );
};

interface ActionProps {
  look: Look;
  teammate: Teammate;
  action: Action;
}

/** Approves one thing or leaves it; while it can't be approved, it says why. `children` go between these and the end. */
const ActionFoot = ({
  look,
  teammate,
  action,
  children,
}: ActionProps & { children?: ReactNode }) => {
  const why = approveBlock(look, teammate, action);
  return (
    <div {...stylex.props(layout.foot)}>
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
        aria-label={`Skip: ${action.title}`}
        onClick={() => {
          look.change({ do: "judge", ids: [action.id], verdict: "skipped" });
        }}
        size="sm"
        variant="ghost"
      >
        Skip
      </Button>
      {children}
    </div>
  );
};

/** A field's new value in an app: what it is now, and what it becomes. */
const StageAction = ({
  change,
  ...props
}: ActionProps & { change: Extract<Change, { kind: "stage" }> }) => {
  const { look, action } = props;
  const stage = look.state.stages[action.id] ?? change.stage;
  return (
    <>
      <div
        {...stylex.props(
          surface.block,
          surface.outgoing,
          surface.inset,
          styles.stage
        )}
      >
        <Text as="span" color="muted" size="sm">
          {change.from}
        </Text>
        <span {...stylex.props(styles.arrow)}>
          <Icon icon={ArrowRightIcon} label="to" />
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={`Stage: ${stage}`} size="xs" variant="outline">
              {stage}
              <Icon icon={ChevronDownIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              onValueChange={(next: string) => {
                look.change({ do: "stage", id: action.id, stage: next });
              }}
              value={stage}
            >
              {change.stages.map((each) => (
                <DropdownMenuRadioItem closeOnSelect key={each} value={each}>
                  {each}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ActionFoot {...props} />
    </>
  );
};

/** A mail the teammate wrote, with the file it carries: the person's to change until it goes. */
const MailAction = ({
  change,
  ...props
}: ActionProps & { change: Exclude<Change, { kind: "stage" }> }) => {
  const { look, action } = props;
  const rewriting = useRewrite(
    look,
    action.id,
    look.state.texts[action.id] ?? change.text
  );
  return (
    <>
      <div {...stylex.props(layout.stack, surface.inset)}>
        <Compose
          id={action.id}
          label={action.title}
          look={look}
          ready={change.envelope}
          rewriting={rewriting}
          short={change.kind === "file"}
          under={
            change.kind === "file" ? (
              <div {...stylex.props(styles.file)}>
                <Icon icon={FilePdfIcon} />
                <Text as="span" color="default" size="sm" weight="medium">
                  {change.file}
                </Text>
                <Text as="span" color="muted" size="xs">
                  {change.size}
                </Text>
              </div>
            ) : null
          }
          wordsKey={action.id}
        />
      </div>
      <ActionFoot {...props}>
        <RewriteButton rewriting={rewriting} />
      </ActionFoot>
    </>
  );
};

const OpenAction = (props: ActionProps) => {
  const { app, title, quote, said, change } = props.action;
  return (
    <section
      aria-label={title}
      {...stylex.props(surface.block, surface.raised)}
    >
      <div {...stylex.props(styles.head)}>
        <ProviderMark id={app.id} logo={null} name={app.name} size="xs" />
        <div {...stylex.props(layout.grow)}>
          <Heading level={3} size="2xs">
            {title}
          </Heading>
          <Text color="muted" size="xs">
            {`“${quote}” ${said}`}
          </Text>
        </div>
      </div>
      {change.kind === "stage" ? (
        <StageAction change={change} {...props} />
      ) : (
        <MailAction change={change} {...props} />
      )}
    </section>
  );
};

/** One thing the person settled, with the way back while it was only skipped. */
const SettledAction = ({ look, action }: Omit<ActionProps, "teammate">) => {
  const skipped = look.state.verdicts[action.id] === "skipped";
  return (
    <div {...stylex.props(surface.block, surface.raised)}>
      <Receipt
        mark={
          skipped ? (
            <span {...stylex.props(styles.neutral)}>
              <Icon icon={CircleMinusIcon} />
            </span>
          ) : (
            <CompletionCheckmark />
          )
        }
        title={action.title}
        words={skipped ? "Skipped" : "Approved"}
      >
        <Button
          aria-label={`Undo: ${action.title}`}
          onClick={() => {
            look.change({ do: "unjudge", id: action.id });
          }}
          size="sm"
          variant="ghost"
        >
          Undo
        </Button>
      </Receipt>
    </div>
  );
};

export const TeammateCard = ({
  look,
  teammate,
  onItem,
}: {
  look: Look;
  teammate: Teammate;
  onItem: (id: string) => void;
}) => {
  const [seat, setSeat] = useState(false);
  const yours = look.state.seat === "you";
  const left = look.left(teammate);
  return (
    <article
      aria-label={`${teammate.name} · ${teammate.role}`}
      {...stylex.props(surface.tray)}
    >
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
              {left
                ? workWords(look, teammate)
                : `${teammate.about}, ready for your sign-off`}
            </Text>
          </div>
          {yours || seat || left ? null : (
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
          {left ? (
            <NextButton item={teammate} look={look} onItem={onItem} />
          ) : null}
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
      {teammate.actions.map((action) =>
        look.state.verdicts[action.id] === undefined ? (
          <OpenAction
            action={action}
            key={action.id}
            look={look}
            teammate={teammate}
          />
        ) : (
          <SettledAction action={action} key={action.id} look={look} />
        )
      )}
      {left ? null : (
        <div {...stylex.props(layout.foot)}>
          <ApproveAll look={look} teammate={teammate} />
          <Text as="span" color="muted" size="xs" style={layout.atEnd}>
            Nothing goes out before you approve
          </Text>
        </div>
      )}
    </article>
  );
};
