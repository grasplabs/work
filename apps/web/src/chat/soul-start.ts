import {
  playbookFirstChat,
  playbookRequests,
} from "@grasp-os/shared/playbook-parts";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";
import { useMatch } from "@tanstack/react-router";

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { openingOf } from "../teammates/soul-does.ts";

// What a Soul's chat opens with: what this one is for, as its own playbook has
// it. Only who may read the playbook is
// told anything of it; anybody else reads the role, which all may see. One with
// no set work yet asks its own person what to help with (first-question-card.tsx).

/** What it says of its work; no `job` where nothing is known to say. */
interface SoulStart {
  job: string | null;
}

const unknown: SoulStart = { job: null };

/** What `playbook` has its first chat open with; without that, what it says of its Soul's job, in one sentence, which it opens with, or its `role` where it doesn't. A playbook that names no requests can open with any rule. */
const startFrom = (playbook: string, role: string): SoulStart => {
  const first = playbookFirstChat(playbook);
  if (first !== undefined) {
    return { job: first.says };
  }
  if (playbookRequests(playbook).length === 0) {
    return unknown;
  }
  const [opening] = new Intl.Segmenter(undefined, {
    granularity: "sentence",
  }).segment(openingOf(playbook) ?? role);
  return { job: opening?.segment.trim() ?? role };
};

const reads = new Map<string, FrameRead<Loaded<SoulStart>>>();

/** How Soul `teammateId` starts, kept, so that a chat opened again shows it at once. One read a Soul, as `useFrameRead` follows the one it is given. */
export const soulStart = (
  teammateId: Soul["teammateId"]
): FrameRead<Loaded<SoulStart>> => {
  let read = reads.get(teammateId);
  if (read === undefined) {
    read = {
      name: `soul-start ${teammateId}`,
      read: async (core) =>
        await loadFromCore(core, async ({ teammates }) => {
          const { generation, rights, role } = await teammates.get({
            teammateId,
          });
          if (!rights.includes("playbook")) {
            return role === "" ? unknown : { job: role };
          }
          const { items } = await teammates.playbook({
            teammateId,
            generation,
            limit: 1,
          });
          return startFrom(items[0]?.body ?? "", role);
        }),
    };
    reads.set(teammateId, read);
  }
  return read;
};

/** What `read` says, with nothing known where core couldn't say; undefined until it answered. */
export const startIn = (
  read: Loaded<SoulStart> | undefined
): SoulStart | undefined =>
  read === undefined || read.state === "ready" ? read?.data : unknown;

export const useSoulStart = ({
  teammateId,
}: Pick<Soul, "teammateId">): SoulStart | undefined => {
  const { value, failed } = useFrameRead(soulStart(teammateId));
  return startIn(value) ?? (failed ? unknown : undefined);
};

/**
 * How a sentence opens that somebody says of themselves, in each language a
 * playbook is written in. Spanish leaves out its "yo", so there the usual
 * verbs tell. The French isn't the Dutch "je", whose verb ends in a "t": "Je
 * houdt de facturen bij."
 */
const ofItself = [
  /^I(?:[’'](?:m|ll|ve))?\s/u,
  /^ik\s/iu,
  /^ich\s/iu,
  /^(?:je\s\S+[esx]\s|j[’'])/iu,
  /^(?:yo|me|te|respondo|contesto|atiendo|ayudo|escribo|redacto|preparo)\s/iu,
];

/** Who is signed in; nobody outside the app's own pages. */
const useReader = () =>
  useMatch({ from: "/_shell", shouldThrow: false })?.context.identity;

/** Whether `soul` has no set work yet, and is the reader's own: it asks them what to help with. */
export const useAsksFirst = (
  soul: Pick<Soul, "ownerId" | "role"> | undefined
): boolean => {
  const you = useReader()?.userId;
  return soul?.role === "" && soul.ownerId === you;
};

/** What it asks them. */
export const useFirstQuestion = (): string => {
  const { t } = useLingui();
  return t`What would you like me to help with most?`;
};

/** How one that asks them first says hello: by their first name. */
export const useHello = () => {
  const { t } = useLingui();
  const reader = useReader()?.name.trim() ?? "";
  // Who gave no name is known by their address here: that is nothing to call them by.
  const you = reader.includes("@") ? "" : (reader.split(/\s+/u)[0] ?? "");
  return (name: string): string =>
    you === "" ? t`Hi, I’m ${name} 👋` : t`Hi ${you}, I’m ${name} 👋`;
};

/** Its first words, one message after the other: hello, and its `job` where that is known. */
export const useGreeting = () => {
  const { t } = useLingui();
  return (
    name: string,
    job: string | null = null
  ): readonly [hello: string, does: string] => {
    const hello = t`Hi, I’m ${name} 👋`;
    if (job === null) {
      return [hello, t`What can I help you with?`];
    }
    const does = /[.!?…。]$/u.test(job) ? job : `${job}.`;
    // "I answer customers." says it by itself.
    return ofItself.some((opens) => opens.test(does))
      ? [hello, does]
      : [hello, t`What I do: ${does}`];
  };
};
