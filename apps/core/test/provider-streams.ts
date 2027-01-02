/**
 * A model provider's scripted replies, and an answer as the provider's API
 * streams it (Anthropic's messages, Gemini, chat completions and OpenAI's
 * responses), as server-sent events. Plain TypeScript with nothing of
 * workerd's, so the e2e stack's fake providers (e2e/model-fake.ts) answer
 * in the same wire format as core's tests (model-provider.ts).
 */

import type { AiProviderApi } from "@grasp-os/shared/ai-providers";

/** A tool call the model makes in a scripted answer. */
export interface ScriptedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * A scripted answer; a refusal with an HTTP status and the provider's error
 * type; or no answer at all until the request is aborted.
 */
export type ProviderReply =
  | {
      text: string;
      /** Tool calls after the text; the answer then stops for them. */
      toolCalls?: ScriptedToolCall[];
      inputTokens: number;
      /** The answer's tokens, its thinking's among them. */
      outputTokens: number;
      /**
       * What the model thought before it answered, streamed first, and how
       * many of `outputTokens` it took: providers count thinking as output.
       */
      thinking?: {
        text: string;
        tokens: number;
        /** Anthropic's signature of the thinking, `signed` if not given. */
        signature?: string;
        /**
         * Streams the thinking, then waits for `until` before it ends
         * (Anthropic): a model caught thinking.
         */
        pause?: { until: Promise<unknown> };
      };
      /**
       * The model hit its output limit: a last tool call then breaks off half
       * written, as a provider's does.
       */
      truncated?: boolean;
      /**
       * Streams the first half of the first tool call's arguments, then
       * waits for `until` before the rest: a call caught half written. Or
       * stops them where each of several says, as `pause` does the text.
       */
      toolPause?: { until: Promise<unknown> } | readonly TextPause[];
      /**
       * Streams the text's first `at` characters, then waits for `until`
       * before the rest: an answer caught
       * mid-stream. `reached` is called when the stream gets there, its
       * first characters delivered. Several, in order of `at`, stop it at
       * each.
       */
      pause?: TextPause | readonly TextPause[];
      /**
       * Streams the text's first `cut` characters, then closes the stream
       * with nothing after them, neither an end nor a count (Anthropic and
       * chat completions): an answer that breaks off.
       */
      cut?: number;
      /**
       * Ends whole, but with no usage chunk (chat completions): a provider
       * that never sent its count.
       */
      noUsage?: boolean;
      /** Prompt tokens written to a one-hour cache (Anthropic). */
      cacheWrite1h?: number;
      /**
       * The model declined to answer, as each API ends such an answer:
       * Anthropic's `refusal` stop, chat completions' `content_filter`
       * finish (OpenAI, OpenRouter, Mistral), and OpenAI's responses
       * incomplete for its content filter.
       */
      refused?: true;
      /**
       * Cache reads and writes are included in chat completions' and
       * OpenAI's responses' prompt count and separate from Anthropic's input. Anthropic writes
       * include both lifetimes.
       */
      cache?: { read: number; write: number };
    }
  | {
      status: number;
      errorType?: string;
      /** The refusal's body, when not the provider's usual error. */
      body?: unknown;
      /** Headers of the refusal, such as a rate limit's `retry-after`. */
      headers?: Record<string, string>;
    }
  | { hang: true };

const encoder = new TextEncoder();

/** One server-sent event, with its SSE event name. */
interface StreamEvent {
  event?: string;
  data: unknown;
}

/** Where an answer's text stops until `until` settles (`Answer.pause`). */
interface TextPause {
  at: number;
  until: Promise<unknown>;
  reached?: () => void;
}

/** Where a stream stops until the promise settles (`pause`). */
interface StreamPause {
  until: Promise<unknown>;
  reached?: () => void;
}

