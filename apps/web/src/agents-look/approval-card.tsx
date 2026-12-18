import type { HomeRecipients } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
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
import { Text } from "@grasp-os/ui/components/text";
import { BellIcon, CheckIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import type { CardOutcome } from "../home/home-card.tsx";
import { MoreMenu, SnoozeItems } from "../home/home-mail-actions.tsx";
import { EnvelopeRows } from "../home/home-mail-envelope.tsx";
import { Reason, Receipt, WhoLine } from "../home/home-mail-parts.tsx";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { firstProblem } from "../home/home-recipients.ts";
import type { Copy } from "../home/home-recipients.ts";
import { useNarrow } from "../use-narrow.ts";
import { Why } from "../why-tooltip.tsx";
import { Lesson } from "./lesson.tsx";
import { mailItemOf } from "./mail-item.ts";
import { Cites } from "./parts.tsx";
import { ReplyField } from "./reply-field.tsx";
import type { Draft, Teammate } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";
import { runsOf } from "./writing.ts";

// A teammate's draft as the card it is on Home: Home's own tray, head,
// envelope and receipt (home-mail-card.tsx, home-mail-parts.tsx), with what
// the reply rests on under it. Approved, it is the line it leaves; changed
// first, that line asks once whether the teammate should always write it so.
// A test's card is the same card, and nothing of it goes out.

const styles = stylex.create({
  original: { paddingBlockStart: space["4"], paddingBlockEnd: space["1"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
});

interface Settling {
  onSnooze: (until: Date) => void;
  onDismiss: () => void;
  onDone: () => void;
}

/** Puts a draft off, dismisses it or marks it done: Home's own quiet actions. */
const Quiet = ({ onSnooze, onDismiss, onDone }: Settling) =>
  useNarrow() ? (
    <MoreMenu busy={false}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Snooze</DropdownMenuLabel>
        <SnoozeItems onSnooze={onSnooze} />
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem icon={XIcon} onSelect={onDismiss}>
        Dismiss
      </DropdownMenuItem>
      <DropdownMenuItem icon={CheckIcon} onSelect={onDone}>
        Mark done
      </DropdownMenuItem>
    </MoreMenu>
  ) : (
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
          <SnoozeItems onSnooze={onSnooze} />
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        aria-label="Dismiss"
        onClick={onDismiss}
        size="icon-sm"
        tooltip="Dismiss: it needs no answer"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
      <Button
        aria-label="Mark done"
        onClick={onDone}
        size="icon-sm"
        tooltip="Mark done: you took care of it"
        variant="ghost"
      >
        <Icon icon={CheckIcon} />
      </Button>
    </>
  );

/** Why the reply can't go out yet; undefined once it can. */
const heldBy = (
  text: string,
  people: HomeRecipients,
  paused: boolean
): string | undefined => {
  if (paused) {
    return "This teammate is paused. Resume it to send.";
  }
  if (people.to.length === 0) {
    return "Add someone to send it to first.";
  }
  if (firstProblem(people) !== undefined) {
    return "Check the addresses first.";
  }
  return text.trim() === "" ? "Write the reply first." : undefined;
};

/** Who it goes to, from the teammate's own address. */
const Envelope = ({
  from,
  knows,
  people,
  onPeople,
}: {
  from: string;
  knows: string;
  people: HomeRecipients;
  onPeople: (people: HomeRecipients) => void;
}) => {
  const [lines, setLines] = useState<readonly Copy[]>([]);
  return (
    <EnvelopeRows
      from={from}
      knows={(address) => address === knows}
      onLine={(line, open) => {
        setLines([
          ...lines.filter((each) => each !== line),
          ...(open ? [line] : []),
        ]);
        if (!open) {
          onPeople({ ...people, [line]: [] });
        }
      }}
      onPeople={(line, next) => {
        onPeople({ ...people, [line]: next });
      }}
      onTidy={() => {
        setLines(lines.filter((line) => people[line].length > 0));
      }}
      onTouch={nothing}
      open={lines}
      people={people}
    />
  );
};

const now = () => new Date().toISOString();

export const ApprovalCard = ({
  draft,
  teammate,
  act,
  onApproved,
  onPlaybook,
  onNext,
}: {
  draft: Draft;
  teammate: Teammate;
  act: Act;
  /** It was approved (a test's too). */
  onApproved?: () => void;
  /** To the playbook it was written by. */
  onPlaybook: () => void;
  /** On to the next that waits. */
  onNext?: (() => void) | undefined;
}) => {
  const { id, digest, mail, reply, rehearsal, why } = draft;
  const [text, setText] = useState(reply.text);
  const [reading, setReading] = useState(!rehearsal);
  const [people, setPeople] = useState<HomeRecipients>({
    to: [mail.address],
    cc: [],
    bcc: [],
  });
  const [outcome, setOutcome] = useState<CardOutcome>();
  const item = mailItemOf(draft);
  const held = heldBy(text, people, teammate.status === "paused");
  const standing = runsOf(text, reply.cites).flatMap(({ cite }) => cite ?? []);
  const approve = async () => {
    if (held !== undefined) {
      return;
    }
    const given = rehearsal
      ? { went: true }
      : await act(async (port) => {
          await port.approve({ draft: id, digest, text, to: people.to });
        });
    if (given.went) {
      setOutcome({
        kind: "settled",
        result: rehearsal ? "approved" : "sent",
        said: mail.subject,
        at: now(),
        to: mail.from,
      });
      onApproved?.();
    }
  };
  const setAside = async (next: CardOutcome) => {
    const given = await act(async (port) => {
      await port.setAside({ draft: id, digest });
    });
    if (given.went) {
      setOutcome(next);
    }
  };
  const undo = async () => {
    const given = await act(async (port) => {
      await port.reopen({ draft: id, digest });
    });
    if (given.went) {
      setOutcome(undefined);
    }
  };
  const away = (unneeded: boolean) => {
    void setAside({
      kind: "setAside",
      state: { status: "dismissed", updatedAt: now() },
      unneeded,
    });
  };
  if (outcome !== undefined) {
    return (
      <article aria-label={mail.subject} {...stylex.props(surface.tray)}>
        <div {...stylex.props(surface.block, surface.raised, arrival.rise)}>
          <Receipt
            busy={false}
            heading
            item={item}
            onNext={onNext}
            onUndo={
              outcome.kind === "setAside"
                ? () => {
                    void undo();
                  }
                : undefined
            }
            outcome={outcome}
            problem={undefined}
          />
        </div>
        {outcome.kind === "settled" && text !== reply.text ? (
          <Lesson
            act={act}
            edited={text}
            onPlaybook={onPlaybook}
            reply={reply}
            teammate={teammate}
          />
        ) : null}
      </article>
    );
  }
  return (
    <article aria-label={mail.subject} {...stylex.props(surface.tray)}>
      <div {...stylex.props(surface.block, surface.raised)}>
        <Heading level={2} size="2xs" tabIndex={-1}>
          <WhoLine item={item} />
        </Heading>
        <Reason
          onToggle={() => {
            setReading(!reading);
          }}
          open={reading}
          opener="Original email"
          panel={
            <div {...stylex.props(styles.original)}>
              <p {...stylex.props(prose.text)}>{mail.text}</p>
            </div>
          }
          why={why}
        />
        <div {...stylex.props(layout.stack, surface.inset)}>
          <div {...stylex.props(surface.block, surface.outgoing)}>
            <Envelope
              from={teammate.address}
              knows={mail.address}
              onPeople={setPeople}
              people={people}
            />
            <ReplyField
              cites={reply.cites}
              onSend={() => {
                void approve();
              }}
              onWrite={setText}
              text={text}
            />
          </div>
        </div>
        {standing.length === 0 ? null : (
          <div {...stylex.props(styles.rests, layout.edge)}>
            <Cites cites={standing} />
          </div>
        )}
        <div {...stylex.props(layout.foot)}>
          <Why why={held}>
            <Button
              disabled={held !== undefined}
              focusableWhenDisabled
              onClick={() => {
                void approve();
              }}
              size="sm"
            >
              {rehearsal ? "Approve" : "Approve & send"}
            </Button>
          </Why>
          {rehearsal ? (
            <Text as="span" color="muted" size="sm">
              A test: nothing is sent
            </Text>
          ) : (
            <div {...stylex.props(layout.end)}>
              <Quiet
                onDismiss={() => {
                  away(true);
                }}
                onDone={() => {
                  away(false);
                }}
                onSnooze={(until) => {
                  void setAside({
                    kind: "setAside",
                    state: {
                      status: "snoozed",
                      snoozeUntil: until.toISOString(),
                      updatedAt: now(),
                    },
                  });
                }}
              />
            </div>
          )}
        </div>
      </div>
    </article>
  );
};
