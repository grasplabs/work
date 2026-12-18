import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from "@grasp-os/ui/components/attachment";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  BrainIcon,
  CalendarIcon,
  ClipboardListIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn, focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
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

import { prose, surface } from "../home/home-mail-styles.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { look } from "./look-styles.ts";
import { Changes, Cites } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type { Entry, Mail, Step, Teammate } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// One entry of a thread: what either said as a bubble, and between them
// what the teammate looked at, wrote, learned and passed on.

// Three dots that breathe one after another while it writes. An
// indicator, not an answer of the interface: still under reduced motion.
const breathe = stylex.keyframes({
  "0%, 60%, 100%": { opacity: 0.35 },
  "30%": { opacity: 1 },
});

const styles = stylex.create({
  bubble: {
    boxSizing: "border-box",
    width: "fit-content",
    maxWidth: "min(34rem, 86%)",
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius["2xl"],
  },
  // Each has a small corner where it is said from.
  theirs: {
    alignSelf: "flex-start",
    color: colors.foreground,
    // A clear step over the page, by day and by night.
    backgroundColor: `light-dark(color-mix(in oklab, ${colors.foreground} 6%, ${colors.background}), color-mix(in oklab, ${colors.foreground} 11%, ${colors.background}))`,
    borderEndStartRadius: radius.base,
  },
  yours: {
    alignSelf: "flex-end",
    color: colors.background,
    backgroundColor: colors.foreground,
    borderEndEndRadius: radius.base,
  },
  said: { gap: space["2"] },
  file: { alignSelf: "flex-start", maxWidth: "100%" },
  letter: {
    alignSelf: "flex-end",
    boxSizing: "border-box",
    maxWidth: "min(34rem, 92%)",
    gap: space["2"],
    padding: space["4"],
  },
  steps: { gap: space["2"], paddingInline: space["1"] },
  handoff: {
    display: "inline-flex",
    alignSelf: "center",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    paddingBlock: space["1"],
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["3"],
    borderRadius: radius.full,
  },
  lesson: { gap: space["2"] },
  typing: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    height: font.textBaseLine,
  },
  typingDot: {
    width: "0.375rem",
    height: "0.375rem",
    borderRadius: radius.circle,
    backgroundColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "1.2s",
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  second: { animationDelay: "160ms" },
  third: { animationDelay: "320ms" },
});

const stepIcons = {
  mail: MailIcon,
  brain: BrainIcon,
  calendar: CalendarIcon,
  playbook: ClipboardListIcon,
} as const;

const Steps = ({ steps, done }: { steps: readonly Step[]; done: boolean }) => (
  <ol aria-label="What it looked at" {...stylex.props(look.list, styles.steps)}>
    {steps.map(({ id, kind, says }, index) => (
      <li key={id} {...stylex.props(look.row, look.small, look.muted, fadeIn)}>
        <span {...stylex.props(look.quietIcon)}>
          <Icon icon={stepIcons[kind]} />
        </span>
        <Shimmer active={!done && index === steps.length - 1}>{says}</Shimmer>
      </li>
    ))}
  </ol>
);

const Letter = ({ mail: { from, subject, text } }: { mail: Mail }) => (
  <div
    {...stylex.props(look.stack, surface.block, surface.raised, styles.letter)}
  >
    <span {...stylex.props(look.tiny, look.muted)}>
      {from === "" ? "Test email" : `Test email from ${from}`}
    </span>
    <span {...stylex.props(look.small, look.medium)}>{subject}</span>
    <p {...stylex.props(prose.text)}>{text}</p>
  </div>
);

const Said = ({
  entry: { from, text, cites, file },
}: {
  entry: Extract<Entry, { kind: "said" }>;
}) => (
  <div {...stylex.props(look.stack, styles.said)}>
    <p
      {...stylex.props(
        prose.text,
        styles.bubble,
        from === "you" ? styles.yours : styles.theirs
      )}
    >
      {text}
    </p>
    {file === undefined ? null : (
      <Attachment style={styles.file}>
        <AttachmentMedia type="application/pdf" />
        <AttachmentContent>
          <AttachmentTitle>{file.name}</AttachmentTitle>
          <AttachmentDescription>{file.about}</AttachmentDescription>
        </AttachmentContent>
      </Attachment>
    )}
    {cites === undefined || cites.length === 0 ? null : <Cites cites={cites} />}
  </div>
);

/** It is writing. */
export const Typing = ({ name }: { name: string }) => (
  <div {...stylex.props(styles.bubble, styles.theirs, fadeIn)}>
    <span {...stylex.props(visuallyHidden)}>{`${name} is writing`}</span>
    <span aria-hidden="true" {...stylex.props(styles.typing)}>
      <span {...stylex.props(styles.typingDot)} />
      <span {...stylex.props(styles.typingDot, styles.second)} />
      <span {...stylex.props(styles.typingDot, styles.third)} />
    </span>
  </div>
);

export const ThreadEntry = ({
  entry,
  teammate,
  teammates,
  own,
  act,
  onOpen,
}: {
  entry: Entry;
  teammate: Teammate;
  teammates: readonly Teammate[];
  own: boolean;
  act: Act;
  /** To another teammate's thread. */
  onOpen: (teammate: string) => void;
}) => {
  switch (entry.kind) {
    case "said": {
      return <Said entry={entry} />;
    }
    case "mail": {
      return <Letter mail={entry.mail} />;
    }
    case "steps": {
      return <Steps done={entry.done} steps={entry.steps} />;
    }
    case "approval": {
      return (
        <ApprovalCard
          act={act}
          draft={entry.draft}
          outcome={entry.outcome}
          own={own}
          teammate={teammate}
        />
      );
    }
    case "lesson": {
      return (
        <div {...stylex.props(look.stack, styles.lesson)}>
          <span {...stylex.props(look.row, look.small, look.muted)}>
            <span {...stylex.props(look.quietIcon)}>
              <Icon icon={ClipboardListIcon} />
            </span>
            {`Playbook updated · version ${entry.version}`}
          </span>
          <Changes changes={entry.changes} />
        </div>
      );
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
          <TeammateAvatar look={other.look} mood={other.mood} size="xs" />
          <span>
            {`${entry.way === "to" ? "Handed to" : "From"} ${other.name} · ${entry.what}`}
          </span>
        </button>
      );
    }
    default: {
      return entry satisfies never;
    }
  }
};
