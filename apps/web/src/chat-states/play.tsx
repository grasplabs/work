import type {
  ChatAsked,
  ChatMessage,
  ChatPartial,
} from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import { colors, shadow, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ApprovalCard } from "../chat/approval-card.tsx";
import type { CallState, CardCall } from "../chat/approval-parts.tsx";
import { AskOrCompose } from "../chat/asked-questions.tsx";
import { FailureLine } from "../chat/failure-line.tsx";
import type { PendingQuestion } from "../chat/pending-question.ts";
import { PlanCard } from "../chat/plan-card.tsx";
import { quoteOf, withQuote } from "../chat/quote.ts";
import { ChatThread } from "../chat/thread.tsx";
import * as data from "./fixtures.ts";
import { ask, reply, tool, writing } from "./fixtures.ts";

// A chat that answers by itself, from a script: the real thread, box and
// cards, with nothing behind them, so every movement can be felt. Local
// only, never part of a pull request.

const styles = stylex.create({
  narrow: { width: "26rem", maxWidth: "100%" },
  chat: {
    display: "flex",
    flexDirection: "column",
    height: "40rem",
    maxWidth: "66rem",
    // As the chat's page, for its rail of questions.
    containerName: "chat-page",
    containerType: "inline-size",
    width: "100%",
    marginInline: "auto",
    overflow: "clip",
    borderRadius: space["8"],
    backgroundColor: colors.background,
    boxShadow: shadow.md,
  },
  thread: {
    flexGrow: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    maxWidth: "48rem",
    width: "100%",
    marginInline: "auto",
  },
  foot: {
    boxSizing: "border-box",
    maxWidth: "48rem",
    width: "100%",
    marginInline: "auto",
    paddingInline: space["4"],
    paddingBlockEnd: space["4"],
  },
  box: { maxWidth: "none" },
  tries: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["2"],
    paddingBlockEnd: space["4"],
    minHeight: size.controlSm,
  },
});

type Script =
  | "short"
  | "long"
  | "rounds"
  | "questions"
  | "plan"
  | "ok"
  | "fails";

const scripts: { script: Script; label: string; asks: string }[] = [
  { script: "short", label: "Short answer", asks: "hi" },
  {
    script: "long",
    label: "Long answer",
    asks: "Why is our month-end close slow?",
  },
  {
    script: "rounds",
    label: "Looks things up",
    asks: "Which suppliers are late?",
  },
  {
    script: "questions",
    label: "It asks you",
    asks: "Help me automate something",
  },
  { script: "plan", label: "A plan", asks: "Make something for the close" },
  { script: "ok", label: "Needs your OK", asks: "Remind Ben about invoice 7" },
  { script: "fails", label: "Goes wrong", asks: "And what about October?" },
];

const plan = {
  callId: "plan-1",
  who: "Finance team",
  parts: [
    {
      kind: "app" as const,
      name: "Close overview",
      does: "Shows which invoices are missing and who has them.",
    },
    {
      kind: "workflow" as const,
      name: "Invoice chaser",
      does: "Reminds people every Monday about late invoices.",
    },
  ],
};

const callsFor = (): CardCall[] => [
  {
    id: "call-email",
    where: { name: "Gmail", provider: "gmail", logo: null },
    what: "Send an email",
    draft: {
      kind: "email",
      shown: ["to", "subject", "body"],
      to: ["ben@northwind.test"],
      cc: [],
      bcc: [],
      subject: "Invoice INV-7",
      body: "Hi Ben,\n\nInvoice INV-7 is due on Friday. Could you pay it before then?\n\nThanks,\nSanne",
      places: { subject: ["subject"], body: ["body"] },
    },
    makes: "email",
    editable: true,
    exact: JSON.stringify({
      to: "ben@northwind.test",
      subject: "Invoice INV-7",
      body: "Hi Ben,\n\nInvoice INV-7 is due on Friday. Could you pay it before then?\n\nThanks,\nSanne",
    }),
    technical: "mail.send",
    state: { is: "waiting" },
  },
  {
    id: "call-issue",
    where: { name: "Linear", provider: "linear", logo: null },
    what: "Create issue",
    summary: {
      rows: [
        {
          key: "title",
          label: "Title",
          value: { kind: "text", text: "Check if Northwind paid" },
        },
      ],
      more: 0,
    },
    exact: JSON.stringify({ title: "Check if Northwind paid" }),
    technical: "LINEAR_CREATE_LINEAR_ISSUE",
    state: { is: "waiting" },
  },
];

interface Chat {
  /** One for each question: what comes late for an older one is dropped. */
  turn: number;
  messages: readonly ChatMessage[];
  partial: ChatPartial | null;
  running: boolean;
  pending: PendingQuestion | undefined;
  asking: ChatAsked | undefined;
  planned: boolean;
  calls: readonly CardCall[];
  failed: boolean;
  say: { script: Script; text: string } | undefined;
}

const fresh: Chat = {
  turn: 0,
  messages: [],
  partial: null,
  running: false,
  pending: undefined,
  asking: undefined,
  planned: false,
  calls: [],
  failed: false,
  say: undefined,
};

