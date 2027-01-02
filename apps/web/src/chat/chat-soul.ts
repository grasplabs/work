import { errorCodeOf } from "@grasp-os/shared/errors";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { HeadDesign, Look } from "@grasp-os/souls/design";
import { bubbleRoom } from "@grasp-os/ui/components/bubble.stylex";
import { toast } from "@grasp-os/ui/components/toast";
import { colors, shadow } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { useReadAgain } from "../teammates/sync.ts";
import { chatLink } from "./chat-link.ts";
import { ownSide } from "./chat-soul.stylex.ts";
import { startedWith, starting, useStart } from "./chat-starts.ts";
import { usePending } from "./composer/pending-question.ts";
import type { ChatView } from "./follow-chat.ts";

// The Soul a chat is with, for good (`ChatBinding.about`), and the way into
// a chat with one: the last the person had with it, or a new one, which its
// first question makes (chat-starts.ts). The way there says whom it is with,
// so the chat is that Soul's from the start, before core has said so.

declare module "@tanstack/react-router" {
  interface HistoryState {
    chatWith?: { chatId: string; soul: Soul };
  }
}

/** A fine light along Send's top, and its lift off the page. */
const edge = "inset 0 1px 0.5px oklch(1 0 none / 0.25)";

const styles = stylex.create({
  tint: (deep: string) => ({
    [bubbleRoom.block]: "0.375rem",
    [bubbleRoom.inline]: "0.75rem",
    "--damsko-bubble-tinted": "var(--soul-wash)",
    "--soul-wash": `light-dark(color-mix(in srgb, ${deep} 14%, ${colors.background}), color-mix(in srgb, ${deep} 36%, ${colors.background}))`,
    [ownSide.fill]: deep,
    [ownSide.hover]: `oklch(from ${deep} calc(l + 0.05) c h)`,
    [ownSide.press]: `oklch(from ${deep} calc(l - 0.05) c h)`,
    [ownSide.ink]: "white",
    [ownSide.off]: `oklch(from ${deep} l c h / 0.5)`,
    [ownSide.offInk]: "oklch(1 0 none / 0.72)",
    [ownSide.light]: "none",
    [ownSide.lightHover]: "none",
    [ownSide.lightPress]: "none",
    [ownSide.edge]: `${edge}, ${shadow.buttonShadowActive}`,
    [ownSide.edgeHover]: `${edge}, ${shadow.buttonShadowHover}`,
    [ownSide.edgePress]: edge,
    [ownSide.quietInk]: `light-dark(${deep}, oklch(from ${deep} 0.82 calc(c * 0.7) h))`,
    [ownSide.pill]: `light-dark(oklch(from ${deep} 0.935 calc(c * 0.38) h), var(--soul-wash))`,
    [ownSide.pillHover]: `light-dark(oklch(from ${deep} 0.905 calc(c * 0.5) h), color-mix(in srgb, ${deep} 46%, ${colors.background}))`,
    [ownSide.pillInk]: `light-dark(oklch(from ${deep} 0.34 calc(c * 0.75) h), oklch(from ${deep} 0.94 calc(c * 0.25) h))`,
  }),
  // What the person says: their bubble's fill, also where a reaction cuts its
  // corner, and its words.
  own: {
    "--damsko-bubble-tinted": ownSide.fill,
    "--damsko-primary": ownSide.fill,
    "--damsko-primary-foreground": ownSide.ink,
  },
  // On a fill the page's quiet ink, the green a skill is named in and the
  // focus ring can vanish: all are the bubble's own there, and whole, as some
  // fills leave no room for a quieter one.
  inOwn: {
    "--damsko-bubble-tinted": "var(--soul-wash)",
    "--damsko-muted-foreground": "currentColor",
    "--damsko-pine": "currentColor",
    "--damsko-ring": "currentColor",
    display: "contents",
  },
  grey: {
    "--damsko-bubble-tinted": `color-mix(in srgb, ${colors.foreground} 6%, ${colors.background})`,
  },
  inGrey: {
    // Until the colour is known, a stronger grey than the bubble's.
    "--damsko-bubble-tinted": `var(--soul-wash, color-mix(in srgb, ${colors.foreground} 16%, ${colors.background}))`,
    display: "contents",
  },
});

/** Around what a Soul says, whose bubble is grey: its colour is for what the person says to it. */
export const soulSays = styles.grey;
/** Around the words in that bubble: what is picked there has the Soul's colour. */
export const inSoulSays = styles.inGrey;

/** Around what the person says, in the Soul's deep colour; and around the words in that bubble. */
export const youSay = styles.own;
export const inYouSay = styles.inOwn;

/** In a chat with a Soul, what the person says and Send have its deep colour, the pill with its name a soft tone of that, and every bubble is a tight one. */
export const tintOf = ({ deep }: Pick<HeadDesign, "deep">) => styles.tint(deep);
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
  // Core has a chat before its first question says whom it is with, and says
  // until then that it is about nothing.
  const about = binding?.about ?? start?.about ?? asked?.told.about;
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
    if (refusals.has(errorCodeOf(error) ?? "")) {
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
 * Opens a chat with `soul`: the last one the person asked in, never one only
 * their routine did; or where there is none, or `fresh`, a new one, which is
 * the one the tab is still starting, if it is. With `replace` the page it is
 * opened from isn't gone back to. None opens over another page the person
 * went to meanwhile, nor over the one they asked last.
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
          async (session) =>
            await session.chats.listForSubject(about, { asked: true }),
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

/** What a press on a Soul in a list does: its chat; nothing of its own where it can't be asked anything. */
export const useOpensChat = () => {
  const { chatWith } = useChatWith();
  return (soul: Soul): (() => void) | undefined =>
    canBeAsked(soul)
      ? () => {
          void chatWith(soul);
        }
      : undefined;
};
