import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import * as stylex from "@stylexjs/stylex";

import { EnvelopeGrid } from "./envelope.tsx";
import type { Mail } from "./fixtures.ts";
import { replyOf } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import { Angles, Draft, Original, QuietActions, SendButton } from "./parts.tsx";

// Direction 4, the elevated composer: one sheet where the mail that came in
// is set back, whole and ready to read, and the reply stands forward as the
// one place to type. What is done to the mail (snooze, dismiss, done) stands
// with the mail; what is done with the reply stands with the reply. Every
// line of the envelope is at hand (EnvelopeGrid): nothing here opens.

export const ComposerMail = ({
  look,
  mail,
  onLeave,
}: {
  look: Look;
  mail: Mail;
  onLeave: (outcome: Outcome) => void;
}) => {
  const reply = replyOf(look, mail);
  const send = () => {
    if (reply.blocked === undefined) {
      onLeave({ kind: "sent" });
    }
  };
  return (
    <>
      <div {...stylex.props(surface.block, surface.padded, surface.recessed)}>
        <div {...stylex.props(layout.row)}>
          <Avatar decorative name={mail.from} size="sm">
            <AvatarFallback />
          </Avatar>
          <Text
            as="span"
            color="muted"
            size="sm"
            style={[layout.grow, layout.inline]}
            truncate
          >
            <span {...stylex.props(layout.strong)}>{mail.from}</span>
            {` · ${mail.company} · ${mail.time}`}
          </Text>
          <div {...stylex.props(layout.end)}>
            <QuietActions onLeave={onLeave} />
          </div>
        </div>
        <div>
          <Heading level={2} size="xs">
            {mail.subject}
          </Heading>
          <Text color="muted" size="sm">
            {mail.why}
          </Text>
        </div>
        <div {...stylex.props(layout.ruled, layout.message)}>
          <Original mail={mail} />
        </div>
      </div>
      <div
        {...stylex.props(
          surface.block,
          surface.writable,
          surface.raised,
          surface.lifted
        )}
      >
        <EnvelopeGrid id={mail.id} look={look} ready={mail.envelope} />
        <div {...stylex.props(layout.angles)}>
          <Angles look={look} mail={mail} />
        </div>
        <Draft look={look} mail={mail} onSend={send} style={layout.words} />
        <div {...stylex.props(layout.foot, layout.inner)}>
          <SendButton blocked={reply.blocked} onSend={send} />
          <CopyButton value={reply.text} />
        </div>
      </div>
    </>
  );
};
