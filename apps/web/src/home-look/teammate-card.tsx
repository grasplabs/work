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
import type { Ref } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { Why } from "../why-tooltip.tsx";
import { Compose } from "./compose.tsx";
import type { Action, Change, Teammate } from "./fixtures.ts";
import { actionOf, standOf, workWords } from "./look-state.ts";
import type { Look, Verdict } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import { NextButton, Receipt } from "./mail.tsx";
import { useRewrite } from "./use-rewrite.ts";
import { useTakesFocus } from "./use-takes-focus.ts";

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
  },
  own: { display: "flex", flexDirection: "column", paddingBlock: space["4"] },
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
    paddingBlockEnd: space["4"],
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
    paddingBlockStart: space["3"],
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
});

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
 * the way back; the card's head says who has it.
 */
const SeatPrompt = ({
  look,
  teammate: { name, contact },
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
        <Text color="muted" size="sm">
          {yours
            ? `${name} watches and sends nothing until you hand back.`
            : `You write to ${contact.name} yourself. ${name} pauses, keeps watching, and goes on when you hand back.`}
        </Text>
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

/** Approves all that is left at once; while one of them can't be, it says why. */
const ApproveAll = ({
  look,
  teammate,
  onJudge,
}: {
  look: Look;
  teammate: Teammate;
  onJudge: Judge;
}) => {
  const { waiting } = standOf(look, teammate);
  const [why] = waiting.flatMap(
    (action) => actionOf(look, teammate, action).blocked ?? []
  );
  return (
    <Why why={why}>
      <Button
        disabled={why !== undefined}
        focusableWhenDisabled
        onClick={() => {
          onJudge(
            waiting.map(({ id }) => id),
            "approved"
          );
        }}
        size="sm"
      >
        {waiting.length === 1 ? "Approve" : `Approve all ${waiting.length}`}
      </Button>
    </Why>
  );
};

/** Settles actions and moves focus on from the one that had it. */
type Judge = (ids: readonly string[], verdict: Verdict) => void;

interface ActionProps {
  look: Look;
  teammate: Teammate;
  action: Action;
  onJudge: Judge;
}

/**
 * Approves one thing or leaves it. While it can't be approved it says why;
 * while the person has the seat, nothing of the teammate's is settled at all.
 */
const ActionFoot = ({ look, teammate, action, onJudge }: ActionProps) => {
  const { title, blocked } = actionOf(look, teammate, action);
  const handling = look.state.seat === "you";
  return (
    <div {...stylex.props(layout.foot)}>
      <Why why={blocked}>
        <Button
          aria-label={`Approve: ${title}`}
          disabled={blocked !== undefined}
          focusableWhenDisabled
          onClick={() => {
            onJudge([action.id], "approved");
          }}
          size="sm"
          variant="outline"
        >
          Approve
        </Button>
      </Why>
      <Why why={handling ? blocked : undefined}>
        <Button
          aria-label={`Skip: ${title}`}
          disabled={handling}
          focusableWhenDisabled
          onClick={() => {
            onJudge([action.id], "skipped");
          }}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
      </Why>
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
              {/* Where it is now is no move. */}
              {change.stages
                .filter((each) => each !== change.from)
                .map((each) => (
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
}: ActionProps & { change: Extract<Change, { kind: "mail" }> }) => {
  const { look, action, teammate } = props;
  const rewriting = useRewrite(look, action.id, change.text);
  const { file } = change;
  return (
    <>
      <div {...stylex.props(layout.stack, surface.inset)}>
        <Compose
          id={action.id}
          label={actionOf(look, teammate, action).title}
          look={look}
          ready={change.envelope}
          rewriting={rewriting}
          short={!change.text.includes("\n")}
          under={
            file === undefined ? null : (
              <div {...stylex.props(styles.file)}>
                <Icon icon={FilePdfIcon} />
                <Text as="span" color="default" size="sm" truncate>
                  {file.name}
                </Text>
                <Text as="span" color="muted" size="xs">
                  {file.size}
                </Text>
              </div>
            )
          }
          wordsKey={action.id}
        />
      </div>
      <ActionFoot {...props} />
    </>
  );
};

const OpenAction = ({
  heading,
  ...props
}: ActionProps & {
  /** Its title, to land focus on once the one before it is settled. */
  heading: Ref<HTMLHeadingElement>;
}) => {
  const { app, quote, said, change } = props.action;
  const { title } = actionOf(props.look, props.teammate, props.action);
  return (
    <section
      aria-label={title}
      {...stylex.props(surface.block, surface.raised)}
    >
      <div {...stylex.props(styles.head, layout.edge)}>
        <ProviderMark id={app.id} logo={null} name={app.name} />
        <div {...stylex.props(layout.grow)}>
          <Heading level={3} ref={heading} size="2xs" tabIndex={-1}>
            <Text as="span" color="default" size="sm">
              {title}
            </Text>
          </Heading>
          <Text color="muted" size="sm">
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

/** One thing the person settled, as it went, with the way back. */
const SettledAction = ({
  look,
  teammate,
  action,
  onBack,
}: Omit<ActionProps, "onJudge"> & { onBack: () => void }) => {
  const skipped = look.state.verdicts[action.id] === "skipped";
  const { title, done } = actionOf(look, teammate, action);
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
        title={skipped ? title : done}
        words={skipped ? "Skipped" : "Approved"}
      >
        <Button
          aria-label={`Undo: ${title}`}
          onClick={onBack}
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
  /** Where a press that takes itself away leads: an action's title, the card's own, or the way to step in. */
  const [landing, setLanding] = useState<{ on: string }>();
  const at = (on: string) => (landing?.on === on ? landing : undefined);
  const own = useTakesFocus<HTMLHeadingElement>(at("card"));
  const stepIn = useTakesFocus<HTMLButtonElement>(at("seat"));
  const action = useTakesFocus<HTMLHeadingElement>(
    landing === undefined || landing.on === "card" || landing.on === "seat"
      ? undefined
      : landing
  );
  const judge: Judge = (ids, verdict) => {
    const { waiting } = standOf(look, teammate);
    const last = waiting.findLastIndex(({ id }) => ids.includes(id));
    const rest = [...waiting.slice(last + 1), ...waiting.slice(0, last)].find(
      ({ id }) => !ids.includes(id)
    );
    look.change({ do: "judge", ids, verdict });
    setLanding({ on: rest?.id ?? "card" });
  };
  return (
    <article
      aria-label={`${teammate.name} · ${teammate.role}`}
      {...stylex.props(surface.tray)}
    >
      <div
        {...stylex.props(
          surface.block,
          surface.raised,
          styles.own,
          layout.edge
        )}
      >
        <div {...stylex.props(layout.row)}>
          <span {...stylex.props(layout.orb)}>
            <TeammateOrb live look={look} teammate={teammate} />
          </span>
          <div {...stylex.props(layout.grow)}>
            <Heading level={2} ref={own} size="2xs" tabIndex={-1}>
              <Text as="span" color="default" size="sm">
                {`${teammate.name} · ${teammate.role}`}
              </Text>
            </Heading>
            <Text color="muted" size="sm">
              {workWords(look, teammate)}
            </Text>
          </div>
          {yours || seat || left ? null : (
            <Button
              aria-label={`Step in for ${teammate.name}`}
              onClick={() => {
                setSeat(true);
              }}
              ref={stepIn}
              size="sm"
              variant="outline"
            >
              Step in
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
            setLanding({ on: "seat" });
          }}
          open={seat && !left}
          teammate={teammate}
        />
      </div>
      {teammate.actions.map((each) =>
        look.state.verdicts[each.id] === undefined ? (
          <OpenAction
            action={each}
            heading={landing?.on === each.id ? action : null}
            key={each.id}
            look={look}
            onJudge={judge}
            teammate={teammate}
          />
        ) : (
          <SettledAction
            action={each}
            key={each.id}
            look={look}
            onBack={() => {
              look.change({ do: "unjudge", id: each.id });
              setLanding({ on: each.id });
            }}
            teammate={teammate}
          />
        )
      )}
      {left ? null : (
        <div {...stylex.props(layout.foot)}>
          <ApproveAll look={look} onJudge={judge} teammate={teammate} />
          <span {...stylex.props(layout.atEnd)}>
            <Text as="span" color="muted" size="xs">
              Nothing goes out before you approve
            </Text>
          </span>
        </div>
      )}
    </article>
  );
};