export const sse = ({ event, data }: StreamEvent): Uint8Array =>
  encoder.encode(
    [
      ...(event === undefined ? [] : [`event: ${event}`]),
      `data: ${typeof data === "string" ? data : JSON.stringify(data)}`,
      "",
      "",
    ].join("\n")
  );

/** A scripted answer, as opposed to a refusal or a hang. */
export type Answer = Extract<ProviderReply, { text: string }>;

/** How the answer stopped, as `[end_turn, max_tokens, tool_use]` name it. */
const stopOf = (
  { toolCalls, truncated }: Answer,
  [stop, length, toolUse]: readonly [string, string, string]
): string => {
  if (truncated === true) {
    return length;
  }
  return (toolCalls ?? []).length > 0 ? toolUse : stop;
};

/**
 * The arguments of `answer`'s `index`th tool call, as its stream gives
 * them: the first half alone of the last call of an answer cut off at the
 * output limit.
 */
const argumentsOf = (
  { toolCalls = [], truncated }: Answer,
  index: number
): string => {
  const args = JSON.stringify(toolCalls[index]?.arguments);
  return truncated === true && index === toolCalls.length - 1
    ? args.slice(0, Math.floor(args.length / 2))
    : args;
};

/** `text` in its parts between its pauses, each part as `part` makes it. */
const piecesOf = (
  text: string,
  pause: Answer["pause"],
  part: (piece: string) => StreamEvent
): (StreamEvent | StreamPause)[] => {
  const pauses = pause === undefined ? [] : [pause].flat();
  const pieces: (StreamEvent | StreamPause)[] = [];
  let from = 0;
  for (const each of pauses) {
    pieces.push(part(text.slice(from, each.at)), each);
    from = each.at;
  }
  pieces.push(part(text.slice(from)));
  return pieces;
};

/**
 * A tool call's arguments in their parts, each as `part` makes it: in
 * halves either side of `pause`, or between each of them
 * (`Answer.toolPause`), for the first call.
 */
const argumentPieces = (
  args: string,
  pause: Answer["toolPause"] | undefined,
  part: (piece: string, first: boolean) => StreamEvent
): (StreamEvent | StreamPause)[] => {
  if (pause === undefined) {
    return [part(args, true)];
  }
  let first = true;
  return piecesOf(
    args,
    "until" in pause
      ? { at: Math.floor(args.length / 2), until: pause.until }
      : pause,
    (piece) => {
      const event = part(piece, first);
      first = false;
      return event;
    }
  );
};

/** A text block's deltas: the text, in its parts either side of each pause. */
const textDeltas = (
  index: number,
  text: string,
  pause: Answer["pause"]
): (StreamEvent | StreamPause)[] =>
  piecesOf(text, pause, (part) => ({
    event: "content_block_delta",
    data: {
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text: part },
    },
  }));

/** A content block of Anthropic's, as its stream opens it. */
type AnthropicBlock =
  | {
      type: "thinking";
      text: string;
      signature: string;
      pause?: StreamPause;
    }
  | { type: "text"; text: string }
  | ({ type: "tool_use"; json: string } & ScriptedToolCall);

const blockStart = (block: AnthropicBlock): object => {
  if (block.type === "thinking") {
    return { type: "thinking", thinking: "" };
  }
  return block.type === "text"
    ? { type: "text", text: "" }
    : { type: "tool_use", id: block.id, name: block.name, input: {} };
};

