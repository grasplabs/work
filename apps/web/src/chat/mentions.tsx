import {
  chatMentionKinds,
  fileReference,
  needsFileSpace,
} from "@grasp-os/shared/chat";
import type {
  ChatMention,
  ChatMentionKind,
  ShownMention,
} from "@grasp-os/shared/chat";
import { chatSkillTitle } from "@grasp-os/shared/skills";
import type { ChatSkill } from "@grasp-os/shared/skills";
import type { PromptInputProps } from "@grasp-os/ui/components/prompt-input";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { defaultCodec } from "@ui-sdk/react/token-input";
import { useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { roleLabel } from "../labels.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useAdmin } from "../use-admin.ts";
import { useCore } from "../use-core.ts";
import { marks, partsOf, tokenMark, triggerOf } from "./mention-pills.tsx";
import type { PendingFile } from "./pending-question.ts";

export type BoxValue = NonNullable<PromptInputProps["value"]>;
type BoxToken = Exclude<BoxValue[number], string>;

export interface BoxMention {
  kind: string;
  id: string;
  label: string;
  trigger: string;
  provider?: string;
  hasLogo?: boolean;
  face?: string;
}

export interface Mentionable extends ShownMention {
  description?: string;
  /** Of a skill: all core lists of it, its own name, whose it is and its version among them. */
  skill?: ChatSkill;
}

export const useMentionKinds = (): Record<
  ChatMentionKind,
  { label: string; icon: IconData }
> => {
  const { t } = useLingui();
  return {
    skill: { label: t`Skills`, icon: marks.skill },
    connector: { label: t`Connectors`, icon: marks.connector },
    app: { label: t`Apps`, icon: marks.app },
    workflow: { label: t`Workflows`, icon: marks.workflow },
    agent: { label: t`Agents`, icon: marks.agent },
    person: { label: t`People`, icon: marks.person },
  };
};

/** Whose a skill is, in a few quiet words. */
export const useSkillSource = () => {
  const { t } = useLingui();
  return ({ scope, team, teamName }: ChatSkill): string =>
    ({
      person: t`Yours`,
      company: t({ message: "Company", context: "a skill's audience" }),
      team: teamName ?? team ?? t`Team`,
      grasp: "Grasp",
    })[scope];
};

const isMentionKind = (kind: string): kind is ChatMentionKind =>
  chatMentionKinds.some((each) => each === kind);

export const valueOf = ({ kind, id }: ChatMention): string => `${kind}:${id}`;

/** The things of one kind this person may mention, as core lists them; null when core couldn't say. */
const readMentions = async (
  core: CoreConnection,
  admin: boolean,
  chatId: string | undefined,
  building: boolean,
  kind: ChatMentionKind
): Promise<Mentionable[] | null> => {
  const read = async <T,>(
    load: (session: Session) => Promise<T[]>
  ): Promise<T[] | null> => {
    const result = await loadFromCore(core, load);
    return result.state === "ready" ? result.data : null;
  };
  if (kind === "skill") {
    const skills = await read(
      async (session) => await session.skills.forChat(chatId, building)
    );
    return (
      skills?.map((skill) => ({
        kind,
        id: skill.id,
        label: chatSkillTitle(skill.name, skill.provider),
        description: skill.description,
        skill,
        ...(skill.provider === undefined ? {} : { provider: skill.provider }),
      })) ?? null
    );
  }
  if (kind === "connector") {
    const connectors = await read(
      async (session) => await session.chats.connectors()
    );
    return (
      connectors?.map(({ name, ...entry }) => ({
        kind,
        ...entry,
        label: name,
      })) ?? null
    );
  }
  if (kind === "person") {
    const people = await read(async (session) => await session.chats.people());
    return (
      people?.map(({ id, name, role }) => ({
        kind,
        id,
        label: name,
        ...(role === undefined ? {} : { description: roleLabel(role) }),
      })) ?? null
    );
  }
  if (kind === "agent") {
    const [mine, company] = await Promise.all([
      read(async (session) => await session.connections.ownAgents()),
      admin ? read(async (session) => await session.connections.agents()) : [],
    ]);
    return mine === null || company === null
      ? null
      : [...mine, ...company].map(({ id, name, face }) => ({
          kind,
          id,
          face,
          label: name,
        }));
  }
  const items =
    kind === "app"
      ? await read(async (session) => await session.apps.list())
      : await read(async (session) => await session.workflowResources.list());
  return items?.map(({ id, name }) => ({ kind, id, label: name })) ?? null;
};

/** A kind's list in the panel: being read, read, or not to be had now. */
export type MentionList =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; items: readonly Mentionable[] };

/** The lists read so far for one person in one chat, and the read asked for last of each kind. */
interface MentionLists {
  core: CoreConnection;
  admin: boolean;
  chatId: string | undefined;
  building: boolean;
  lists: Partial<Record<ChatMentionKind, MentionList>>;
  asked: Partial<Record<ChatMentionKind, symbol>>;
}

/**
 * The lists the panel shows, and `load`, which reads the ones it needs:
 * each time it opens, so what was made meanwhile is there. A list read
 * before stays until the new one is in, or when that one can't be read.
 * Only the read asked for last answers, and only for the chat it was for.
 * `building`: its next question is about an App's or a workflow's draft,
 * which core may not know yet (`SkillsApi.forChat`).
 */
