import type { ChatMessage, ChatWaits } from "@grasp-os/shared/chat";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { AskOrCompose } from "../chat/asked-questions.tsx";
import { FailureLine } from "../chat/failure-line.tsx";
import { PlanCard } from "../chat/plan-card.tsx";
import { withQuote } from "../chat/quote.ts";
import { ChatSources } from "../chat/sources.tsx";
import { ChatThread } from "../chat/thread.tsx";
import { useWaitingForYou } from "../chat/waiting-for-you.tsx";
import * as cards from "./cards.tsx";
import * as data from "./fixtures.ts";
import { ask, reply, result, tool, when, writing } from "./fixtures.ts";
import { PlayedChat } from "./play.tsx";

// Every state Grasp's chat can be in, on one page, drawn by the real
// components from sample data: the board the chat overhaul is worked on.
// Local only, never part of a pull request.

const styles = stylex.create({
  page: {
    height: "100%",
    overflowY: "auto",
    paddingInline: space["8"],
    paddingBlock: space["8"],
  },
  inner: {
    maxWidth: "70rem",
    marginInline: "auto",
    display: "grid",
    gap: space["16"],
  },
  group: { display: "grid", gap: space["6"] },
  heading: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.headingSm,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  grid: {
    display: "grid",
    gap: space["6"],
    gridTemplateColumns: "repeat(auto-fill, minmax(min(30rem, 100%), 1fr))",
    alignItems: "start",
  },
  state: { display: "grid", gap: space["2"], minWidth: 0 },
  wide: { gridColumn: "1 / -1" },
  frame: {
    minWidth: 0,
    borderRadius: radius.xl,
    boxShadow: size.borderStrong,
    backgroundColor: colors.background,
    paddingBlock: space["4"],
    display: "flex",
    flexDirection: "column",
    minHeight: "6rem",
  },
  // The box on the page itself, as it stands in a chat: no frame round it.
  bare: { minWidth: 0, paddingBlock: space["2"] },
  padded: { paddingInline: space["4"] },
});

/** The board shows states: nothing it holds is sent anywhere. */
const doNothing = (): void => {
  // Nothing to do here.
};

type ThreadProps = ComponentProps<typeof ChatThread>;
const names = new Map([
  ["gmail", { name: "Gmail", provider: "gmail", logo: null }],
  ["linear", { name: "Linear", provider: "linear", logo: null }],
]);

const Thread = ({
  waits,
  ...props
}: Partial<ThreadProps> & {
  messages: readonly ChatMessage[];
  waits?: ChatWaits;
}) => {
  const forYou = useWaitingForYou({
    chatId: "00000000-0000-4000-8000-000000000000",
    waits,
    running: waits !== undefined,
    sourceNames: names,
    onApproved: doNothing,
    onConfirmed: doNothing,
  });
  return (
    <ChatThread
      build={{ model: "model", effort: undefined, onChangePlan: doNothing }}
      chatId="00000000-0000-4000-8000-000000000000"
      compact
      held={new Map()}
      loaded
      onRetry={doNothing}
      partial={null}
      running={false}
      sourceNames={names}
      {...(waits === undefined ? {} : { forYou })}
      {...props}
    />
  );
};

const model = "openai/gpt-6-luna";
const Box = ({
  start = "",
  ...props
}: Partial<ComponentProps<typeof AskOrCompose>> & { start?: string }) => {
  const [text, setText] = useState(start);
  return (
    <div {...stylex.props(styles.padded)}>
      <AskOrCompose
        asking={undefined}
        busy={false}
        model={model}
        models={[model, "anthropic/claude-opus-5-5"]}
        onAnswer={async () => await Promise.resolve(true)}
        onAttach={doNothing}
        onModel={doNothing}
        onSend={doNothing}
        onStop={doNothing}
        onText={setText}
        placeholder="Ask Grasp"
        text={text}
        {...props}
      />
    </div>
  );
};