const anthropicEvents = (
  answer: Answer,
  model = "claude"
): (StreamEvent | StreamPause)[] => {
  const { text, inputTokens, outputTokens, thinking } = answer;
  const blocks = [
    ...(thinking === undefined
      ? []
      : [
          {
            type: "thinking" as const,
            text: thinking.text,
            signature: thinking.signature ?? "signed",
            pause: thinking.pause,
          },
        ]),
    ...(text === "" ? [] : [{ type: "text" as const, text }]),
    ...(answer.toolCalls ?? []).map((call, index) => ({
      type: "tool_use" as const,
      ...call,
      json: argumentsOf(answer, index),
    })),
  ];
  return [
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: inputTokens,
            output_tokens: 0,
            ...(answer.cache === undefined
              ? {}
              : {
                  cache_read_input_tokens: answer.cache.read,
                  cache_creation_input_tokens: answer.cache.write,
                }),
            ...(answer.cacheWrite1h === undefined
              ? {}
              : {
                  cache_creation_input_tokens:
                    answer.cache?.write ?? answer.cacheWrite1h,
                  cache_creation: {
                    ephemeral_1h_input_tokens: answer.cacheWrite1h,
                  },
                }),
          },
        },
      },
    },
    ...blocks.flatMap((block, index) => [
      {
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index,
          content_block: blockStart(block),
        },
      },
      ...(block.type === "text"
        ? textDeltas(index, block.text, answer.pause)
        : []),
      ...(block.type === "thinking"
        ? [
            {
              event: "content_block_delta",
              data: {
                type: "content_block_delta",
                index,
                delta: { type: "thinking_delta", thinking: block.text },
              },
            },
            ...(block.pause === undefined ? [] : [block.pause]),
            {
              event: "content_block_delta",
              data: {
                type: "content_block_delta",
                index,
                delta: {
                  type: "signature_delta",
                  signature: block.signature,
                },
              },
            },
          ]
        : []),
      ...(block.type === "tool_use"
        ? argumentPieces(
            block.json,
            block.id === answer.toolCalls?.[0]?.id
              ? answer.toolPause
              : undefined,
            (part) => ({
              event: "content_block_delta",
              data: {
                type: "content_block_delta",
                index,
                delta: { type: "input_json_delta", partial_json: part },
              },
            })
          )
        : []),
      {
        event: "content_block_stop",
        data: { type: "content_block_stop", index },
      },
    ]),
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: {
          stop_reason:
            answer.refused === true
              ? "refusal"
              : stopOf(answer, ["end_turn", "max_tokens", "tool_use"]),
          stop_sequence: null,
        },
        usage: { output_tokens: outputTokens },
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
};

const chunk = (fields: object) => ({
  data: {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "model",
    ...fields,
  },
});

const chatCompletionEvents = (
  answer: Answer,
  mistral = false
): (StreamEvent | StreamPause)[] => {
  const { text, inputTokens, outputTokens, pause, thinking, noUsage } = answer;
  const content = (part: string): StreamEvent =>
    chunk({
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: part },
          finish_reason: null,
        },
      ],
    });
  return [
    ...(thinking === undefined
      ? []
      : [
          chunk({
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  ...(mistral
                    ? {
                        content: [
                          {
                            type: "thinking",
                            thinking: [{ type: "text", text: thinking.text }],
                          },
                        ],
                      }
                    : { reasoning_content: thinking.text }),
                },
                finish_reason: null,
              },
            ],
          }),
        ]),
    ...piecesOf(text, pause, content),
    ...(answer.toolCalls ?? []).flatMap((call, index) =>
      argumentPieces(
        argumentsOf(answer, index),
        index === 0 ? answer.toolPause : undefined,
        (part, first) =>
          chunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    first
                      ? {
                          index,
                          id: call.id,
                          type: "function",
                          function: { name: call.name, arguments: part },
                        }
                      : { index, function: { arguments: part } },
                  ],
                },
                finish_reason: null,
              },
            ],
          })
      )
    ),
    chunk({
      choices: [
        {
          index: 0,
          delta: {},
          // A refusal, as chat completions end one: its content filtered.
          finish_reason:
            answer.refused === true
              ? "content_filter"
              : stopOf(answer, ["stop", "length", "tool_calls"]),
        },
      ],
    }),
    ...(noUsage === true
      ? []
      : [
          chunk({
            choices: [],
            usage: {
              prompt_tokens: inputTokens,
              ...(answer.cache === undefined
                ? {}
                : {
                    prompt_tokens_details: {
                      cached_tokens: answer.cache.read,
                      cache_write_tokens: answer.cache.write,
                    },
                  }),
              completion_tokens: outputTokens,
              total_tokens: inputTokens + outputTokens,
              completion_tokens_details: {
                reasoning_tokens: thinking?.tokens ?? 0,
              },
            },
          }),
        ]),
    { data: "[DONE]" },
  ];
};

