import type { Public as Soul } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { HeadDesign, Look } from "@grasp-os/souls/design";
import { toast } from "@grasp-os/ui/components/toast";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { connectionStore } from "../connection-store.ts";
import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { codeOf } from "../error-words.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useReadAgain } from "../teammates/sync.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { chatLink } from "./chat-link.ts";
import { startedWith, starting, useStart } from "./chat-starts.ts";
import type { ChatView } from "./follow-chat.ts";
import { usePending } from "./pending-question.ts";

// The Soul a chat is with, for good (`ChatBinding.about`), and the way into
// a chat with one: the last the person had with it, or a new one, which its
// first question makes (chat-starts.ts). The way there says whom it is with,
// so the chat is that Soul's from the start, before core has said so.

/** What was said while a Soul was made, before anything is asked in its chat (made-talk.tsx). */
export interface Said {
  by: "soul" | "stephen" | "you";
  words: string;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    chatWith?: { chatId: string; soul: Soul };
  }
}

/**
 * What was said while the Soul of a chat was made, by that chat's ID: in this
 * tab's memory alone, never along in the browser's history, which outlives a
 * sign-out.
 */
const saidBefore = connectionStore<ReadonlyMap<string, readonly Said[]>>(
  new Map()
);

/** Keeps what was `said` as its Soul was made for chat `chatId`, to stand there before its first question. */
export const keepSaid = (
  core: CoreConnection,
  chatId: string,
  said: readonly Said[]
): void => {
  saidBefore.change(core, (was) => new Map(was).set(chatId, said));
};

const styles = stylex.create({
  tint: (colour: string) => ({
    "--damsko-bubble-tinted": `color-mix(in srgb, ${colour} 16%, ${colors.background})`,
  }),
});

/** What a Soul says stands on a wash of its own colour. */
export const tintOf = ({ colours }: Pick<HeadDesign, "colours">) =>
  styles.tint(colours[2]);
export const soulTint = (soul: Look | undefined) =>
  soul === undefined ? undefined : tintOf(designOf(soul));

/**
 * The ID of the Soul chat `chatId` is with, as core says it; before core has,
 * as the tab starts the chat with, or told core in its first question.
 */
export const useSoulIn = (
  chatId: string | undefined,
  { binding }: Pick<ChatView, "binding">
): string | undefined => {
  const start = useStart(chatId);
  const asked = usePending(chatId);
  const about =
    binding === undefined ? (start?.about ?? asked?.told.about) : binding.about;
  return about?.kind === "teammate" ? about.id : undefined;
};

/** Why core says no to who asks, whichever Soul it is. */
const refusals = new Set(["role.forbidden", "teammate.forbidden"]);

const readSoul = async (
  session: Session,
  id: string
): Promise<Soul | "refused" | null> => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const { success, data: teammateId } = teammateIdSchema.safeParse(id);
  if (!success) {
    return null;
  }
  try {
    return await session.teammates.get({ teammateId });
  } catch (error) {
    if (refusals.has(codeOf(error) ?? "")) {
      return "refused";
    }
    throw error;
  }
};

/**
 * Soul `id` as core has it now: null once it is gone, or not the person's to
 * see any more; "refused" where they may see none; undefined where core
 * couldn't say.
 */
export const soulNow = async (
  core: CoreConnection,
  id: string,
  signal: AbortSignal
): Promise<Soul | "refused" | null | undefined> => {
  const answer = await loadFromCore(
    core,
    async (session) => await readSoul(session, id),
    signal
  );
  if (answer.state === "ready") {
    return answer.data;
  }
  return answer.state === "missing" ? null : undefined;
};

/** Whom the way to chat `chatId`'s page said it is with. */
export const useSentTo = (chatId: string | undefined): Soul | undefined => {
  const sent = useLocation({ select: ({ state }) => state.chatWith });
  return sent?.chatId === chatId ? sent?.soul : undefined;
};

/** What was said in chat `chatId` as its Soul was made, where somebody comes from there. */
export const useSaidBefore = (
  chatId: string | undefined
): readonly Said[] | undefined =>
  saidBefore.usePart((kept) =>
    chatId === undefined ? undefined : kept.get(chatId)
  );

/** Soul `id`, whom chat `chatId` is with, as it is now; none for a chat with none, or one gone. */
export const useChatSoul = (
  chatId: string | undefined,
  { loaded }: Pick<ChatView, "loaded">,
  id: string | undefined
): Soul | undefined => {
  const core = useCore();
  const sent = useSentTo(chatId);
  /** What core last said of it: null once it is gone. */
  const [read, setRead] = useState<{ id: string; soul: Soul | null }>();
  useReadAgain(
    async (signal) => {
      if (id === undefined) {
        return;
      }
      const soul = await soulNow(core, id, signal);
      // Where core couldn't say, what was read stays.
      if (!signal.aborted && soul !== undefined) {
        setRead({ id, soul: soul === "refused" ? null : soul });
      }
    },
    { onReturn: true },
    id
  );
  if (read !== undefined && read.id === id) {
    return read.soul ?? undefined;
  }
  return loaded && id !== sent?.teammateId ? undefined : sent;
};

/** The page of chat `chatId` with `soul`, for a Link or a navigation: the chat is that Soul's from the start. */
export const soulChatLink = (chatId: string, soul: Soul) => ({
  ...chatLink(chatId),
  state: { chatWith: { chatId, soul } },
});

/** Whether anyone can ask `soul` anything: it is awake, and somebody's. */
export const canBeAsked = ({
  state,
  ownerId,
}: Pick<Soul, "ownerId" | "state">): boolean =>
  state === "active" && ownerId !== null;

/**
 * Opens a chat with `soul`: the last one, or where there is none, or `fresh`,
 * a new one, which is the one the tab is still starting, if it is. With
 * `replace` the page it is opened from isn't gone back to. None opens over
 * another page the person went to meanwhile, nor over the one they asked last.
 */
export const useChatWith = () => {
  const navigate = useNavigate();
  const router = useRouter();
  const { busy, run } = useCoreAction();
  const asked = useRef<Soul>(undefined);
  const chatWith = async (
    soul: Soul,
    { fresh = false, replace = false } = {}
  ): Promise<void> => {
    const about = { kind: "teammate", id: soul.teammateId } as const;
    const { href } = router.state.location;
    asked.current = soul;
    const had = fresh
      ? []
      : await run(
          async (session) => await session.chats.listForSubject(about),
          (reason) => {
            toast.error(reason);
          },
          { repeatable: true }
        );
    if (
      had === undefined ||
      asked.current !== soul ||
      router.state.location.href !== href
    ) {
      return;
    }
    let chatId = had[0]?.id ?? startedWith(about.id);
    if (chatId === undefined) {
      chatId = crypto.randomUUID();
      starting(chatId, { key: crypto.randomUUID(), title: soul.name, about });
    }
    await navigate({ ...soulChatLink(chatId, soul), replace });
  };
  return { busy, chatWith };
};
