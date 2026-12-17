import type { sendReplySchema } from "@grasp-os/shared/home-preferences";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";

import { useCore } from "../use-core.ts";
import { give } from "./give-core.ts";
import type { MailItem } from "./home-mail-stack.ts";

// A reply on its way. Send holds it for a moment, in which Undo takes it
// back with nothing sent; then it goes to core, once, and can't be taken
// back. Going elsewhere in Grasp sends what is held at once, as the person
// pressed Send; closing the tab asks first, and what is held then stays a
// draft. Pages alone time it: core sends what it is given.

/** How long Send can be undone. */
export const sendGraceMs = 5000;

/** A reply the person sent: for which mail, exactly what core is given, and who gets it, in words. */
export interface SentReply {
  item: MailItem;
  input: z.input<typeof sendReplySchema>;
  to: string;
}

/** Why core refused a reply. */
export interface Refusal {
  reason: string;
  code: string | undefined;
}

/** What is held, how to hold more, and how to take one back. */
export const useSendGrace = (hears: {
  onSent: (reply: SentReply) => void;
  onRefused: (reply: SentReply, refusal: Refusal) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [held, setHeld] = useState<readonly string[]>([]);
  const timers = useRef(new Map<string, { timer: number; reply: SentReply }>());
  const here = useRef(true);
  // An answer comes long after the press: it is heard by the page as it is then.
  const now = useRef(hears);
  useLayoutEffect(() => {
    now.current = hears;
  });
  /** No longer held: what it was, if it was. */
  const release = (id: string): SentReply | undefined => {
    const found = timers.current.get(id);
    if (found === undefined) {
      return undefined;
    }
    window.clearTimeout(found.timer);
    timers.current.delete(id);
    setHeld((was) => was.filter((each) => each !== id));
    return found.reply;
  };
  const send = async (id: string) => {
    const reply = release(id);
    if (reply === undefined) {
      return;
    }
    const given = await give(
      core,
      async (session) => await session.home.sendReply(reply.input)
    );
    if (here.current) {
      if (given.went) {
        now.current.onSent(reply);
      } else {
        now.current.onRefused(reply, given);
      }
    } else if (!given.went) {
      // Home is gone, and what was written with it: only here can it be kept.
      toast.error(given.reason, {
        description: reply.item.title,
        action: {
          label: t`Copy your reply`,
          onAction: async () => {
            await navigator.clipboard.writeText(reply.input.body);
          },
        },
      });
    }
  };
  const sendAll = () => {
    for (const id of timers.current.keys()) {
      void send(id);
    }
  };
  useBlocker({
    shouldBlockFn: ({ current, next }) => {
      // Another card of Home's is no leaving.
      if (current.pathname !== next.pathname) {
        sendAll();
      }
      return false;
    },
    enableBeforeUnload: () => held.length > 0,
  });
  useEffect(() => {
    const waiting = timers.current;
    here.current = true;
    return () => {
      here.current = false;
      for (const { timer } of waiting.values()) {
        window.clearTimeout(timer);
      }
      waiting.clear();
    };
  }, []);
  return {
    /** The mails whose reply can still be taken back. */
    held,
    hold: (reply: SentReply) => {
      const { id } = reply.item;
      release(id);
      timers.current.set(id, {
        reply,
        timer: window.setTimeout(() => {
          void send(id);
        }, sendGraceMs),
      });
      setHeld((was) => [...was, id]);
    },
    /** Takes a reply back; false once it went to core. */
    takeBack: (id: string): boolean => release(id) !== undefined,
  };
};