const wait = async (ms: number): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- a pause of the script
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const thinking =
  "They ask about the close. I should look at what the brain knows first, then compare the last three months.";

type Change = (next: (chat: Chat) => Chat) => void;

const last = (chat: Chat): number => chat.messages.at(-1)?.id ?? 0;
const at = (): string => new Date().toISOString();

const search = tool("t1", "searchBrain", { question: "month-end close" });

/** What Grasp answers, told bit by bit; `change` drops what comes after the person went on. */
const answer = async (
  { script, text }: { script: Script; text: string },
  change: Change,
  gone: () => boolean
): Promise<void> => {
  // Core took the question.
  await wait(260);
  change((chat) => ({
    ...chat,
    pending: undefined,
    running: true,
    messages: [
      ...chat.messages,
      ask(last(chat) + 1, text, {
        at: at(),
        ...(chat.pending === undefined ? {} : { key: chat.pending.key }),
      }),
    ],
  }));
  const end = (words: string, over: Partial<data.Reply> = {}) => {
    change((chat) => ({
      ...chat,
      partial: null,
      running: false,
      messages: [
        ...chat.messages,
        reply(last(chat) + 1, words, { at: at(), ...over }),
      ],
    }));
  };
  // What it looked up came back: that step is kept, and it goes on.
  const found = (step: typeof search) => {
    change((chat) => ({
      ...chat,
      partial: writing({}),
      messages: [
        ...chat.messages,
        reply(last(chat) + 1, "", {
          at: at(),
          reasoning: { text: thinking, ms: 1600 },
          tools: [step],
        }),
        data.result(last(chat) + 2, step.callId, "Found 4 notes"),
      ],
    }));
  };
  const write = async (words: string): Promise<void> => {
    // As a model and the network send it: lumps of any size, now and then
    // a hiccup. The same each time, so a recording compares.
    const lumps = [9, 31, 4, 58, 22, 7, 44, 13, 90, 5, 27, 36];
    const pauses = [40, 70, 30, 160, 50, 90, 40, 260, 60, 110, 45, 80];
    let sent = 0;
    for (let beat = 0; sent < words.length && !gone(); beat += 1) {
      sent = Math.min(words.length, sent + (lumps[beat % 12] ?? 0));
      const so = words.slice(0, sent);
      change((chat) => ({
        ...chat,
        partial: writing({ text: so }),
      }));
      // oxlint-disable-next-line no-await-in-loop -- one after another is the point
      await wait(pauses[beat % 12] ?? 0);
    }
  };
  await wait(script === "short" ? 700 : 900);
  if (script === "short") {
    const words = "Hey! What's up?";
    await write(words);
    end(words);
    return;
  }
  if (script === "long") {
    change((chat) => ({
      ...chat,
      partial: writing({ reasoning: thinking }),
    }));
    await wait(700);
    change((chat) => ({
      ...chat,
      partial: writing({ reasoning: thinking, tools: [search] }),
    }));
    await wait(1600);
    found(search);
    await wait(350);
    await write(data.rich);
    end(data.rich);
    return;
  }
  if (script === "rounds") {
    // Words, then a step, then more words: one answer, told in two goes.
    const first =
      "Let me check last month first.\n\n- Northwind sent theirs on time\n- Contoso did not";
    await write(first);
    change((chat) => ({
      ...chat,
      partial: writing({ text: first, tools: [search] }),
    }));
    await wait(300);
    change((chat) => ({
      ...chat,
      partial: null,
      messages: [
        ...chat.messages,
        reply(last(chat) + 1, first, { at: at(), tools: [search] }),
      ],
    }));
    await wait(1700);
    change((chat) => ({
      ...chat,
      messages: [
        ...chat.messages,
        data.result(last(chat) + 1, search.callId, "Found 4 notes"),
      ],
    }));
    await wait(300);
    const second =
      "Contoso is late for the third month in a row. Their invoices go to an address nobody reads, so I'd ask them to send everything to the finance inbox.";
    await write(second);
    end(second);
    return;
  }
  if (script === "questions") {
    const words = "Happy to. Two quick questions first.";
    await write(words);
    end(words, { asked: data.twoQuestions });
    change((chat) => ({ ...chat, asking: data.twoQuestions }));
    return;
  }
  if (script === "plan") {
    const words = "This is what I'd make.";
    await write(words);
    end(words);
    change((chat) => ({ ...chat, planned: true }));
    return;
  }
  if (script === "ok") {
    change((chat) => ({ ...chat, partial: writing({ tools: [search] }) }));
    await wait(1200);
    found(search);
    await wait(250);
    const words = "I wrote Ben a reminder, and an issue to check it on Friday.";
    await write(words);
    end(words);
    change((chat) => ({ ...chat, calls: callsFor() }));
    return;
  }
  await wait(900);
  change((chat) => ({ ...chat, running: false, partial: null, failed: true }));
};

const nothingHeld = new Map();
const noNames = new Map();
const model = "openai/gpt-6-luna";
const doNothing = (): void => {
  // Nothing is behind this chat.
};

