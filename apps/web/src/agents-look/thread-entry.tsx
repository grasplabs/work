import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from "@grasp-os/ui/components/attachment";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  BrainIcon,
  CalendarIcon,
  ClipboardListIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn, focusRing } from "@grasp-os/ui/lib/styles";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { AnswerLinks } from "../chat/answer-words.tsx";
import { prose, surface } from "../home/home-mail-styles.ts";
import { stepSays } from "./activity.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { look } from "./look-styles.ts";
import { Changes, Cites, TeammateMark } from "./parts.tsx";
import type {
  Can,
  Desk,
  Entry,
  Step,
  Teammate,
  TeammatesPort,
} from "./teammates.ts";

// One entry of a teammate's thread, in Grasp's own chat: the person's words
// in their bubble, the teammate's as an answer with what it rests on, and
// between them the mail that came, what it checked, wrote, learned and
// passed on.

const styles = stylex.create({
  said: { gap: space["3"] },
  file: { alignSelf: "flex-start", maxWidth: "100%" },
  mail: { gap: space["2"], padding: space["4"] },
  mailHead: { justifyContent: "space-between", flexWrap: "wrap" },
  steps: { gap: space["2"] },
  what: { flexShrink: 0 },
  found: { overflowWrap: "anywhere" },
  handoff: {
    display: "inline-flex",
    alignSelf: "flex-start",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    paddingBlock: space["1"],
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.full,
  },
  lesson: { gap: space["2"] },
});

const stepIcons = {
  mail: MailIcon,
  brain: BrainIcon,
  calendar: CalendarIcon,
  playbook: ClipboardListIcon,
} as const;

const Checks = ({ steps, done }: { steps: readonly Step[]; done: boolean }) => (
  <ol
    aria-label="What it checked"
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(look.list, styles.steps)}
  >
    {steps.map(({ id, kind, says }, index) => (
      <li key={id} {...stylex.props(look.row, look.small, look.muted, fadeIn)}>
        <span {...stylex.props(look.quietIcon)}>
          <Icon icon={stepIcons[kind]} />
        </span>
        <span {...stylex.props(look.medium, styles.what)}>
          <Shimmer active={!done && index === steps.length - 1}>
            {stepSays[kind]}
          </Shimmer>
        </span>
        <span {...stylex.props(styles.found)}>{says}</span>
      </li>
    ))}
  </ol>
);

const Came = ({
  entry: { mail, rehearsal },
}: {
  entry: Extract<Entry, { kind: "mail" }>;
}) => {
  const { from, address, subject, text } = mail;
  const who = from === "" ? "A customer" : from;
  return (
    <section
      aria-label={`Email from ${who}`}
      {...stylex.props(look.stack, surface.block, surface.raised, styles.mail)}
    >
      <span {...stylex.props(look.row, look.tiny, look.muted, styles.mailHead)}>
        <span>
          {address === "" || address === from ? who : `${who}, ${address}`}
        </span>
        <span>{rehearsal ? "Test email" : "Email"}</span>
      </span>
      <span {...stylex.props(look.small, look.medium)}>{subject}</span>
      <p {...stylex.props(prose.text)}>{text}</p>
    </section>
  );
};

const Said = ({
  entry: { from, text, cites, file },
  name,
}: {
  entry: Extract<Entry, { kind: "said" }>;
  name: string;
}) =>
  from === "you" ? (
    <Message align="end">
      <MessageContent>
        <Bubble align="end" variant="tinted">
          <BubbleContent>{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  ) : (
    <Message aria-label={name}>
      <MessageContent>
        <div {...stylex.props(look.stack, styles.said)}>
          <AnswerLinks>
            <MessageResponse>{text}</MessageResponse>
          </AnswerLinks>
          {file === undefined ? null : (
            <Attachment style={styles.file}>
              <AttachmentMedia type="application/pdf" />
              <AttachmentContent>
                <AttachmentTitle>{file.name}</AttachmentTitle>
                <AttachmentDescription>{file.about}</AttachmentDescription>
              </AttachmentContent>
            </Attachment>
          )}
          {cites === undefined || cites.length === 0 ? null : (
            <Cites cites={cites} />
          )}
        </div>
      </MessageContent>
    </Message>
  );

const Learned = ({
  entry: { version, changes },
}: {
  entry: Extract<Entry, { kind: "lesson" }>;
}) => (
  <div {...stylex.props(look.stack, styles.lesson)}>
    <span {...stylex.props(look.row, look.small, look.muted)}>
      <span {...stylex.props(look.quietIcon)}>
        <Icon icon={ClipboardListIcon} />
      </span>
      {`Playbook updated, version ${version}`}
    </span>
    {changes.length === 0 ? null : <Changes changes={changes} />}
  </div>
);

export const ThreadEntry = ({
  entry,
  teammate,
  desk,
  teammates,
  can,
  port,
  onOpen,
}: {
  entry: Entry;
  teammate: Teammate;
  desk: Desk;
  teammates: readonly Teammate[];
  can: Can;
  port: TeammatesPort;
  /** To another teammate's thread. */
  onOpen: (teammate: string) => void;
}) => {
  switch (entry.kind) {
    case "said": {
      return <Said entry={entry} name={teammate.name} />;
    }
    case "mail": {
      return <Came entry={entry} />;
    }
    case "checks": {
      return <Checks done={entry.done} steps={entry.steps} />;
    }
    case "proposal": {
      const { proposal } = entry;
      return (
        <ApprovalCard
          can={can}
          desk={desk}
          key={`${proposal.id}-${proposal.revision}`}
          port={port}
          proposal={proposal}
          teammate={teammate}
        />
      );
    }
    case "lesson": {
      return <Learned entry={entry} />;
    }
    case "handoff": {
      const other = teammates.find(({ id }) => id === entry.teammate);
      return other === undefined ? null : (
        <button
          onClick={() => {
            onOpen(other.id);
          }}
          type="button"
          {...stylex.props(
            look.press,
            look.lights,
            look.tiny,
            styles.handoff,
            look.muted,
            focusRing
          )}
        >
          <TeammateMark size="xs" teammate={other} />
          <span>
            {`${entry.way === "to" ? "Handed to" : "From"} ${other.name}: ${entry.what}`}
          </span>
        </button>
      );
    }
    default: {
      return entry satisfies never;
    }
  }
};