/** Why a response stopped short, as OpenAI's responses say it; none for one that completed. */
const incompleteOf = ({
  refused,
  truncated,
}: Answer): "content_filter" | "max_output_tokens" | undefined => {
  if (refused === true) {
    return "content_filter";
  }
  return truncated === true ? "max_output_tokens" : undefined;
};

const responsesEvents = (answer: Answer) => {
  const { text, toolCalls, inputTokens, outputTokens, thinking, pause } =
    answer;
  const incomplete = incompleteOf(answer);
  const message = { type: "message", id: "msg_1", role: "assistant" };
  const reasoning = { type: "reasoning", id: "rs_1" };
  const items = [
    ...(thinking === undefined
      ? []
      : [
          {
            added: { ...reasoning, summary: [] },
            deltas: [
              {
                type: "response.reasoning_summary_text.delta",
                summary_index: 0,
                delta: thinking.text,
              },
            ],
            done: {
              ...reasoning,
              summary: [{ type: "summary_text", text: thinking.text }],
            },
          },
        ]),
    ...(text === ""
      ? []
      : [
          {
            added: { ...message, content: [] },
            deltas: [
              {
                type: "response.output_text.delta",
                content_index: 0,
                delta: text,
              },
            ],
            done: {
              ...message,
              content: [{ type: "output_text", text, annotations: [] }],
            },
          },
        ]),
    ...(toolCalls ?? []).map((call, index) => {
      const item = {
        type: "function_call",
        id: `fc_${index}`,
        call_id: call.id,
        name: call.name,
      };
      const args = argumentsOf(answer, index);
      return {
        added: { ...item, arguments: "" },
        deltas: [
          {
            type: "response.function_call_arguments.delta",
            item_id: item.id,
            delta: args,
          },
        ],
        done: { ...item, arguments: args },
      };
    }),
  ];
  return [
    {
      data: {
        type: "response.created",
        response: { id: "resp_1", status: "in_progress" },
      },
    },
    ...items.flatMap(({ added, deltas, done }, index) => [
      {
        data: {
          type: "response.output_item.added",
          output_index: index,
          item: added,
        },
      },
      ...deltas.flatMap((delta) => {
        if (delta.type === "response.output_text.delta") {
          return piecesOf(text, pause, (part) => ({
            data: { ...delta, delta: part, output_index: index },
          }));
        }
        if (delta.type === "response.function_call_arguments.delta") {
          return argumentPieces(
            delta.delta,
            added.type === "function_call" && added.id === "fc_0"
              ? answer.toolPause
              : undefined,
            (part) => ({ data: { ...delta, delta: part, output_index: index } })
          );
        }
        return [{ data: { ...delta, output_index: index } }];
      }),
      {
        data: {
          type: "response.output_item.done",
          output_index: index,
          item: done,
        },
      },
    ]),
    {
      // Cut off at the output cap, or by the content filter, as OpenAI
      // ends such a response.
      data: {
        type:
          incomplete === undefined
            ? "response.completed"
            : "response.incomplete",
        response: {
          id: "resp_1",
          status: incomplete === undefined ? "completed" : "incomplete",
          ...(incomplete === undefined
            ? {}
            : { incomplete_details: { reason: incomplete } }),
          usage: {
            input_tokens: inputTokens,
            input_tokens_details: {
              cached_tokens: answer.cache?.read ?? 0,
              cache_write_tokens: answer.cache?.write ?? 0,
            },
            output_tokens: outputTokens,
            total_tokens: inputTokens + outputTokens,
            output_tokens_details: { reasoning_tokens: thinking?.tokens ?? 0 },
          },
        },
      },
    },
  ];
};

