import {
  playbookFirstChat,
  playbookRequests,
} from "@grasp-os/shared/playbook-parts";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { isLocale } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { openingOf } from "../teammates/soul-does.ts";
import { productOf } from "./approvals/call-products.ts";

// What a Soul's chat opens with: what this one is for, and what to begin
// with, both as its own playbook has them. Only who may read the playbook is
// told anything of it; anybody else reads the role, which all may see.

/** What it says of its work, and the requests it knows best; no `job` where nothing is known to say. */
interface SoulStart {
  job: string | null;
  requests: readonly string[];
  /** What to begin with in its playbook's own words, before anything made of its requests. */
  asks?: readonly string[];
  /** Whether its owner's mailbox is there to show its work on. */
  mail?: boolean;
}

const unknown: SoulStart = { job: null, requests: [] };

/** What `playbook` has its first chat open with; without that, what it says of its Soul's job, in one sentence, which it opens with, or its `role` where it doesn't. A playbook that names no requests can open with any rule. */
const startFrom = (playbook: string, role: string): SoulStart => {
  const requests = playbookRequests(playbook);
  const first = playbookFirstChat(playbook);
  if (first !== undefined) {
    return { job: first.says, requests, asks: first.asks };
  }
  if (requests.length === 0) {
    return unknown;
  }
  const [opening] = new Intl.Segmenter(undefined, {
    granularity: "sentence",
  }).segment(openingOf(playbook) ?? role);
  return { job: opening?.segment.trim() ?? role, requests };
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
        await loadFromCore(core, async ({ connections, teammates }) => {
          const { generation, rights, role } = await teammates.get({
            teammateId,
          });
          if (!rights.includes("playbook")) {
            return { job: role, requests: [] };
          }
          const [{ items }, connected] = await Promise.all([
            teammates.playbook({ teammateId, generation, limit: 1 }),
            // Without it, the start is only left out.
            connections.list().catch(() => []),
          ]);
          return {
            ...startFrom(items[0]?.body ?? "", role),
            mail: connected.some(
              ({ provider, scope, status }) =>
                scope === "personal" &&
                status === "active" &&
                productOf(provider, "email") !== undefined
            ),
          };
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
 * How somebody asks to see a request answered, in each language a playbook is
 * written in: `clause` tells one by the word it opens with, and `ask` goes
 * before it. What follows "Use when" is a clause, whose verb comes last in
 * Dutch and German, so that it can't stand alone. `self` is how a sentence
 * opens that somebody says of themselves; Spanish leaves out its "yo", so there
 * the usual verbs tell.
 */
const spoken: Record<Locale, { clause: RegExp; ask: string; self: RegExp }> = {
  en: {
    clause: /^(?:an?|the|some(?:body|one|thing)|there|customers?)\s/iu,
    ask: "Show me what you’d write when",
    self: /^I(?:[’'](?:m|ll|ve))?\s/u,
  },
  nl: {
    clause: /^(?:een|de|het|er|iemand|iets|klanten)\s/iu,
    ask: "Laat eens zien wat je schrijft als",
    self: /^ik\s/iu,
  },
  de: {
    clause: /^(?:eine?|der|die|das|es|jemand|etwas|Kunden)\s/iu,
    ask: "Zeig mir, was du schreibst, wenn",
    self: /^ich\s/iu,
  },
  fr: {
    clause: /^(?:une?|des|les?|la|il|on|quelqu[’']un|quelque)\s/iu,
    ask: "Montrez-moi ce que vous écrivez quand",
    // Not the Dutch "je", whose verb ends in a "t": "Je houdt de facturen bij."
    self: /^(?:je\s\S+[esx]\s|j[’'])/iu,
  },
  es: {
    clause: /^(?:una?|unos|el|l[ao]s?|hay|alguien|algo)\s/iu,
    ask: "Enséñame qué escribes cuando",
    self: /^(?:yo|me|te|respondo|contesto|atiendo|ayudo|escribo|redacto|preparo)\s/iu,
  },
};

/** `request` as something to show, in the words' own language, the reader's (`locale`) before others; one that opens as none stands as it is. */
export const askAbout = (request: string, locale: string): string => {
  const { ask } =
    [
      ...(isLocale(locale) ? [spoken[locale]] : []),
      ...Object.values(spoken),
    ].find(({ clause }) => clause.test(request)) ?? {};
  return ask === undefined
    ? request.replace(/^./u, (first) => first.toUpperCase())
    : `${ask} ${request}`;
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
    return Object.values(spoken).some(({ self }) => self.test(does))
      ? [hello, does]
      : [hello, t`What I do: ${does}`];
  };
};