export const useMentionLists = (
  chatId: string | undefined,
  building: boolean
) => {
  const core = useCore();
  const admin = useAdmin();
  const fresh: MentionLists = {
    core,
    admin,
    chatId,
    building,
    lists: {},
    asked: {},
  };
  const [held, setHeld] = useState(fresh);
  const current =
    held.core === core &&
    held.admin === admin &&
    held.chatId === chatId &&
    held.building === building;
  if (!current) {
    setHeld(fresh);
  }
  const load = (kinds: readonly ChatMentionKind[]) => {
    for (const kind of kinds) {
      const ask = Symbol(kind);
      setHeld((now) => ({
        ...now,
        lists: {
          ...now.lists,
          [kind]:
            now.lists[kind]?.state === "ready"
              ? now.lists[kind]
              : { state: "loading" },
        },
        asked: { ...now.asked, [kind]: ask },
      }));
      void (async () => {
        const items = await readMentions(core, admin, chatId, building, kind);
        setHeld((now) => {
          if (
            now.asked[kind] !== ask ||
            (items === null && now.lists[kind]?.state === "ready")
          ) {
            return now;
          }
          const list: MentionList =
            items === null ? { state: "failed" } : { state: "ready", items };
          return { ...now, lists: { ...now.lists, [kind]: list } };
        });
      })();
    }
  };
  return { lists: current ? held.lists : fresh.lists, load };
};

const tokenTone = {
  skill: "plain",
  person: "pill",
  connector: "neutral",
  app: "info",
  workflow: "warning",
  agent: "pill",
} as const;

/** Drafts and picked items use the same token format. Damsko draws the label verbatim. */
export const tokenOf = (mention: ShownMention): BoxToken => ({
  type: mention.kind === "skill" ? "skill" : "mention",
  value: valueOf(mention),
  label: mention.kind === "skill" ? `/${mention.label}` : mention.label,
  data: {
    ...tokenMark(mention),
    tone: tokenTone[mention.kind],
    trigger: triggerOf(mention.kind),
    ...(mention.provider === undefined ? {} : { provider: mention.provider }),
    ...(mention.face === undefined ? {} : { face: mention.face }),
    ...(mention.hasLogo === true ? { hasLogo: true } : {}),
  },
});

const kindOf = (token: BoxToken) => token.value.split(":", 1)[0] ?? "";
const labelOf = (token: BoxToken) =>
  kindOf(token) === "skill" ? token.label.replace(/^\//u, "") : token.label;

export const mentionsOf = (value: BoxValue): BoxMention[] =>
  value.flatMap((token) => {
    if (
      typeof token === "string" ||
      token.type === "attachment" ||
      !token.value.includes(":")
    ) {
      return [];
    }
    const kind = kindOf(token);
    return [
      {
        kind,
        id: token.value.slice(kind.length + 1),
        label: labelOf(token),
        trigger: triggerOf(kind),
        ...(typeof token.data?.provider === "string"
          ? { provider: token.data.provider }
          : {}),
        ...(typeof token.data?.face === "string"
          ? { face: token.data.face }
          : {}),
        ...(token.data?.hasLogo === true ? { hasLogo: true } : {}),
      },
    ];
  });

// Only local history can bring back a File. Copying a chip must not turn
// its untrusted name into question text when pasted back into the box.
const copiedFile = "[Attachment]";
export const boxCodec = {
  ...defaultCodec,
  format: (token: BoxToken) =>
    token.type === "attachment" ? copiedFile : defaultCodec.format(token),
  parse: (text: string) =>
    defaultCodec
      .parse(text)
      .map((part) =>
        typeof part !== "string" && part.type === "attachment"
          ? copiedFile
          : part
      ),
};

export const wordsOf = (part: BoxValue[number]): string =>
  typeof part === "string"
    ? part
    : `${triggerOf(kindOf(part))}${labelOf(part)}`;

/** The text sent to core, with each reference where the person put it. */
export const textOf = (value: BoxValue): string => {
  let text = "";
  let index = 0;
  for (const part of value) {
    if (typeof part !== "string" && part.type === "attachment") {
      text += fileReference(index);
      index += 1;
    } else {
      text += wordsOf(part);
    }
  }
  return text;
};

/** Only the words go to local storage. Positions travel with the in-memory files. */
export const draftOf = (value: BoxValue) => {
  let text = "";
  const files: PendingFile[] = [];
  for (const part of value) {
    if (typeof part !== "string" && part.data?.file instanceof File) {
      files.push({ id: part.value, file: part.data.file, offset: text.length });
    } else {
      const words = wordsOf(part);
      const last = files.at(-1);
      if (last?.offset === text.length && needsFileSpace(text, words)) {
        last.spaceAfter = true;
        text += " ";
      }
      text += words;
    }
  }
  return { text, files };
};

export const shownMentionsOf = (
  mentions: readonly BoxMention[]
): ShownMention[] =>
  mentions.filter((mention): mention is BoxMention & ShownMention =>
    isMentionKind(mention.kind)
  );

export const valueFor = (
  text: string,
  mentions: readonly BoxMention[]
): BoxValue =>
  partsOf(text, shownMentionsOf(mentions)).map((part) =>
    typeof part === "string" ? part : tokenOf(part)
  );

/** Core takes each reference once, even when it is repeated in the question. */
export const chatMentionsOf = (
  mentions: readonly BoxMention[]
): ChatMention[] => [
  ...new Map(
    shownMentionsOf(mentions).map(({ kind, id }) => [
      valueOf({ kind, id }),
      { kind, id },
    ])
  ).values(),
];
