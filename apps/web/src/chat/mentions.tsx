import { chatMentionKinds, fileReference } from "@grasp-os/shared/chat";
import type {
  ChatMention,
  ChatMentionKind,
  ShownMention,
} from "@grasp-os/shared/chat";
import { chatSkillTitle } from "@grasp-os/shared/skills";
import type {
  PromptInputMentionData,
  PromptInputMentionProps,
  PromptInputProps,
} from "@grasp-os/ui/components/prompt-input";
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
import { needsFileSpace } from "./chat-files.tsx";
import {
  marks,
  MentionRow,
  partsOf,
  tokenMark,
  triggerOf,
} from "./mention-pills.tsx";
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
  keyword?: string;
  group?: string;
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

const isMentionKind = (kind: string): kind is ChatMentionKind =>
  chatMentionKinds.some((each) => each === kind);

const valueOf = ({ kind, id }: ChatMention): string => `${kind}:${id}`;

/** Only read the lists a menu actually needs. Keep a pending read across
 * keystrokes so typing during a slow lookup still shows the results. */
const mentionSource = (
  core: CoreConnection,
  admin: boolean,
  chatId: string | undefined
) => {
  const byValue = new Map<string, Mentionable>();
  const lists = new Map<ChatMentionKind, Promise<Mentionable[]>>();
  const read = async <T,>(
    load: (session: Session) => Promise<T[]>
  ): Promise<T[]> => {
    const result = await loadFromCore(core, load);
    return result.state === "ready" ? result.data : [];
  };
  const load = async (kind: ChatMentionKind): Promise<Mentionable[]> => {
    if (kind === "skill") {
      const skills = await read(
        async (session) => await session.skills.forChat(chatId)
      );
      return skills.map(({ id, name, description, provider, teamName }) => ({
        kind,
        id,
        label: chatSkillTitle(name, provider),
        description,
        keyword: name,
        ...(provider === undefined ? {} : { provider }),
        ...(teamName === undefined ? {} : { group: teamName }),
      }));
    }
    if (kind === "connector") {
      const connectors = await read(
        async (session) => await session.chats.connectors()
      );
      return connectors.map(({ name, ...entry }) => ({
        kind,
        ...entry,
        label: name,
      }));
    }
    if (kind === "person") {
      const people = await read(
        async (session) => await session.chats.people()
      );
      return people.map(({ id, name, role }) => ({
        kind,
        id,
        label: name,
        ...(role === undefined ? {} : { description: roleLabel(role) }),
      }));
    }
    if (kind === "agent") {
      const [mine, company] = await Promise.all([
        read(async (session) => await session.connections.ownAgents()),
        admin
          ? read(async (session) => await session.connections.agents())
          : [],
      ]);
      return [...mine, ...company].map(({ id, name, face }) => ({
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
    return items.map(({ id, name }) => ({ kind, id, label: name }));
  };
  return {
    core,
    admin,
    chatId,
    find: (value: string) => byValue.get(value),
    list: async (kind: ChatMentionKind) => {
      const known = lists.get(kind);
      if (known !== undefined) {
        return await known;
      }
      const pending = load(kind);
      lists.set(kind, pending);
      const entries = await pending;
      for (const entry of entries) {
        byValue.set(valueOf(entry), entry);
      }
      if (entries.length === 0) {
        lists.delete(kind);
      }
      return entries;
    },
  };
};

/** Drafts and picked items use the same token format. Damsko draws the label verbatim. */
const tokenOf = (mention: ShownMention): BoxToken => ({
  type: mention.kind === "skill" ? "skill" : "mention",
  value: valueOf(mention),
  label: mention.kind === "skill" ? `/${mention.label}` : mention.label,
  data: {
    ...tokenMark(mention),
    trigger: triggerOf(mention.kind),
    ...(mention.provider === undefined ? {} : { provider: mention.provider }),
    ...(mention.face === undefined ? {} : { face: mention.face }),
    ...(mention.hasLogo === true ? { hasLogo: true } : {}),
  },
});

export const useMentionTriggers = (
  chatId: string | undefined
): PromptInputMentionProps => {
  const { t } = useLingui();
  const kinds = useMentionKinds();
  const core = useCore();
  const admin = useAdmin();
  const [source, setSource] = useState(() =>
    mentionSource(core, admin, chatId)
  );
  if (
    source.chatId !== chatId ||
    source.core !== core ||
    source.admin !== admin
  ) {
    setSource(mentionSource(core, admin, chatId));
  }
  const items = async (
    char: string,
    query: string,
    kind?: string
  ): Promise<PromptInputMentionData[]> => {
    const wanted = query.trim().toLocaleLowerCase();
    const matching = chatMentionKinds.filter(
      (each) =>
        triggerOf(each) === char && (kind === undefined || kind === each)
    );
    const groups = await Promise.all(matching.map(source.list));
    return groups
      .flat()
      .filter((each) =>
        [each.label, each.keyword, each.provider].some(
          (word) => word?.toLocaleLowerCase().includes(wanted) === true
        )
      )
      .map((each) => ({
        value: valueOf(each),
        label: each.label,
        group: each.group ?? kinds[each.kind].label,
        ...(each.description === undefined
          ? {}
          : { description: each.description }),
      }));
  };
  const toToken = ({ value, label }: PromptInputMentionData) => {
    const mention = source.find(value);
    return mention === undefined ? { value, label } : tokenOf(mention);
  };
  return {
    triggers: [
      {
        char: "/",
        type: "skill",
        description: kinds.skill.label,
        items: async (query) => await items("/", query),
        toToken,
      },
      {
        char: "@",
        type: "mention",
        description: t`mention`,
        kinds: chatMentionKinds
          .filter((kind) => kind !== "skill")
          .map((kind) => ({
            value: kind,
            label: kinds[kind].label,
            icon: kinds[kind].icon,
          })),
        items: async (query, { kind }) => await items("@", query, kind),
        toToken,
      },
    ],
    renderItem: ({ value, description }) => {
      const mention = source.find(value);
      return mention === undefined ? null : (
        <MentionRow mention={mention} description={description} />
      );
    },
  };
};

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
