import { CopyButton } from "@grasp-os/ui/components/copy-button";
import * as stylex from "@stylexjs/stylex";

import { EnvelopeRows } from "./envelope.tsx";
import type { Mail } from "./fixtures.ts";
import { replyOf } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import { Angles, Draft, Incoming, QuietActions, SendButton } from "./parts.tsx";

// Direction 2, the split envelope: two cards on the page itself, with room
// between them and nothing round them. What came in is compact, its message
// a press away. What goes out is a letter with its envelope on top, in
// labelled rows (EnvelopeRows), and its own foot under a hairline.

export const SplitMail = ({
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
      <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
        <Incoming compact mail={mail} />
      </div>
      <div
        {...stylex.props(
          surface.block,
          surface.writable,
          surface.raised,
          surface.lifted
        )}
      >
        <EnvelopeRows id={mail.id} look={look} ready={mail.envelope} />
        <div {...stylex.props(layout.angles)}>
          <Angles look={look} mail={mail} />
        </div>
        <Draft look={look} mail={mail} onSend={send} style={layout.words} />
        <div {...stylex.props(layout.foot, layout.inner, layout.ruled)}>
          <SendButton blocked={reply.blocked} onSend={send} />
          <CopyButton value={reply.text} />
          <div {...stylex.props(layout.end)}>
            <QuietActions onLeave={onLeave} />
          </div>
        </div>
      </div>
    </>
  );
};
