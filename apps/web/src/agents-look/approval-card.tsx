import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Heading } from "@grasp-os/ui/components/heading";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ArchiveIcon,
  CheckIcon,
  CircleAlertIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { Why } from "../why-tooltip.tsx";
import { firstNameOf } from "./drafting.ts";
import { look } from "./look-styles.ts";
import { Changes, Cites, Failed } from "./parts.tsx";
import { ReplyField } from "./reply-field.tsx";
import type {
  Can,
  Desk,
  Playbook,
  Proposal,
  RuleChange,
  Teammate,
  TeammatesPort,
} from "./teammates.ts";
import { unwaited, useAct } from "./use-act.ts";
import type { Act } from "./use-act.ts";
import { lessonsOf, runsOf } from "./writing.ts";

// What a teammate wrote, in the thread, on Home's contrast tray: where it
// goes, the reply itself, open to write in, and what it rests on. A yes
// sends it as it stands. Once a sentence was changed, the person can have
// it always done so, and sees the line their playbook gets before they say
// yes. Decided on, it is one quiet line that says where it stands and what
// can still be done; one nobody could follow is never sent again blindly.

const styles = stylex.create({
  head: { paddingBlock: space["3"] },
  names: { gap: "0.125rem" },
  to: { overflowWrap: "anywhere" },
  original: { paddingBlockEnd: space["3"] },
  letter: { paddingBlockStart: space["2"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
  lesson: { gap: space["2"], paddingBlock: space["3"] },
  foot: { flexWrap: "wrap" },
  aside: { marginInlineStart: "auto" },
  settled: {
    flexWrap: "wrap",
    paddingBlock: space["3"],
    paddingInline: space["4"],
    gap: space["3"],
  },
  settledWords: { gap: "0.125rem", flexBasis: "12rem" },
  read: { paddingBlockEnd: space["3"], paddingInline: space["4"] },
  failed: { paddingInline: space["4"], paddingBlockEnd: space["3"] },
});

interface Decided {
  teammate: Teammate;
  desk: Desk;
  proposal: Proposal;
  can: Can;
  port: TeammatesPort;
}

/** Why a yes can't be given to a draft as things are; undefined when it can. */
const heldBy = (
  { mood, access }: Teammate,
  text: string
): string | undefined => {
  if (!access.canAct) {
    return "Only the person it works for can say yes.";
  }
  if (mood === "paused") {
    return "It is paused. Wake it up to send this.";
  }
  return text.trim() === "" ? "Write the reply first." : undefined;
};

const sentSays = ({ by, approvedText }: Proposal): string => {
  if (by === "itself") {
    return "By itself, as you allow it to";
  }
  return approvedText === undefined ? "As it was written" : "With your changes";
};

/** Where a decided one stands, in a title and a line under it. */
const standsSays = (proposal: Proposal): { title: string; about: string } => {
  const { to, status, failure } = proposal;
  const name = firstNameOf(to.name);
  const sending = { title: `Sending to ${name}`, about: to.address };
  return {
    pending: sending,
    approved: sending,
    sending,
    sent: { title: `Sent to ${name}`, about: sentSays(proposal) },
    aside: { title: "Set aside", about: `Nothing went to ${name}` },
    failed: {
      title: `Not sent to ${name}`,
      about: failure ?? "It couldn’t be delivered, so nothing arrived.",
    },
    invalidated: {
      title: "This draft is void",
      about: "Its settings changed since it was written. Nothing went out.",
    },
    unknown_outcome: {
      title: `Did ${name} get this?`,
      about: `Nobody could tell whether it reached ${to.address}. Check first: it never goes out again by itself.`,
    },
  }[status];
};

const standsIcon: Partial<Record<Proposal["status"], IconData>> = {
  aside: ArchiveIcon,
  failed: CircleAlertIcon,
  invalidated: ArchiveIcon,
  unknown_outcome: MailIcon,
};

const StandsMark = ({ status }: { status: Proposal["status"] }) => {
  if (status === "sent") {
    return <CompletionCheckmark scale="md" />;
  }
  const icon = standsIcon[status];
  return (
    <span {...stylex.props(look.quietIcon)}>
      {icon === undefined ? <Spinner /> : <Icon icon={icon} />}
    </span>
  );
};

/** One thing that can still be done. */
interface Way {
  words: string;
  work: () => Promise<void>;
}

/** What can still be done with a decided one. */
const waysOf = (
  {
    teammate: { id: teammateId, mood, access },
    desk: { generation },
    proposal,
    can,
    port,
  }: Decided,
  onFollowed: () => void
): readonly Way[] => {
  const { id: proposalId, status, canUndo, rehearsal } = proposal;
  if (!access.canAct || rehearsal) {
    return [];
  }
  const decision = { teammateId, proposalId, generation };
  const awake = mood !== "paused";
  if (canUndo && (status === "approved" || status === "aside")) {
    return [
      {
        words: "Undo",
        work: async () => {
          await port.undoProposal(decision);
        },
      },
    ];
  }
  if (status === "unknown_outcome") {
    const outcomes = [
      { words: "It arrived", outcome: "happened" },
      { words: "It didn’t arrive", outcome: "not_happened" },
    ] as const;
    return outcomes.map(({ words, outcome }) => ({
      words,
      work: async () => {
        await port.reconcileUnknownOutcome({ ...decision, outcome });
      },
    }));
  }
  if (!awake) {
    return [];
  }
  if (status === "failed" && proposal.generation === generation) {
    return [
      {
        words: "Ask me again",
        work: async () => {
          await port.retryProposal(decision);
        },
      },
    ];
  }
  if (status === "invalidated" && can.redraft) {
    return [
      {
        words: "Write it again",
        work: async () => {
          await port.redraftProposal(decision);
        },
      },
    ];
  }
  return status === "sent"
    ? [
        {
          words: "Follow up in 4 days",
          work: async () => {
            await port.startFollowUp({ teammateId, proposalId });
            onFollowed();
          },
        },
      ]
    : [];
};

const Ways = ({
  ways,
  busy,
  act,
}: {
  ways: readonly Way[];
  busy: boolean;
  act: Act;
}) =>
  ways.map(({ words, work }) => (
    <Button
      disabled={busy}
      focusableWhenDisabled
      key={words}
      onClick={async () => {
        await act(work);
      }}
      size="xs"
      variant="outline"
    >
      {words}
    </Button>
  ));

const Settled = (decided: Decided) => {
  const { act, busy, failed } = useAct();
  const [followed, setFollowed] = useState(false);
  const { proposal } = decided;
  const { title, about } = standsSays(proposal);
  return (
    <article
      aria-label={`${title}: ${proposal.subject}`}
      {...stylex.props(surface.tray)}
    >
      <div {...stylex.props(surface.block, surface.raised, arrival.rise)}>
        <div {...stylex.props(look.row, styles.settled)}>
          <StandsMark status={proposal.status} />
          <span {...stylex.props(look.stack, look.grow, styles.settledWords)}>
            <output {...stylex.props(look.small, look.medium)}>{title}</output>
            <span {...stylex.props(look.tiny, look.muted, styles.to)}>
              {about}
            </span>
          </span>
          {followed ? (
            <Text as="span" color="muted" size="xs">
              Follows up in 4 days
            </Text>
          ) : (
            <Ways
              act={act}
              busy={busy}
              ways={waysOf(decided, () => {
                setFollowed(true);
              })}
            />
          )}
        </div>
        <div {...stylex.props(styles.read)}>
          <Collapsible fitContent variant="plain">
            <CollapsibleTrigger weight="normal">
              Read what was written
            </CollapsibleTrigger>
            <CollapsibleContent>
              <p {...stylex.props(prose.text, styles.letter)}>
                {proposal.approvedText ?? proposal.reply.text}
              </p>
            </CollapsibleContent>
          </Collapsible>
        </div>
        {failed === undefined ? null : (
          <div {...stylex.props(styles.failed)}>
            <Failed why={failed} />
          </div>
        )}
      </div>
    </article>
  );
};

/** Where it goes, what about, and that it waits. */
const Head = ({
  proposal: { to, subject, rehearsal },
}: {
  proposal: Proposal;
}) => (
  <div {...stylex.props(layout.row, layout.edge, styles.head)}>
    <Avatar decorative name={to.name} size="sm">
      <AvatarFallback />
    </Avatar>
    <div {...stylex.props(look.stack, look.grow, styles.names)}>
      <Heading level={3} size="2xs">
        {subject}
      </Heading>
      <span {...stylex.props(look.tiny, look.muted, styles.to)}>
        {to.address === "" || to.name === to.address
          ? `To ${to.name}`
          : `To ${to.name}, ${to.address}`}
      </span>
    </div>
    <Badge dot variant={rehearsal ? "info" : "warning"}>
      {rehearsal ? "Test" : "Needs your yes"}
    </Badge>
  </div>
);

/** The email it answers, behind one line. */
const Original = ({ text }: { text: string }) => (
  <div {...stylex.props(layout.edge, styles.original)}>
    <Collapsible fitContent variant="plain">
      <CollapsibleTrigger weight="normal">What they wrote</CollapsibleTrigger>
      <CollapsibleContent>
        <p {...stylex.props(prose.text, styles.letter)}>{text}</p>
      </CollapsibleContent>
    </Collapsible>
  </div>
);

/** The line a person's change gives the playbook, before it does. */
const LessonAhead = ({
  playbook: { name, version },
  changes,
}: {
  playbook: Playbook;
  changes: readonly RuleChange[];
}) => (
  <div {...stylex.props(look.stack, layout.edge, styles.lesson, fadeIn)}>
    <Text as="span" color="muted" size="xs">
      {`Goes into “${name}” as version ${version + 1}`}
    </Text>
    <Changes changes={changes} />
  </div>
);

/** The buttons of one that waits. */
const Actions = ({
  decided: { teammate, desk, proposal, can, port },
  held,
  always,
  onAlways,
  teaches,
  onApprove,
  onTeach,
  act,
  busy,
}: {
  decided: Decided;
  held: string | undefined;
  always: boolean;
  onAlways: (always: boolean) => void;
  /** The person changed it, and a playbook can learn from that. */
  teaches: boolean;
  onApprove: () => Promise<void>;
  onTeach: () => Promise<void>;
  act: Act;
  busy: boolean;
}) => {
  const { rehearsal } = proposal;
  const { canAct } = teammate.access;
  const decision = {
    teammateId: teammate.id,
    proposalId: proposal.id,
    generation: desk.generation,
  };
  const redrafts =
    canAct && can.redraft && proposal.generation === desk.generation;
  return (
    <div {...stylex.props(layout.foot, styles.foot)}>
      {rehearsal ? null : (
        <Why why={held}>
          <Button
            disabled={held !== undefined || busy}
            focusableWhenDisabled
            // The tooltip round it keeps what a press gives to itself, so
            // that it works is told here.
            onClick={() => {
              unwaited(onApprove());
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
          >
            Approve & send
          </Button>
        </Why>
      )}
      {teaches && !rehearsal ? (
        <Toggle
          disabled={busy}
          onPressedChange={onAlways}
          pressed={always}
          size="sm"
          variant="outline"
        >
          {always ? <Icon icon={CheckIcon} /> : null}
          Always do it this way
        </Toggle>
      ) : null}
      {teaches && rehearsal ? (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={onTeach}
          size="sm"
        >
          Always do it this way
        </Button>
      ) : null}
      {redrafts ? (
        <Button
          disabled={busy || teammate.mood === "paused"}
          focusableWhenDisabled
          onClick={async () => {
            await act(async () => {
              await port.redraftProposal(decision);
            });
          }}
          size="sm"
          variant="ghost"
        >
          Redraft
        </Button>
      ) : null}
      {canAct && !rehearsal ? (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={async () => {
            await act(async () => {
              await port.dismissProposal(decision);
            });
          }}
          size="sm"
          style={styles.aside}
          variant="ghost"
        >
          Not now
        </Button>
      ) : null}
      {rehearsal ? (
        <Text as="span" color="muted" size="xs">
          Nothing goes out
        </Text>
      ) : null}
    </div>
  );
};

/** One that waits for a yes, or the answer to a test, with what the person wrote in it. */
const Waits = ({
  text,
  onWrite,
  ...decided
}: Decided & { text: string; onWrite: (text: string) => void }) => {
  const { act, busy, failed } = useAct();
  const [always, setAlways] = useState(false);
  const { teammate, desk, proposal, port } = decided;
  const { playbook, generation } = desk;
  const { mail, reply, rehearsal, revision, hash } = proposal;
  const { canAct } = teammate.access;
  const held = heldBy(teammate, text);
  const changes =
    playbook === undefined || !canAct ? [] : lessonsOf(reply, text, playbook);
  const lesson =
    playbook === undefined || changes.length === 0
      ? undefined
      : { version: playbook.version, changes };
  // What its words rest on while they stand, then what is behind it as a whole.
  const rests = [
    ...runsOf(text, reply.cites).flatMap(({ cite }) => cite ?? []),
    ...reply.cites.filter(({ words }) => words === ""),
  ];
  const approve = async () => {
    await act(async () => {
      await port.approveProposal({
        teammateId: teammate.id,
        proposalId: proposal.id,
        generation,
        revision,
        hash,
        text,
        lesson: always ? lesson : undefined,
      });
    });
  };
  return (
    <article
      aria-label={`Reply to ${proposal.to.name}`}
      {...stylex.props(surface.tray)}
    >
      <div {...stylex.props(surface.block, surface.raised)}>
        <Head proposal={proposal} />
        {/* A test's email stands right over it already. */}
        {mail === undefined || rehearsal ? null : <Original text={mail.text} />}
        <div {...stylex.props(layout.stack, surface.inset)}>
          <div {...stylex.props(surface.block, surface.outgoing)}>
            <ReplyField
              cites={reply.cites}
              onSend={() => {
                if (held === undefined && !rehearsal) {
                  unwaited(approve());
                }
              }}
              onWrite={onWrite}
              readOnly={!canAct || busy}
              text={text}
            />
          </div>
        </div>
        {rests.length === 0 ? null : (
          <div {...stylex.props(layout.edge, styles.rests)}>
            <Cites cites={rests} />
          </div>
        )}
        {proposal.heldBecause === undefined ? null : (
          <div {...stylex.props(layout.edge, styles.rests)}>
            <Text as="p" color="muted" size="xs">
              {`It asks this time. ${proposal.heldBecause}`}
            </Text>
          </div>
        )}
        {playbook !== undefined &&
        lesson !== undefined &&
        (always || rehearsal) ? (
          <LessonAhead changes={changes} playbook={playbook} />
        ) : null}
        <Actions
          act={act}
          always={always}
          busy={busy}
          decided={decided}
          held={held}
          onAlways={setAlways}
          onApprove={approve}
          onTeach={async () => {
            await act(async () => {
              if (lesson !== undefined) {
                await port.updatePlaybook({
                  teammateId: teammate.id,
                  to: lesson,
                });
                onWrite(reply.text);
              }
            });
          }}
          teaches={lesson !== undefined}
        />
        {failed === undefined ? null : (
          <div {...stylex.props(styles.failed)}>
            <Failed why={failed} />
          </div>
        )}
      </div>
    </article>
  );
};

/**
 * One draft, from waiting to settled. Keyed by its revision, so what a
 * person wrote in it stays through a yes taken back, and goes with the text
 * it was written in.
 */
export const ApprovalCard = (decided: Decided) => {
  const { reply, approvedText, status } = decided.proposal;
  const [text, setText] = useState(approvedText ?? reply.text);
  return status === "pending" ? (
    <Waits {...decided} onWrite={setText} text={text} />
  ) : (
    <Settled {...decided} />
  );
};
