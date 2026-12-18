import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowRightIcon,
  BrainIcon,
  CalendarIcon,
  Icon,
  LockIcon,
  MailIcon,
  PauseIcon,
  PlayIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { Chevron } from "../home/home-mail-parts.tsx";
import { layout, surface } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { look } from "./look-styles.ts";
import { Cites, doingOf, doingSays, ReplyText, Section } from "./parts.tsx";
import { Playbook } from "./playbook.tsx";
import { PresenceHead } from "./presence-head.tsx";
import type {
  Draft,
  ReceiptEntry,
  Teammate,
  TeammateWorkflow,
  Trust,
} from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// One teammate's desk in the contrast tray: who it is and what it is doing,
// what waits for a yes, how much it does by itself, what it knows and may
// see, the workflows it is part of, and what it did. Everything on it works.

const styles = stylex.create({
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["2"],
    paddingBlockEnd: space["3"],
  },
  // On a line of its own, under what it is.
  test: { flexBasis: "100%" },
  address: { display: "inline-flex", alignItems: "center", minWidth: 0 },
  record: { display: "flex", flexDirection: "column", gap: space["1"] },
  confirm: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    paddingBlockStart: space["4"],
  },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  promise: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    color: colors.mutedForeground,
  },
  workflow: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["3"],
  },
  // The steps of a workflow on one line where they fit, its own step lit.
  steps: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  step: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    color: colors.mutedForeground,
  },
  stepWords: {
    paddingBlock: space["1"],
    paddingInline: space["2"],
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    backgroundColor: colors.muted,
  },
  stepOwn: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  receipt: { display: "flex", flexDirection: "column", gap: space["3"] },
  receiptOpen: { paddingBlockEnd: space["4"] },
});

/** What its Orb has to say, from what is true of it now. */
const linesOf = (
  { status, watches, record, receipts }: Teammate,
  draft: Draft | undefined
): string[] => {
  const [latest] = receipts;
  const did =
    latest === undefined
      ? []
      : [`Last thing I did: ${latest.what}. ${latest.outcome}.`];
  const trusted =
    record.clean === 0
      ? []
      : [`You approved ${record.clean} of my replies without a change.`];
  if (status === "paused") {
    return [
      "I’m asleep. Nothing goes out until you wake me.",
      ...did,
      ...trusted,
    ];
  }
  const watching = `I’m keeping an eye on ${watches}.`;
  return draft === undefined
    ? [watching, ...did, ...trusted]
    : [
        `${draft.mail.from} wrote, and my answer is ready. May I send it?`,
        watching,
        ...did,
        ...trusted,
      ];
};

/** How many replies in a row make Grasp suggest it does it alone. */
const readyAt = 10;

const recordSays = ({ record: { clean }, trust }: Teammate): string => {
  if (clean === 0) {
    return "No replies yet, so it has nothing to show";
  }
  const approved = `${clean} approved without edits`;
  if (trust === "notify") {
    return `${approved} · You gave it your yes`;
  }
  return clean >= readyAt
    ? `${approved} · Ready to promote`
    : `${approved} · Grasp suggests more from ${readyAt}`;
};

const TrustSetting = ({ teammate, act }: { teammate: Teammate; act: Act }) => {
  const { id, name, generation, trust } = teammate;
  const [asking, setAsking] = useState(false);
  const set = (next: Trust) => {
    setAsking(false);
    void act(async (port) => {
      await port.setTrust({ teammate: id, generation, trust: next });
    });
  };
  const shown = asking ? "notify" : trust;
  return (
    <Section end={recordSays(teammate)} name="How much it does by itself">
      <div {...stylex.props(look.stack, look.pad, layout.edge)}>
        <ToggleGroup
          aria-label="How much it does by itself"
          fullWidth
          onValueChange={([choice]) => {
            if (choice === "notify" && trust !== "notify") {
              setAsking(true);
            } else if (choice === "ask_first") {
              if (trust === "ask_first") {
                setAsking(false);
              } else {
                set("ask_first");
              }
            }
          }}
          size="default"
          value={[shown]}
        >
          <ToggleGroupItem value="ask_first">Asks first</ToggleGroupItem>
          <ToggleGroupItem value="notify">
            Does it, then tells you
          </ToggleGroupItem>
        </ToggleGroup>
        <Text color="muted" size="sm">
          {shown === "ask_first"
            ? "You read every reply on Home, and nothing goes out without your yes."
            : "It sends replies itself, and each one is on Home right after."}
        </Text>
        <CollapsibleSection open={asking}>
          <div {...stylex.props(look.stack, styles.confirm)}>
            <Text color="default" size="sm">
              {`Let ${name} send without asking? It still asks you whenever the Brain has no answer, and you can take this back at any time.`}
            </Text>
            <div {...stylex.props(styles.actions)}>
              <Button
                onClick={() => {
                  set("notify");
                }}
                size="sm"
              >
                Let it send
              </Button>
              <Button
                onClick={() => {
                  setAsking(false);
                }}
                size="sm"
                variant="ghost"
              >
                Keep asking me
              </Button>
            </div>
          </div>
        </CollapsibleSection>
      </div>
    </Section>
  );
};

