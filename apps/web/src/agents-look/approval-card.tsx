import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { ArchiveIcon, CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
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
import { Changes, Cites } from "./parts.tsx";
import { ReplyField } from "./reply-field.tsx";
import type { Draft, Outcome, Teammate } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";
import { lessonsOf, runsOf } from "./writing.ts";

// What a teammate wrote, in the thread, on Home's contrast tray: who it is
// for, the reply itself, open to write in, and what it rests on. A yes
// sends it as it stands. Once a sentence was changed, the person can have
// it always done so, and sees the line their playbook gets before they
// say yes. Settled, it is one quiet line.

const styles = stylex.create({
  head: { paddingBlock: space["3"] },
  names: { gap: "0.125rem" },
  original: { paddingBlockEnd: space["3"] },
  letter: { paddingBlockStart: space["2"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
  lesson: { gap: space["2"], paddingBlock: space["3"] },
  foot: { flexWrap: "wrap" },
  aside: { marginInlineStart: "auto" },
  settled: {
    paddingBlock: space["3"],
    paddingInline: space["4"],
    gap: space["3"],
  },
  sent: { paddingBlockEnd: space["3"], paddingInline: space["4"] },
});

const settledSays = (
  { to, rehearsal }: Draft,
  outcome: Outcome
): { title: string; about: string } => {
  const name = firstNameOf(to.name);
  if (outcome.kind === "aside") {
    return { title: "Set aside", about: `Nothing went to ${name}` };
  }
  if (rehearsal) {
    return { title: "Approved", about: "A test: nothing was sent" };
  }
  if (outcome.by === "itself") {
    return { title: `Sent to ${name}`, about: "By itself, as you allow it to" };
  }
  return {
    title: `Sent to ${name}`,
    about: outcome.clean ? "As it was written" : "With your changes",
  };
};

const Settled = ({
  draft,
  outcome,
  onUndo,
}: {
  draft: Draft;
  outcome: Outcome;
  /** Puts it back; none for a teammate that isn't the person's. */
  onUndo: (() => void) | undefined;
}) => {
  const { title, about } = settledSays(draft, outcome);
  return (
    <article
      aria-label={`${title}: ${draft.subject}`}
      {...stylex.props(surface.tray)}
    >
      <div {...stylex.props(surface.block, surface.raised, arrival.rise)}>
        <div {...stylex.props(look.row, styles.settled)}>
          {outcome.kind === "sent" ? (
            <CompletionCheckmark scale="md" />
          ) : (
            <span {...stylex.props(look.quietIcon)}>
              <Icon icon={ArchiveIcon} />
            </span>
          )}
          <span {...stylex.props(look.stack, look.grow, styles.names)}>
            <span {...stylex.props(look.small, look.medium)}>{title}</span>
            <span {...stylex.props(look.tiny, look.muted)}>{about}</span>
          </span>
          {outcome.kind === "aside" && onUndo !== undefined ? (
            <Button onClick={onUndo} size="xs" variant="ghost">
              Undo
            </Button>
          ) : null}
        </div>
        {outcome.kind === "sent" ? (
          <div {...stylex.props(styles.sent)}>
            <Collapsible fitContent variant="plain">
              <CollapsibleTrigger weight="normal">
                Read what was written
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p {...stylex.props(prose.text)}>{outcome.text}</p>
              </CollapsibleContent>
            </Collapsible>
          </div>
        ) : null}
      </div>
    </article>
  );
};

/** Why the reply can't go out as it is; undefined once it can. */
const heldBy = (
  text: string,
  paused: boolean,
  own: boolean
): string | undefined => {
  if (!own) {
    return "Only the person it works for can say yes.";
  }
  if (paused) {
    return "It is asleep. Wake it up to send this.";
  }
  return text.trim() === "" ? "Write the reply first." : undefined;
};

/** Who it goes to, what about, and that it waits. */
const Head = ({ draft: { to, subject, rehearsal } }: { draft: Draft }) => (
  <div {...stylex.props(layout.row, layout.edge, styles.head)}>
    <Avatar decorative name={to.name} size="sm">
      <AvatarFallback />
    </Avatar>
    <div {...stylex.props(look.stack, look.grow, styles.names)}>
      <Heading level={3} size="2xs">
        {to.name}
      </Heading>
      <span {...stylex.props(look.line, look.tiny, look.muted)}>{subject}</span>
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

const Waiting = ({
  draft,
  teammate: { id: teammate, playbook, mood },
  own,
  act,
}: {
  draft: Draft;
  teammate: Teammate;
  own: boolean;
  act: Act;
}) => {
  const { id, digest, mail, reply, rehearsal } = draft;
  const [text, setText] = useState(reply.text);
  const [always, setAlways] = useState(false);
  const held = heldBy(text, mood === "paused", own);
  const changes = lessonsOf(reply, text, playbook);
  const changed = changes.length > 0;
  const standing = runsOf(text, reply.cites).flatMap(({ cite }) => cite ?? []);
  const verdict = { teammate, draft: id, digest };
  const approve = () => {
    if (held === undefined) {
      void act(async (port) => {
        await port.approve({
          ...verdict,
          text,
          ...(changed && always
            ? { lesson: { version: playbook.version, changes } }
            : {}),
        });
      });
    }
  };
  return (
    <article
      aria-label={`Reply to ${draft.to.name}`}
      {...stylex.props(surface.tray)}
    >
      <div {...stylex.props(surface.block, surface.raised)}>
        <Head draft={draft} />
        {/* A test's email stands right over it already. */}
        {mail === undefined || rehearsal ? null : <Original text={mail.text} />}
        <div {...stylex.props(layout.stack, surface.inset)}>
          <div {...stylex.props(surface.block, surface.outgoing)}>
            <ReplyField
              cites={reply.cites}
              onSend={approve}
              onWrite={setText}
              text={text}
            />
          </div>
        </div>
        {standing.length === 0 ? null : (
          <div {...stylex.props(layout.edge, styles.rests)}>
            <Cites cites={standing} />
          </div>
        )}
        {changed && always ? (
          <div
            {...stylex.props(look.stack, layout.edge, styles.lesson, fadeIn)}
          >
            <Text as="span" color="muted" size="xs">
              {`Goes into “${playbook.name}”`}
            </Text>
            <Changes changes={changes} />
          </div>
        ) : null}
        <div {...stylex.props(layout.foot, styles.foot)}>
          <Why why={held}>
            <Button
              disabled={held !== undefined}
              focusableWhenDisabled
              onClick={approve}
              size="sm"
            >
              {rehearsal ? "Approve" : "Approve & send"}
            </Button>
          </Why>
          {changed && own ? (
            <Toggle
              onPressedChange={setAlways}
              pressed={always}
              size="sm"
              variant="outline"
            >
              {always ? <Icon icon={CheckIcon} /> : null}
              Always do it this way
            </Toggle>
          ) : null}
          {own ? (
            <Button
              onClick={() => {
                void act(async (port) => {
                  await port.setAside(verdict);
                });
              }}
              size="sm"
              style={styles.aside}
              variant="ghost"
            >
              Not now
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
};

export const ApprovalCard = ({
  draft,
  outcome,
  teammate,
  own,
  act,
}: {
  draft: Draft;
  outcome: Outcome | undefined;
  teammate: Teammate;
  /** It works for whoever is looking, so they decide. */
  own: boolean;
  act: Act;
}) =>
  outcome === undefined ? (
    <Waiting
      act={act}
      draft={draft}
      key={draft.digest}
      own={own}
      teammate={teammate}
    />
  ) : (
    <Settled
      draft={draft}
      onUndo={
        own
          ? () => {
              void act(async (port) => {
                await port.reopen({
                  teammate: teammate.id,
                  draft: draft.id,
                  digest: draft.digest,
                });
              });
            }
          : undefined
      }
      outcome={outcome}
    />
  );
