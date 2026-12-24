import type { ChatStart } from "@grasp-os/shared/chat";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import { toast } from "@grasp-os/ui/components/toast";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLocation, useNavigate } from "@tanstack/react-router";

import type { Session } from "../core.ts";
import { nullIfRefused } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { chatLink } from "./chat-link.ts";
import { startedWith, starting } from "./chat-starts.ts";
import type { ChatView } from "./follow-chat.ts";
import { useReadOf } from "./read-of.ts";

// The Soul a chat is with, for good (`ChatBinding.about`), and the way into
// a chat with one: the last the person had with it, or a new one, which its
// first question makes (chat-starts.ts). The way there says whom it is with,
// so the chat is that Soul's from the start, before core has said so.

declare module "@tanstack/react-router" {
  interface HistoryState {
    chatWith?: { chatId: string; soul: Soul };
  }
}

const styles = stylex.create({
  tint: (colour: string) => ({
    "--damsko-bubble-tinted": `color-mix(in srgb, ${colour} 16%, ${colors.background})`,
  }),
});

/** What the person says to a Soul stands on a wash of that Soul's own colour. */
export const soulTint = (soul: Soul | undefined) =>
  soul === undefined ? undefined : styles.tint(designOf(soul).colours[2]);

/** The ID of the Soul a chat is with, as core says it, or as the tab starts it. */
export const soulIn = (
  { binding }: Pick<ChatView, "binding">,
  start: ChatStart | undefined
): string | undefined => {
  const about = binding === undefined ? start?.about : binding.about;
  return about?.kind === "teammate" ? about.id : undefined;
};

const readSoul = async (session: Session, id: string): Promise<Soul | null> => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  return await nullIfRefused(
    session.teammates.get({ teammateId: teammateIdSchema.parse(id) })
  );
};

/** Whom the way to chat `chatId`'s page said it is with. */
export const useSentTo = (chatId: string | undefined): Soul | undefined => {
  const sent = useLocation({ select: ({ state }) => state.chatWith });
  return sent?.chatId === chatId ? sent?.soul : undefined;
};

/** Soul `id`, whom chat `chatId` is with; none for a chat with none, or one gone. */
export const useChatSoul = (
  chatId: string | undefined,
  { loaded }: Pick<ChatView, "loaded">,
  id: string | undefined
): Soul | undefined => {
  const read = useReadOf(id, readSoul);
  const sent = useSentTo(chatId);
  return read ?? (loaded && id !== sent?.teammateId ? undefined : sent);
};

/** Opens a chat with `soul`: the last one, or where there is none, or `fresh`, a new one. */
export const useChatWith = () => {
  const navigate = useNavigate();
  const { busy, run } = useCoreAction();
  const chatWith = async (soul: Soul, fresh = false): Promise<void> => {
    const about = { kind: "teammate", id: soul.teammateId } as const;
    let chatId = startedWith(about.id);
    if (chatId === undefined && !fresh) {
      const chats = await run(
        async (session) => await session.chats.listForSubject(about),
        (reason) => {
          toast.error(reason);
        },
        { repeatable: true }
      );
      if (chats === undefined) {
        return;
      }
      chatId = chats[0]?.id;
    }
    if (chatId === undefined) {
      chatId = crypto.randomUUID();
      starting(chatId, { key: crypto.randomUUID(), title: soul.name, about });
    }
    await navigate({
      ...chatLink(chatId),
      state: { chatWith: { chatId, soul } },
    });
  };
  return { busy, chatWith };
};