/** What waits for the person under the last answer. */
const Waiting = ({
  chat,
  change,
  send,
}: {
  chat: Chat;
  change: Change;
  send: (script: Script, text: string) => void;
}): ReactNode => {
  if (chat.calls.length > 0) {
    const set = (id: string, state: CallState): void => {
      change((was) => ({
        ...was,
        calls: was.calls.map((call) =>
          call.id === id ? { ...call, state } : call
        ),
      }));
    };
    return (
      <ApprovalCard
        calls={chat.calls}
        onDecide={(decisions) => {
          for (const { id, approve } of decisions) {
            set(id, approve ? { is: "running" } : { is: "declined" });
            if (approve) {
              setTimeout(() => {
                set(id, { is: "done" });
              }, 1400);
            }
          }
        }}
        onDismiss={doNothing}
        pausedBy={undefined}
      />
    );
  }
  return chat.planned ? (
    <PlanCard
      actions={
        <div>
          <Button
            onClick={() => {
              send("short", "Build it");
            }}
          >
            Build it
          </Button>{" "}
          <Button variant="ghost">Change the plan</Button>
        </div>
      }
      plan={plan}
    />
  ) : null;
};

export const PlayedChat = () => {
  const [chat, setChat] = useState<Chat>(fresh);
  const [text, setText] = useState("");
  const room = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const { say } = chat;
  useEffect(() => {
    if (say === undefined) {
      return doNothing;
    }
    let over = false;
    void answer(
      say,
      (next) => {
        if (!over) {
          setChat(next);
        }
      },
      () => over
    );
    return () => {
      over = true;
    };
  }, [say]);
  const send = (script: Script, words: string): void => {
    setText("");
    setChat((was) => ({
      ...was,
      turn: was.turn + 1,
      say: { script, text: words },
      pending: {
        key: crypto.randomUUID(),
        text: words,
        files: [],
        at: at(),
        queues: false,
        mentions: [],
        alreadyQueued: 0,
        owner: "play",
        fromBox: true,
        state: "sending",
      },
      asking: undefined,
      planned: false,
      calls: [],
      failed: false,
    }));
  };
  const working = chat.running || chat.pending !== undefined;
  return (
    <div>
      <div {...stylex.props(styles.tries)}>
        {scripts.map(({ script, label, asks }) => (
          <Button
            disabled={working}
            key={script}
            onClick={() => {
              send(script, asks);
            }}
            size="sm"
            variant="outline"
          >
            {label}
          </Button>
        ))}
        <Button
          disabled={working}
          onClick={() => {
            setChat((was) => ({
              ...fresh,
              turn: was.turn + 1,
              messages: data.longChat,
            }));
          }}
          size="sm"
          variant="outline"
        >
          A long chat
        </Button>
        <Button
          onClick={() => {
            setChat((was) => ({ ...fresh, turn: was.turn + 1 }));
          }}
          size="sm"
          variant="ghost"
        >
          Start over
        </Button>
        <Button
          onClick={() => {
            setNarrow(!narrow);
          }}
          size="sm"
          variant="ghost"
        >
          {narrow ? "Wider" : "Narrower"}
        </Button>
      </div>
      <div
        data-play=""
        ref={room}
        {...stylex.props(styles.chat, narrow && styles.narrow)}
      >
        <div {...stylex.props(styles.thread)}>
          <ChatThread
            chatId="00000000-0000-4000-8000-000000000000"
            compact
            forYou={<Waiting change={setChat} chat={chat} send={send} />}
            held={nothingHeld}
            loaded
            messages={chat.messages}
            onQuote={(quote) => {
              setText((was) => withQuote(quoteOf(was).words, quote));
              requestAnimationFrame(() => {
                room.current
                  ?.querySelector<HTMLElement>('[role="textbox"]')
                  ?.focus();
              });
            }}
            onRetry={doNothing}
            partial={chat.partial}
            pending={chat.pending}
            running={chat.running}
            sourceNames={noNames}
          >
            {chat.failed ? (
              <FailureLine>
                The AI model isn&apos;t responding. Try again later.
              </FailureLine>
            ) : null}
          </ChatThread>
        </div>
        <div {...stylex.props(styles.foot)}>
          <AskOrCompose
            asking={chat.asking}
            busy={false}
            model={model}
            models={[model, "anthropic/claude-opus-5-5"]}
            onAnswer={async (words) => {
              send("short", words);
              return await Promise.resolve(true);
            }}
            onAttach={doNothing}
            onModel={doNothing}
            onSend={() => {
              send("long", text);
            }}
            onStop={() => {
              setChat((was) => ({
                ...was,
                turn: was.turn + 1,
                say: undefined,
                running: false,
                partial: null,
                pending: undefined,
                messages: [
                  ...was.messages,
                  reply(
                    (was.messages.at(-1)?.id ?? 0) + 1,
                    was.partial?.text ?? "",
                    { end: "cancelled" }
                  ),
                ],
              }));
            }}
            onText={setText}
            placeholder="Ask Grasp"
            style={styles.box}
            text={text}
            {...(working ? { answer: "working" as const } : {})}
          />
        </div>
      </div>
    </div>
  );
};