interface State {
  name: string;
  wide?: boolean;
  show: ReactNode;
}
const s = (name: string, show: ReactNode, wide = false): State => ({
  name,
  show,
  wide,
});

const q = ask(1, "Why is our month-end close slow?");
const done = reply(
  2,
  "Mostly because invoices come in late. Two people then check each one by hand."
);
const thought = {
  reasoning: {
    text: "They ask about the close. I should look at what the brain knows first.",
    ms: 6000,
  },
};
const steps = {
  ...thought,
  tools: [
    tool("t1", "searchBrain", { question: "month-end close" }),
    tool("t2", "readFile", { path: "close.ts" }),
    tool("t3", "remember", {}),
  ],
  code: [
    { callId: "c1", code: "", description: "Comparing the last three months" },
  ],
};
const failed = (failure: NonNullable<data.Reply["failure"]>) => (
  <Thread messages={[q, reply(2, "", { end: "failed", failure })]} />
);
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
      needs: [{ source: "native" as const, provider: "gmail", name: "Gmail" }],
    },
  ],
};
const working = (over: Partial<ThreadProps>) => (
  <Thread messages={[q]} running {...over} />
);

const groups: { name: string; bare?: boolean; states: State[] }[] = [
  {
    name: "Time and place",
    states: [
      s("Loading a chat", <Thread loaded={false} messages={[]} />),
      s(
        "Yesterday, then today",
        <Thread
          messages={[
            ask(1, "Any news on Northwind?", { at: when.yesterday }),
            reply(2, "They paid on Friday.", { at: when.yesterday }),
            ask(3, "Great. And Acme?"),
            reply(4, "Still open."),
          ]}
        />
      ),
      s(
        "An older day",
        <Thread
          messages={[
            ask(1, "Any news on Northwind?", { at: when.week }),
            reply(2, "They paid on Friday.", { at: when.week }),
          ]}
        />
      ),
      s(
        "New since you left",
        <Thread
          messages={[
            q,
            done,
            ask(3, "Keep an eye on it."),
            reply(4, "Two invoices came in this morning."),
          ]}
          newLineBefore={4}
        />
      ),
      s(
        "Earlier messages",
        <Thread
          messages={[q, done]}
          older={{ reading: false, failed: false, onRead: doNothing }}
        />
      ),
      s(
        "Earlier messages, loading",
        <Thread
          messages={[q, done]}
          older={{ reading: true, failed: false, onRead: doNothing }}
        />
      ),
      s(
        "Earlier messages didn't load",
        <Thread
          messages={[q, done]}
          older={{ reading: false, failed: true, onRead: doNothing }}
        />
      ),
    ],
  },
  {
    name: "What you say",
    states: [
      s(
        "Short",
        <Thread messages={[ask(1, "hi"), reply(2, "Hey! What's up?")]} />
      ),
      s(
        "Long",
        <Thread
          messages={[
            ask(
              1,
              "Can you look at the last three closes and tell me where we lost time?\n\nI think it is the approvals, but Ben says the bank lines. Please be honest about what you can't see."
            ),
          ]}
        />
      ),
      s(
        "With files",
        <Thread
          messages={[
            ask(1, "What does this say?", {
              files: [
                {
                  id: "f1",
                  name: "close-november.pdf",
                  type: "pdf",
                  bytes: 182_000,
                  createdAt: when.now,
                },
              ],
            }),
            reply(2, "It lists nine open invoices."),
          ]}
        />
      ),
      s(
        "About words of an answer",
        <Thread
          messages={[
            q,
            done,
            ask(
              3,
              withQuote("Who are they?", "Two people then check each one")
            ),
            reply(4, "Ben and Lisa, both in Finance."),
          ]}
        />
      ),
      s(
        "Queued while Grasp works",
        <Thread
          messages={[q]}
          onSendNow={doNothing}
          partial={writing({ text: "Mostly because invoices come" })}
          queued={[
            { id: "q1", text: "And what about October?" },
            { id: "q2", text: "Only look at Finance." },
          ]}
          running
        />
      ),
      s(
        "Waits for your decision",
        <Thread
          changeWaits
          messages={[q, done]}
          queued={[{ id: "q1", text: "And what about October?" }]}
        />
      ),
      s(
        "Withdrawn by a stop",
        <Thread
          messages={[
            q,
            reply(2, "Mostly because invoices", { end: "cancelled" }),
            {
              id: 3,
              role: "unanswered",
              text: "And what about October?",
              at: when.later,
            },
          ]}
        />
      ),
      s(
        "Your answers to its questions",
        <Thread
          messages={[
            q,
            reply(2, "", { asked: data.twoQuestions }),
            ask(
              3,
              "1. Which process would you like to automate? — Client onboarding\n2. Who should see it? — Finance and Sales"
            ),
            reply(4, "Good. I'll start there."),
          ]}
        />
      ),
    ],
  },
  {
    name: "While Grasp works",
    states: [
      s("Thinking", working({})),
      s(
        "Thinking, its thoughts coming",
        working({
          partial: writing({
            reasoning: "They ask about the close. I should look at",
          }),
        })
      ),
      s(
        "Searching the brain",
        working({
          messages: [
            q,
            reply(2, "", {
              tools: [
                tool("t1", "searchBrain", { question: "month-end close" }),
              ],
            }),
          ],
        })
      ),
      s(
        "Writing a file",
        working({
          partial: writing({
            tools: [tool("t1", "writeFile", { files: { "overview.tsx": "" } })],
          }),
        })
      ),
      s("Checking the app", working({ checking: true, messages: [q, done] })),
      s(
        "AI provider is busy",
        working({ modelWait: { kind: "rate_limited", seconds: 12 } })
      ),
      s(
        "Another model answers",
        working({
          modelWait: { kind: "fallback", model: "anthropic/claude-opus-5-5" },
        })
      ),
      s(
        "Writing its answer",
        working({
          partial: writing({
            text: "Mostly because invoices come in late. Two people then",
          }),
        })
      ),
    ],
  },
  {
    name: "Grasp's answer",
    states: [
      s("Plain", <Thread messages={[q, done]} />),
      s(
        "After thinking and steps",
        <Thread
          messages={[
            q,
            reply(2, "Mostly because invoices come in late.", steps),
            result(3, "t1", "Found 4 notes"),
            result(4, "t2", "Not found", true),
            result(5, "t3", "Saved"),
            result(6, "c1", "ok"),
          ]}
        />
      ),
      s(
        "Everything it can write",
        <Thread messages={[q, reply(2, data.rich)]} />,
        true
      ),
      s(
        "With its sources",
        <Thread
          messages={[q, done]}
          sources={<ChatSources names={names} sources={["gmail", "linear"]} />}
        />
      ),
      s(
        "Saved to memory",
        <Thread
          messages={[
            ask(1, "We close on the fifth."),
            reply(2, "", { tools: [tool("t3", "remember", {})] }),
            {
              id: 3,
              role: "result",
              callId: "t3",
              text: "Saved",
              failed: false,
              at: when.later,
              saved: {
                memory: "00000000-0000-4000-8000-000000000001",
                type: "fact",
                statement: "The month closes on the fifth.",
              },
            },
            reply(4, "Noted."),
          ]}
        />
      ),
    ],
  },
  {
    name: "Tables",
    states: [
      s(
        "With figures",
        <Thread messages={[q, reply(2, data.tables.figures)]} />,
        true
      ),
      s("Short", <Thread messages={[q, reply(2, data.tables.short)]} />, true),
      s("Many columns", <Thread messages={[q, reply(2, data.tables.wide)]} />),
      s("Long words", <Thread messages={[q, reply(2, data.tables.long)]} />),
    ],
  },
  {
    name: "When it ends another way",
    states: [
      s(
        "You stopped it",
        <Thread
          messages={[
            q,
            reply(2, "Mostly because invoices come", { end: "cancelled" }),
          ]}
        />
      ),
      s(
        "Stopped before a word",
        <Thread messages={[q, reply(2, "", { end: "cancelled" })]} />
      ),
      s(
        "Cut off",
        <Thread
          messages={[
            q,
            reply(2, "Mostly because", {
              end: "failed",
              failure: "model.failed",
            }),
          ]}
          onContinue={doNothing}
        />
      ),
      s(
        "Reached its length limit",
        <Thread
          messages={[
            q,
            reply(2, "Mostly because invoices come in late. Two", {
              end: "cut_off",
              ...thought,
            }),
          ]}
          thinkingControl
        />
      ),
      s(
        "Model isn't responding",
        <Thread
          messages={[
            q,
            reply(2, "", {
              end: "failed",
              failure: "model.provider_unavailable",
            }),
          ]}
          onContinue={doNothing}
        />
      ),
      s("Model declined", failed("model.declined")),
      s("Company key refused", failed("model.provider_key_failed")),
      s("AI allowance used up", failed("model.grasp_limit_reached")),
      s("Chat too long", failed("model.context_too_long")),
      s("No AI provider", failed("model.no_provider")),
      s(
        "The question didn't go through",
        <Thread messages={[q]}>
          <FailureLine>
            Grasp can&apos;t be reached right now. Try again.
          </FailureLine>
        </Thread>
      ),
    ],
  },
  {
    name: "When it asks you",
    states: [
      s("One question", <Box asking={data.oneQuestion} />),
      s("Several questions", <Box asking={data.twoQuestions} />),
      s("In your own words", <Box asking={data.openQuestion} />),
      s(
        "A plan to build",
        <Thread
          messages={[
            ask(1, "Make something for the close"),
            reply(2, "This is what I'd make.", { planned: plan }),
          ]}
        />
      ),
      s(
        "A plan, already built",
        <Thread
          messages={[
            ask(1, "Make something for the close"),
            reply(2, "This is what I'd make.", { planned: plan }),
            ask(3, "Build it"),
            reply(4, "It's ready to try."),
          ]}
        />
      ),
      s(
        "A plan that misses a connection",
        <div {...stylex.props(styles.padded)}>
          <PlanCard plan={plan} unmet={plan.parts[1]?.needs ?? []} />
        </div>
      ),
    ],
  },
  {
    name: "When it needs your OK",
    states: [
      s(
        "An email to send",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.email]} />
        </div>
      ),
      s(
        "An email to several people",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.toMany]} />
        </div>
      ),
      s(
        "An email through Outlook",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.outlook]} />
        </div>
      ),
      s(
        "An issue to make",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.issue]} />
        </div>
      ),
      s(
        "An event to make",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.event]} />
        </div>
      ),
      s(
        "A task to add",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.task]} />
        </div>
      ),
      s(
        "Several at once",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[cards.email, cards.issue, cards.event, cards.task]}
          />
        </div>
      ),
      s(
        "A change in an app",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.appWrite]} />
        </div>
      ),
      s(
        "A workflow to start",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.start]} />
        </div>
      ),
      s(
        "A web page to open",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.visit]} />
        </div>
      ),
      s(
        "Several, one with a warning",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.email, cards.appWrite, cards.start]} />
        </div>
      ),
      s(
        "Being sent",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[cards.standing(cards.email, { is: "running" })]}
          />
        </div>
      ),
      s(
        "Sent",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.standing(cards.email, { is: "done" })]} />
        </div>
      ),
      s(
        "Created",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards calls={[cards.standing(cards.issue, { is: "done" })]} />
        </div>
      ),
      s(
        "Declined",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[cards.standing(cards.issue, { is: "declined" })]}
          />
        </div>
      ),
      s(
        "Outcome unknown",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[cards.standing(cards.email, { is: "unknown" })]}
          />
        </div>
      ),
      s(
        "It didn't go through",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[
              cards.standing(
                cards.email,
                { is: "waiting" },
                { failure: "Gmail can't be reached right now. Try again." }
              ),
            ]}
          />
        </div>
      ),
      s(
        "Its details are withheld",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[{ ...cards.bare(cards.email), withheld: "revoked" }]}
          />
        </div>
      ),
      s(
        "Sent, after a reload",
        <div {...stylex.props(styles.padded)}>
          <cards.Cards
            calls={[cards.bare(cards.standing(cards.email, { is: "done" }))]}
          />
        </div>
      ),
      s(
        "Use a connection",
        <Thread
          messages={[q, done]}
          waits={data.waits({ kind: "connection", item: data.connection })}
        />
      ),
      s(
        "Use packages",
        <Thread
          messages={[q, done]}
          waits={data.waits({ kind: "packages", item: data.packages })}
        />
      ),
    ],
  },
  {
    name: "The box you type in",
    bare: true,
    states: [
      s("Empty", <Box />),
      s("With words", <Box start="Why is our month-end close slow?" />),
      s(
        "Several lines",
        <Box
          start={
            "Can you look at the last three closes and tell me where we lost time?\nI think it is the approvals.\nBen says the bank lines."
          }
        />
      ),
      s(
        "With files",
        <Box
          files={[{ id: "f1", name: "close-november.pdf", bytes: 182_000 }]}
          onRemoveFile={doNothing}
          start="What does this say?"
        />
      ),
      s(
        "About words of an answer, in the box",
        <Box
          start={withQuote("Who are they?", "Two people then check each one")}
        />
      ),
      s("Grasp works: Stop", <Box answer="working" />),
      s(
        "Grasp works, you type on",
        <Box answer="working" start="And October?" />
      ),
      s("Sending", <Box busy start="Why is our month-end close slow?" />),
      s(
        "Didn't send",
        <Box
          failure="Grasp can't be reached right now. Your question is kept."
          start="Why is our month-end close slow?"
        />
      ),
      s("Reconnecting", <Box reconnecting />),
      s(
        "A question offered over your draft",
        <Box
          offer={{
            label: "Why is this late?",
            text: "Why is this invoice late?",
            onAdd: doNothing,
            onDismiss: doNothing,
          }}
          start="Half a draft"
        />
      ),
      s("No AI provider", <Box model="" models={[]} />),
      s(
        "Models can't be read",
        <Box
          models={undefined}
          onRetry={doNothing}
          unavailable="Grasp can't read its models right now."
        />
      ),
    ],
  },
];

/** The number the first state of each group has. */
const firstOf = groups.map((_, at) =>
  groups.slice(0, at).reduce((sum, { states }) => sum + states.length, 1)
);

export const ChatStatesBoard = () => (
  <div data-board="" {...stylex.props(styles.page)}>
    <div {...stylex.props(styles.inner)}>
      <PlayedChat />
      {groups.map((group, at) => (
        <section
          data-group={at}
          key={group.name}
          {...stylex.props(styles.group)}
        >
          <h2 {...stylex.props(styles.heading)}>{group.name}</h2>
          <div {...stylex.props(styles.grid)}>
            {group.states.map((state, index) => {
              const number = (firstOf[at] ?? 1) + index;
              return (
                <div
                  data-state={number}
                  key={state.name}
                  {...stylex.props(
                    styles.state,
                    state.wide === true && styles.wide
                  )}
                >
                  <Text
                    color="muted"
                    size="sm"
                  >{`${number}. ${state.name}`}</Text>
                  <div
                    {...stylex.props(
                      group.bare === true ? styles.bare : styles.frame
                    )}
                  >
                    {state.show}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  </div>
);
