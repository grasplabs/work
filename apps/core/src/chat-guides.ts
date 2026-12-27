import type { Message } from "@earendil-works/pi-ai";
import { chatPlanKinds } from "@grasp-os/shared/chat-plans";

import { connectorBuildApi } from "./agent-connector-build.ts";
import { connectorGuideSection, guidesSection } from "./agent-docs.ts";
import type { QuestionAbout, TurnContext } from "./agent.ts";
import { asksToBuild } from "./asks-to-build.ts";
import type { TurnBuilds } from "./asks-to-build.ts";

// Which of the SDK docs' guides a turn's system prompt holds whole
// (agent-docs.ts). They are tens of thousands of tokens the model reads
// before its first word, so only a chat that builds gets them: one asked
// on an App or a workflow or about one it works on, started to make one,
// in Plan mode, or asked in words to build or change one. Any other chat
// of a person who builds (about their mail, say) is told what the guides
// are and reads them itself once it comes to build (`docsSection`), so a
// question these rules read wrong costs tokens or a step, never what the
// agent may or can do.
//
// First-turn guides belong in the prefix chats share (models/prompt-cache.ts).
// Later guides go at the end of the system prompt. That preserves the
// cached system prefix. Providers that put the whole system prompt before
// the conversation still have to read the messages again.
//
// Keep just the section names in the chat's object. pi can compact away
// both the system entries and the tool calls that led to those guides.
const guideSectionsKey = "guideSections";

/** A guide's section where chats share it, and where it came later. */
interface GuideSection {
  shared: string;
  joined: string;
  text: string;
}

const appGuides: GuideSection = {
  shared: "guides",
  joined: "guides-joined",
  text: guidesSection,
};

const connectorGuide: GuideSection = {
  shared: "connector-guide",
  joined: "connector-guide-joined",
  text: connectorGuideSection,
};

/** Listing connectors alone says nothing about working on a draft. */
const draftTools = new Set(
  connectorBuildApi.capabilities
    .filter(({ name }) => name !== "connectorBuildList")
    .map(({ name }) => `tools.${name}`)
);

const worksOnConnector = (code: string): boolean =>
  code.match(/\btools\.\w+/gu)?.some((tool) => draftTools.has(tool)) ?? false;

/** Whether the chat's agent set out to write a connector: no chat's work lists one (chat-work.ts). */
const wroteConnector = (history: readonly Message[]): boolean =>
  history.some(
    (message) =>
      message.role === "assistant" &&
      message.content.some(
        (part) =>
          part.type === "toolCall" &&
          typeof part.arguments.code === "string" &&
          worksOnConnector(part.arguments.code)
      )
  );

/** What a chat started to make that builds code (an App or a workflow, never a Soul). */
const planKinds: ReadonlySet<string> = new Set(chatPlanKinds);

/** What a turn builds, going by its question and what its chat did before. */
const buildsNow = (
  question: QuestionAbout & { text: string },
  context: Pick<TurnContext, "worked">,
  history: readonly Message[]
): TurnBuilds => {
  const { text, subject, mentions = [], make, built, plan } = question;
  const asked = asksToBuild(
    text,
    mentions.some(({ kind }) => kind !== "person")
  );
  const connector = asked.connector || wroteConnector(history);
  return {
    connector,
    any:
      connector ||
      asked.any ||
      subject !== undefined ||
      (make !== undefined && planKinds.has(make.kind)) ||
      built !== undefined ||
      plan === true ||
      context.worked === true,
  };
};

/** Keep each guide where it first appeared, even after compaction. */
export const guidesFor = (
  question: QuestionAbout & { text: string },
  context: Pick<TurnContext, "builds" | "worked">,
  history: readonly Message[],
  kv: DurableObjectStorage["kv"]
): ReadonlyMap<string, string> => {
  const held = new Map<string, string>();
  if (context.builds !== true) {
    return held;
  }
  const given = kv.get<string[]>(guideSectionsKey) ?? [];
  const now = buildsNow(question, context, history);
  for (const [guide, needed] of [
    [appGuides, now.any],
    [connectorGuide, now.connector],
  ] as const) {
    const has = [guide.shared, guide.joined].find((name) =>
      given.includes(name)
    );
    if (has !== undefined) {
      held.set(has, guide.text);
    } else if (needed) {
      held.set(history.length === 0 ? guide.shared : guide.joined, guide.text);
    }
  }
  if (held.size > given.length) {
    kv.put(guideSectionsKey, [...held.keys()]);
  }
  return held;
};