/** Gemini streams content parts, then the finish reason and usage. */
const geminiEvents = ({
  text,
  pause,
  cut,
  toolCalls,
  inputTokens,
  outputTokens,
}: Answer): (StreamEvent | StreamPause)[] => {
  const events = piecesOf(text.slice(0, cut), pause, (part) => ({
    data: {
      candidates: [{ content: { role: "model", parts: [{ text: part }] } }],
    },
  }));
  if (cut === undefined) {
    events.push({
      data: {
        candidates: [
          {
            finishReason: "STOP",
            content: {
              role: "model",
              parts: (toolCalls ?? []).map(({ name, arguments: args }) => ({
                functionCall: { name, args },
                thoughtSignature: "c2lnbmVk",
              })),
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: inputTokens,
          candidatesTokenCount: outputTokens,
          totalTokenCount: inputTokens + outputTokens,
        },
      },
    });
  }
  return events;
};

/**
 * The whole stream `api` sends for `answer`, as text, in its parts either
 * side of each pause (`Answer.pause`), or only its beginning for one that
 * breaks off (`cut`): what a provider's own API answers
 * (test/ai-providers-fake.ts).
 */
export const streamParts = (api: AiProviderApi, answer: Answer): string[] => {
  const { cut } = answer;
  // An answer that breaks off: only the events up to its first text.
  const begun = { ...answer, text: answer.text.slice(0, cut), toolCalls: [] };
  let events: (StreamEvent | StreamPause)[] = [];
  if (api === "google-generative-ai") {
    events = geminiEvents(answer);
  } else if (api === "anthropic-messages") {
    events =
      cut === undefined
        ? anthropicEvents(answer)
        : anthropicEvents(begun).slice(0, 3);
  } else if (api === "openai-completions" || api === "mistral-conversations") {
    events =
      cut === undefined
        ? chatCompletionEvents(answer, api === "mistral-conversations")
        : chatCompletionEvents(begun, api === "mistral-conversations").slice(
            0,
            1
          );
  } else {
    const all: (StreamEvent | StreamPause)[] = responsesEvents(
      cut === undefined ? answer : begun
    );
    const firstText = all.findIndex(
      (item) =>
        "data" in item &&
        JSON.stringify(item.data).includes("response.output_text.delta")
    );
    events = cut === undefined ? all : all.slice(0, firstText + 1);
  }
  const decoder = new TextDecoder();
  const parts = [""];
  for (const item of events) {
    if ("until" in item) {
      parts.push("");
    } else {
      parts[parts.length - 1] += decoder.decode(sse(item));
    }
  }
  return parts;
};

/** The whole stream `api` sends for `answer`, as text (`streamParts`). */
export const streamText = (
  api: Parameters<typeof streamParts>[0],
  answer: Answer
): string => streamParts(api, answer).join("");

/** The events `answer` streams as, by the API the request's path names. */
export const eventsFor = (
  url: string,
  answer: Answer,
  model?: string
): (StreamEvent | StreamPause)[] | undefined => {
  const { cut } = answer;
  // An answer that breaks off: only the events up to its first text.
  const begun = { ...answer, text: answer.text.slice(0, cut), toolCalls: [] };
  const { hostname, pathname } = new URL(url);
  if (pathname.endsWith(":streamGenerateContent")) {
    return geminiEvents(answer);
  }
  if (pathname.endsWith("/messages")) {
    return cut === undefined
      ? anthropicEvents(answer, model)
      : anthropicEvents(begun, model).slice(0, 3);
  }
  if (pathname.endsWith("/chat/completions")) {
    const mistral = hostname === "api.mistral.ai";
    return cut === undefined
      ? chatCompletionEvents(answer, mistral)
      : chatCompletionEvents(begun, mistral).slice(0, 1);
  }
  if (pathname.endsWith("/responses")) {
    return responsesEvents(answer);
  }
  return undefined;
};
