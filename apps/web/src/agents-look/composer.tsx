import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  PromptInput,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputBody,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import { Suggestion, Suggestions } from "@grasp-os/ui/components/suggestion";
import { Text } from "@grasp-os/ui/components/text";
import {
  FlaskConicalIcon,
  Icon,
  MailIcon,
  PencilIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { TokenInputValue } from "@ui-sdk/react/token-input";
import { useState } from "react";

import { firstNameOf } from "./drafting.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import type {
  Mail,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";
import { unwaited, useAct } from "./use-act.ts";
import type { Act } from "./use-act.ts";

// Where a person writes to a teammate, in the box Grasp's chat is written
// in: a test email behind its plus, and over it what is worth asking while
// nothing runs. Words that couldn't be sent stay, and so do those begun
// before a test was pasted. One that is paused is woken here first.

const styles = stylex.create({
  root: { gap: space["3"] },
  card: { width: "100%", marginInline: "auto" },
  testing: { width: "100%" },
  testingSays: { flexGrow: 1 },
  bar: {
    justifyContent: "space-between",
    flexWrap: "wrap",
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: colors.muted,
  },
  // Send in the green of the person's own bubble, as the chat has it.
  send: {
    display: "contents",
    "--damsko-info-subtle": colors.bubbleTinted,
    "--damsko-info": colors.mintDeep,
  },
});

/** An email the person pasted: who wrote it isn't known. */
const pasted = (text: string): Mail => ({
  from: "",
  address: "customer@example.com",
  subject: "A customer’s email",
  text,
});

const testSays = "Test with a customer email";

type Writing = "message" | "test";

/** A line in the box's place, where there is nothing to write. */
const Standing = ({
  says,
  action,
}: {
  says: string;
  action?: { words: string; work: () => Promise<void> } | undefined;
}) => {
  const { act, failed } = useAct();
  return (
    <div {...stylex.props(look.stack, styles.root)}>
      <div {...stylex.props(look.row, styles.bar)}>
        <Text as="span" color="muted" size="sm">
          {says}
        </Text>
        {action === undefined ? null : (
          <Button
            onClick={async () => {
              await act(action.work);
            }}
            size="sm"
          >
            {action.words}
          </Button>
        )}
      </div>
      <Failed why={failed} />
    </div>
  );
};

const mailLine = ({ from, subject }: Mail): string =>
  `${firstNameOf(from)}: ${subject}`;

/** The emails to test with, the way to one's own, and, in a preview, a customer who writes. */
const TestMenu = ({
  samples,
  disabled,
  onTest,
  onPaste,
  onInbound,
}: {
  samples: readonly Mail[];
  disabled: boolean;
  onTest: (mail: Mail) => void;
  onPaste: () => void;
  /** None where mail only comes from customers. */
  onInbound: ((mail: Mail) => void) | undefined;
}) => (
  <PromptInputActionMenu>
    <PromptInputActionMenuTrigger aria-label={testSays} />
    <PromptInputActionMenuContent align="start">
      <DropdownMenuGroup>
        <DropdownMenuLabel>{testSays}</DropdownMenuLabel>
        {samples.map((mail) => (
          <PromptInputActionMenuItem
            disabled={disabled}
            icon={FlaskConicalIcon}
            key={mail.subject}
            onSelect={() => {
              onTest(mail);
            }}
          >
            {mailLine(mail)}
          </PromptInputActionMenuItem>
        ))}
        <PromptInputActionMenuItem
          disabled={disabled}
          icon={PencilIcon}
          onSelect={onPaste}
        >
          Paste your own
        </PromptInputActionMenuItem>
      </DropdownMenuGroup>
      {onInbound === undefined ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Let a customer write</DropdownMenuLabel>
            {samples.map((mail) => (
              <PromptInputActionMenuItem
                disabled={disabled}
                icon={MailIcon}
                key={mail.subject}
                onSelect={() => {
                  onInbound(mail);
                }}
              >
                {mailLine(mail)}
              </PromptInputActionMenuItem>
            ))}
          </DropdownMenuGroup>
        </>
      )}
    </PromptInputActionMenuContent>
  </PromptInputActionMenu>
);

/** Says that what is written next is an email to test with. */
const Testing = ({
  disabled,
  onStop,
}: {
  disabled: boolean;
  onStop: () => void;
}) => (
  <PromptInputHeader>
    <div {...stylex.props(look.row, styles.testing)}>
      <span {...stylex.props(look.quietIcon)}>
        <Icon icon={FlaskConicalIcon} />
      </span>
      <Text as="span" color="muted" size="sm" style={styles.testingSays}>
        A test: nothing goes out
      </Text>
      <Button
        aria-label="Stop testing"
        disabled={disabled}
        onClick={onStop}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  </PromptInputHeader>
);

