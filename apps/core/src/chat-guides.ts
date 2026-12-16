import type { Message } from "@earendil-works/pi-ai";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";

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
// Once given, a chat keeps them: taking them out again would change the
// prompt its provider caches. A chat that builds from its first turn has
// them in the part chats share, cached across chats (prompt-cache.ts). One
// that comes to build later gets them after all its prompt says: put in
// the shared part, every section after them would move, and with it the
// whole conversation out of its cache.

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

/** A script's call that writes a connector (agent-connector-build.ts). */
const writesConnector =
  /\btools\.connectorBuild(?:Create|FromSpec|Files|Write|Check)\b/u;

/** Whether the chat's agent set out to write a connector: no chat's work lists one (chat-work.ts). */
const wroteConnector = (history: readonly Message[]): boolean =>
  history.some(
    (message) =>
      message.role === "assistant" &&
      message.content.some(
        (part) =>
          part.type === "toolCall" &&
          typeof part.arguments.code === "string" &&
          writesConnector.test(part.arguments.code)
      )
  );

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
      make !== undefined ||
      built !== undefined ||
      plan === true ||
      context.worked === true,
  };
};

/**
 * The guides' sections a turn's system prompt holds, by name: those its
 * chat's prompt holds already, as `history` (the chat's context as the
 * turn starts) has it, each where it is, and those `question` needs now.
 * None for a turn that doesn't build (`TurnContext.builds`).
 */
export const guidesFor = (
  question: QuestionAbout & { text: string },
  context: Pick<TurnContext, "builds" | "worked">,
  history: readonly Message[]
): ReadonlyMap<string, string> => {
  const held = new Map<string, string>();
  if (context.builds !== true) {
    return held;
  }
  const told = getCurrentSystemMessage(history)?.sections;
  const now = buildsNow(question, context, history);
  for (const [guide, needed] of [
    [appGuides, now.any],
    [connectorGuide, now.connector],
  ] as const) {
    const has = [guide.shared, guide.joined].find(
      (name) => typeof told?.[name] === "string"
    );
    if (has !== undefined) {
      held.set(has, guide.text);
    } else if (needed) {
      held.set(told === undefined ? guide.shared : guide.joined, guide.text);
    }
  }
  return held;
};
