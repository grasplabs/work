import { z } from "zod";

// A cache breakpoint inside the system prompt, for Anthropic's Messages
// API. pi-ai sends the system prompt as one text block with
// `cache_control` at its end, after everything that differs between
// chats (the chat's APIs, memory, skills): a prefix cached there is
// reused only within one chat. Splitting the block where the part chats
// share ends, with a breakpoint of its own, caches that part across chats
// too. Anthropic reads the request as tools, then system, then messages:
// chats share that prefix as long as they are offered the same tools,
// which most chats of one kind in a deployment are. pi-ai already marks
// the last tool, the system prompt's end and the last message: with this
// one, four, Anthropic's most.
//
// The shared part is what every chat is told, up to `</codemode>`, and
// then, in a chat that builds, the guides (chat/assistant/docs.ts). Each is a
// block of its own, with the breakpoint on the last: Anthropic looks back from
// a breakpoint for what another request cached at an earlier block's end, so
// a chat that builds reads what a plain chat cached, and one that writes a
// connector what one that builds an App did.
//
// Once a question is answered, the last tool's breakpoint goes to the
// newest one answered instead (`withQuestionCached`): the shared part's
// covers the tools by then.
//
// OpenAI caches a prompt's prefix on its own, with no breakpoints: pi-ai
// sends the conversation's session as `prompt_cache_key`, which keeps its
// requests on one cache, so other chats reach that prefix only as far as
// OpenAI's routing happens to share it.

/**
 * The end of what every chat is told, whatever it does: pi's code mode
 * (chat/assistant/agent.ts `sectionsOf`).
 */
const toldEnd = "</codemode>";

/** The elements that go on from there in a chat that builds, in order. */
const guideTags = ["guides", "connector-guide"] as const;

const textBlockSchema = z.looseObject({
  type: z.literal("text"),
  text: z.string(),
  cache_control: z.looseObject({ type: z.string() }).optional(),
});

const payloadSchema = z.looseObject({
  system: z.tuple([textBlockSchema]),
});

/**
 * Where each part of the system prompt `text` that chats share ends: a
 * guide only right after the part before it, as one a chat came to need
 * later is past what is its own (chat/assistant/guides.ts).
 */
const sharedEnds = (text: string): number[] => {
  const told = text.indexOf(toldEnd);
  if (told === -1) {
    return [];
  }
  let at = told + toldEnd.length;
  const ends = [at];
  for (const tag of guideTags) {
    const end = `</${tag}>`;
    const found = text.startsWith(`\n\n<${tag}>`, at)
      ? text.indexOf(end, at)
      : -1;
    if (found !== -1) {
      at = found + end.length;
      ends.push(at);
    }
  }
  return ends;
};

/**
 * `payload` with its one system block split where each part chats share
 * ends (`sharedEnds`), the last of them and what is the chat's own with
 * the block's `cache_control`; any other payload as it is.
 */
export const withSharedPrefixCached = (payload: unknown): unknown => {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) {
    return payload;
  }
  const [block] = parsed.data.system;
  const ends = sharedEnds(block.text);
  const own = block.text.slice(ends.at(-1)).trim();
  if (block.cache_control === undefined || ends.length === 0 || own === "") {
    return payload;
  }
  const { cache_control: _breakpoint, ...unmarked } = block;
  return {
    ...parsed.data,
    system: [
      ...ends.map((end, index) => ({
        ...(index === ends.length - 1 ? block : unmarked),
        text: block.text.slice(ends[index - 1] ?? 0, end).trim(),
      })),
      { ...block, text: own },
    ],
  };
};

/**
 * How the note on what a person has open beside the chat starts
 * (chat/assistant/agent.ts `viewingNoteText`): the last part of the newest
 * question, and in no later turn's requests (chat/assistant/chat-agent.ts
 * `viewingShown`).
 */
export const viewingNoteStart = "As they ask this, the person has the ";

const conversationSchema = z.looseObject({
  tools: z.array(z.looseObject({ cache_control: z.unknown().optional() })),
  messages: z.array(
    z.looseObject({
      role: z.string(),
      content: z.union([
        z.string(),
        z.array(
          z.looseObject({
            type: z.string(),
            text: z.unknown().optional(),
            cache_control: z.unknown().optional(),
          })
        ),
      ]),
    })
  ),
});

type SentMessage = z.infer<typeof conversationSchema>["messages"][number];

/** Whether `message` holds what was asked, in parts, rather than what tools answered. */
const isQuestion = ({ role, content }: SentMessage): boolean =>
  role === "user" &&
  typeof content !== "string" &&
  content.length > 0 &&
  content[0]?.type !== "tool_result";

/** `question` with its one breakpoint where what later turns send of it ends: before the note, if it has one. */
const markedAtEnd = (
  question: SentMessage,
  breakpoint: unknown
): SentMessage => {
  const { content } = question;
  if (typeof content === "string") {
    return question;
  }
  const last = content.at(-1)?.text;
  const noted =
    content.length > 1 &&
    typeof last === "string" &&
    last.startsWith(viewingNoteStart);
  const end = content.length - (noted ? 2 : 1);
  return {
    ...question,
    content: content.map(({ cache_control: _breakpoint, ...part }, index) =>
      index === end ? { ...part, cache_control: breakpoint } : part
    ),
  };
};

/**
 * `payload` with the conversation cached up to its newest question, where
 * the next turn's requests can still read it: what a turn alone is told
 * comes right after its question, and once it is gone nothing cached past
 * it is found again. A question just asked has its breakpoint before that
 * note. One answered gets the last tool's, as four is the most a request
 * may have. A request that has neither goes as it is.
 */
export const withQuestionCached = (payload: unknown): unknown => {
  const parsed = conversationSchema.safeParse(payload);
  if (!parsed.success) {
    return payload;
  }
  const { tools, messages } = parsed.data;
  const answers = messages.findLastIndex(({ role }) => role === "assistant");
  const answered = messages
    .slice(0, Math.max(answers, 0))
    .findLastIndex(isQuestion);
  const breakpoint = tools.find(
    ({ cache_control: marked }) => marked !== undefined
  )?.cache_control;
  const moved = answered !== -1 && breakpoint !== undefined;
  return {
    ...parsed.data,
    tools: moved
      ? tools.map(({ cache_control: _breakpoint, ...tool }) => tool)
      : tools,
    messages: messages.map((message, index) => {
      if (moved && index === answered) {
        return markedAtEnd(message, breakpoint);
      }
      const marked =
        index > answers &&
        isQuestion(message) &&
        typeof message.content !== "string"
          ? message.content.at(-1)?.cache_control
          : undefined;
      return marked === undefined ? message : markedAtEnd(message, marked);
    }),
  };
};

const askedSchema = z.looseObject({
  messages: z.array(
    z.looseObject({
      content: z.union([
        z.string(),
        z.array(z.looseObject({ cache_control: z.unknown().optional() })),
      ]),
    })
  ),
});

/**
 * `payload` of a call that asks one thing once: only its system prompt is
 * written to the cache, which the next such call has too. What it asks no
 * other call has, and writing that costs a quarter more than sending it.
 */
export const withQuestionUncached = (payload: unknown): unknown => {
  const parsed = askedSchema.safeParse(payload);
  if (!parsed.success) {
    return payload;
  }
  return {
    ...parsed.data,
    messages: parsed.data.messages.map(({ content, ...message }) => ({
      ...message,
      content:
        typeof content === "string"
          ? content
          : content.map(({ cache_control: _breakpoint, ...part }) => part),
    })),
  };
};