/** What is worth asking now, each sent by a press. */
const Worth = ({
  next,
  starters,
  busy,
  onTest,
  onSay,
}: {
  next: Mail | undefined;
  starters: readonly string[];
  busy: boolean;
  onTest: (mail: Mail) => void;
  onSay: (text: string) => void;
}) => (
  <div {...stylex.props(fadeIn)}>
    <Suggestions aria-label="Worth asking">
      {next === undefined ? null : (
        <Suggestion
          disabled={busy}
          onClick={() => {
            onTest(next);
          }}
          suggestion={testSays}
        >
          <Icon icon={FlaskConicalIcon} />
          {testSays}
        </Suggestion>
      )}
      {starters.map((starter) => (
        <Suggestion
          disabled={busy}
          key={starter}
          onClick={onSay}
          suggestion={starter}
        />
      ))}
    </Suggestions>
  </div>
);

const hintOf = (
  { name, chief }: Teammate,
  writing: Writing,
  says: boolean
): string => {
  if (writing === "test") {
    return "Paste a customer’s email";
  }
  return says || chief ? `Message ${name}` : `Tell ${name} how to work`;
};

const Box = ({
  teammate,
  page: { samples, starters, can },
  port,
  onSent,
}: {
  teammate: Teammate;
  page: TeammatesPage;
  port: TeammatesPort;
  onSent: () => void;
}) => {
  const { id, chief, mood, desk } = teammate;
  const [writing, setWriting] = useState<Writing>("message");
  /** What was begun in each, kept while the other is open. */
  const [begun, setBegun] = useState<Record<Writing, TokenInputValue>>({
    message: [],
    test: [],
  });
  const sending = useAct();
  const pressing = useAct();
  const busy = sending.busy || pressing.busy;
  const say = async (act: Act, text: string) => {
    await act(async () => {
      await port.say({ teammateId: id, text });
      onSent();
    });
  };
  const test = async (act: Act, mail: Mail) => {
    await act(async () => {
      await port.rehearseShadow({ teammateId: id, mail });
      onSent();
    });
  };
  // Each press tries the next one.
  const tried =
    desk?.thread.filter((entry) => entry.kind === "mail" && entry.rehearsal)
      .length ?? 0;
  const next = chief ? undefined : samples[tried % Math.max(samples.length, 1)];
  const hint = hintOf(teammate, writing, can.say);
  const worth = chief ? ["What needs me today?"] : starters;
  return (
    <div {...stylex.props(look.stack, styles.root)}>
      {mood === "working" || writing === "test" ? null : (
        <Worth
          busy={busy}
          next={next}
          onSay={(text) => {
            unwaited(say(pressing.act, text));
          }}
          onTest={(mail) => {
            unwaited(test(pressing.act, mail));
          }}
          starters={can.say ? worth : []}
        />
      )}
      <PromptInput
        aria-label={hint}
        compact={writing === "message"}
        defaultValue={begun[writing]}
        key={writing}
        onSubmit={async ({ text }) => {
          const words = text.trim();
          if (writing === "message") {
            await say(sending.act, words);
            return;
          }
          await test(sending.act, pasted(words));
          setBegun((before) => ({ ...before, test: [] }));
          setWriting("message");
        }}
        onValueChange={(value) => {
          setBegun((before) => ({ ...before, [writing]: value }));
        }}
        style={styles.card}
      >
        {writing === "test" ? (
          <Testing
            disabled={busy}
            onStop={() => {
              setWriting("message");
            }}
          />
        ) : null}
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={hint}
            autoFocus={writing === "test"}
            placeholder={hint}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            {chief || writing === "test" ? null : (
              <TestMenu
                disabled={busy}
                onInbound={
                  can.simulate
                    ? (mail) => {
                        unwaited(
                          pressing.act(async () => {
                            await port.simulateInbound({
                              teammateId: id,
                              mail,
                            });
                            onSent();
                          })
                        );
                      }
                    : undefined
                }
                onPaste={() => {
                  setWriting("test");
                }}
                onTest={(mail) => {
                  unwaited(test(pressing.act, mail));
                }}
                samples={samples}
              />
            )}
          </PromptInputTools>
          <span {...stylex.props(styles.send)}>
            <PromptInputSubmit />
          </span>
        </PromptInputFooter>
      </PromptInput>
      <Failed why={sending.failed ?? pressing.failed} />
    </div>
  );
};

export const Composer = ({
  teammate,
  page,
  port,
  onSent,
  onChat,
}: {
  teammate: Teammate;
  page: TeammatesPage;
  port: TeammatesPort;
  /** Something new is in the thread. */
  onSent: () => void;
  /** To Grasp's own chat, where the Chief of Staff answers for real. */
  onChat: () => Promise<void>;
}) => {
  const { id, name, chief, mood, owner, access } = teammate;
  if (chief && port.mode === "live") {
    return (
      <Standing
        action={{ words: "Open the chat", work: onChat }}
        says={`${name} answers in your chat.`}
      />
    );
  }
  if (!access.canAct) {
    const whose = page.people.find((person) => person.id === owner)?.name;
    return (
      <Standing
        says={
          whose === undefined
            ? "You read along. Only the person it works for decides here."
            : `You read along. Only ${whose} decides here.`
        }
      />
    );
  }
  if (mood === "paused") {
    return (
      <Standing
        action={{
          words: "Wake it up",
          work: async () => {
            await port.resume(id);
          },
        }}
        says={`${name} is paused. Nothing runs.`}
      />
    );
  }
  return <Box onSent={onSent} page={page} port={port} teammate={teammate} />;
};