const grantIcons = {
  brain: BrainIcon,
  calendar: CalendarIcon,
  mail: MailIcon,
} as const;

const Access = ({ teammate: { grants } }: { teammate: Teammate }) => (
  <div {...stylex.props(look.stack, look.pad, layout.edge, look.between)}>
    <ul aria-label="Access" {...stylex.props(look.list, look.pills)}>
      {grants.map(({ id, kind, name, reach }) => (
        <li key={id}>
          <Badge icon={grantIcons[kind]} tooltip={reach} variant="secondary">
            {name}
          </Badge>
        </li>
      ))}
    </ul>
    <div {...stylex.props(styles.promise)}>
      <Icon icon={LockIcon} />
      <Text color="muted" size="sm">
        Never sees your personal Brain or private mail
      </Text>
    </div>
  </div>
);

const WorkflowRow = ({
  workflow: { name, line, steps },
}: {
  workflow: TeammateWorkflow;
}) => (
  <li {...stylex.props(styles.workflow, layout.edge, look.between)}>
    <div>
      <Text color="default" size="sm">
        {name}
      </Text>
      <Text color="muted" size="xs">
        {line}
      </Text>
    </div>
    <ol aria-label={`Steps of ${name}`} {...stylex.props(styles.steps)}>
      {steps.map(({ text, own }, index) => (
        <li key={text} {...stylex.props(styles.step)}>
          {index === 0 ? null : <Icon icon={ArrowRightIcon} />}
          <span
            {...stylex.props(
              styles.stepWords,
              own && styles.stepOwn,
              own && look.brain
            )}
          >
            {text}
          </span>
        </li>
      ))}
    </ol>
  </li>
);

const Workflows = ({
  teammate: { name, runs, calledBy },
  onWorkflows,
}: {
  teammate: Teammate;
  onWorkflows: () => void;
}) => {
  const groups = [
    { name: `${name} runs these`, rows: runs },
    { name: `These call ${name} as a step`, rows: calledBy },
  ].filter(({ rows }) => rows.length > 0);
  if (groups.length === 0) {
    return (
      <Section name="Workflows">
        <div {...stylex.props(look.line, look.wraps, layout.edge)}>
          <div {...stylex.props(look.words)}>
            <Text color="muted" size="sm">
              In no workflow yet. Any workflow can call it as a step.
            </Text>
          </div>
          <Button onClick={onWorkflows} size="sm" variant="outline">
            <Icon icon={WorkflowIcon} />
            Open workflows
          </Button>
        </div>
      </Section>
    );
  }
  return groups.map((group) => (
    <Section key={group.name} name={group.name}>
      <ul {...stylex.props(look.list)}>
        {group.rows.map((workflow) => (
          <WorkflowRow key={workflow.id} workflow={workflow} />
        ))}
      </ul>
    </Section>
  ));
};

const ReceiptRow = ({ receipt }: { receipt: ReceiptEntry }) => {
  const [open, setOpen] = useState(false);
  const now = useMinute();
  const { at, what, outcome, to, how, reply, cites } = receipt;
  return (
    <li {...stylex.props(look.between)}>
      <button
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
        type="button"
        {...stylex.props(look.press, layout.edge, focusRingInset)}
      >
        <span {...stylex.props(layout.grow)}>
          <Text as="span" color="default" size="sm" style={layout.inline}>
            {what}
          </Text>
          <Text as="span" color="muted" size="xs" style={layout.inline}>
            {outcome}
          </Text>
        </span>
        <Text as="span" color="muted" size="xs">
          {mailTime(at, now)}
        </Text>
        <Chevron turned={open} />
      </button>
      <CollapsibleSection open={open}>
        <div {...stylex.props(styles.receipt, styles.receiptOpen, layout.edge)}>
          <Text color="muted" size="xs">
            {reply === "" ? how : `${how} · To ${to}`}
          </Text>
          {reply === "" ? null : <ReplyText cites={cites} text={reply} />}
          {cites.length === 0 ? null : <Cites cites={cites} />}
        </div>
      </CollapsibleSection>
    </li>
  );
};

