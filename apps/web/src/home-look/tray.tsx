import { CopyButton } from "@grasp-os/ui/components/copy-button";
import * as stylex from "@stylexjs/stylex";

import { EnvelopeStrip } from "./envelope.tsx";
import type { Mail } from "./fixtures.ts";
import { replyOf } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import { Angles, Draft, Incoming, QuietActions, SendButton } from "./parts.tsx";

// Direction 1, the contrast tray: a soft tray that holds two blocks, each
// with a hairline round it. White is what came in; the tinted one is what
// goes out, and all of it is a field. Who it is from and to is one strip on
// top (EnvelopeStrip); the actions stand under both, in the tray itself.

export const TrayMail = ({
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
        <Incoming mail={mail} />
      </div>
      <div {...stylex.props(surface.block, surface.writable, surface.outgoing)}>
        <EnvelopeStrip id={mail.id} look={look} ready={mail.envelope} />
        <div {...stylex.props(layout.angles)}>
          <Angles look={look} mail={mail} />
        </div>
        <Draft look={look} mail={mail} onSend={send} style={layout.words} />
      </div>
      <div {...stylex.props(layout.foot)}>
        <SendButton blocked={reply.blocked} onSend={send} />
        <CopyButton value={reply.text} />
        <div {...stylex.props(layout.end)}>
          <QuietActions onLeave={onLeave} />
        </div>
      </div>
    </>
  );
};