const Receipts = ({ teammate: { receipts } }: { teammate: Teammate }) => (
  <Section name="What it did">
    {receipts.length === 0 ? (
      <div {...stylex.props(look.line, layout.edge)}>
        <Text color="muted" size="sm">
          Nothing yet. Each reply it sends is kept here, with what it rests on.
        </Text>
      </div>
    ) : (
      <ul {...stylex.props(look.list)}>
        {receipts.map((receipt) => (
          <ReceiptRow key={receipt.id} receipt={receipt} />
        ))}
      </ul>
    )}
  </Section>
);

/** Where the desk leads. */
export interface DeskWays {
  /** To what waits, as Home shows it. */
  onHome: () => void;
  onTest: () => void;
  onBrain: () => void;
  onWorkflows: () => void;
}

export const Desk = ({
  teammate,
  drafts,
  act,
  reading,
  ways: { onHome, onTest, onBrain, onWorkflows },
}: {
  teammate: Teammate;
  drafts: readonly Draft[];
  act: Act;
  /** It opens on its playbook. */
  reading: boolean;
  ways: DeskWays;
}) => {
  const [playbookOpen, setPlaybookOpen] = useState(reading);
  const { id, name, palette, job, address, sponsor, generation } = teammate;
  const paused = teammate.status === "paused";
  const draft = drafts.find((each) => each.teammate === id);
  const doing = doingOf(teammate, drafts);
  return (
    <article aria-label={name} {...stylex.props(surface.tray)}>
      <PresenceHead
        doing={doing}
        end={
          <Button
            onClick={() => {
              void act(async (port) => {
                await port.setPaused({
                  teammate: id,
                  generation,
                  paused: !paused,
                });
              });
            }}
            size="sm"
            variant={paused ? "default" : "outline"}
          >
            <Icon icon={paused ? PlayIcon : PauseIcon} />
            {paused ? "Resume" : "Pause"}
          </Button>
        }
        // It says what is new first.
        key={doing}
        lines={linesOf(teammate, draft)}
        name={name}
        palette={palette}
        state={doingSays(teammate, doing)}
      />
      <div {...stylex.props(look.onTray)}>
        <Text color="secondary" size="sm">
          {job}
        </Text>
        <div {...stylex.props(styles.facts)}>
          <span {...stylex.props(styles.address)}>
            <Text as="span" color="muted" size="sm" wrap="anywhere">
              {address}
            </Text>
            <CopyButton
              aria-label="Copy its address"
              size="icon-xs"
              value={address}
            />
          </span>
          <Text as="span" color="muted" size="sm">
            {`Approved by ${sponsor}`}
          </Text>
          <span {...stylex.props(styles.test)}>
            <Why
              why={paused ? "It is paused. Resume it to test it." : undefined}
            >
              <Button
                disabled={paused}
                focusableWhenDisabled
                onClick={onTest}
                size="sm"
                variant="outline"
              >
                <Icon icon={MailIcon} />
                Test with a customer email
              </Button>
            </Why>
          </span>
        </div>
      </div>
      {draft === undefined ? null : (
        <div {...stylex.props(surface.block, surface.raised)}>
          <div {...stylex.props(look.line, look.wraps, layout.edge)}>
            <div {...stylex.props(look.words)}>
              <Text color="default" size="sm">
                {`Reply to ${draft.mail.from}`}
              </Text>
              <Text color="muted" size="xs">
                {draft.mail.subject}
              </Text>
            </div>
            <Button onClick={onHome} size="sm">
              Read and decide
            </Button>
          </div>
        </div>
      )}
      <TrustSetting act={act} teammate={teammate} />
      <Section name="What it knows and may see">
        <div {...stylex.props(look.between)}>
          <Playbook
            onBrain={onBrain}
            onOpen={setPlaybookOpen}
            open={playbookOpen}
            playbook={teammate.playbook}
          />
        </div>
        <Access teammate={teammate} />
      </Section>
      <Workflows onWorkflows={onWorkflows} teammate={teammate} />
      <Receipts teammate={teammate} />
    </article>
  );
};
