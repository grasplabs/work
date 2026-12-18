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
import { useState } from "react";

import { firstNameOf } from "./drafting.ts";
import { look } from "./look-styles.ts";
import type { Mail, Teammate } from "./teammates.ts";

// Where a person writes to a teammate: one rounded line, a test email
// behind its plus, and over it what is worth asking while nothing runs. A
// teammate that sleeps is woken here first.

const styles = stylex.create({
  root: { gap: space["3"] },
  card: { width: "100%", marginInline: "auto" },
  testing: { width: "100%" },
  testingSays: { flexGrow: 1 },
  asleep: {
    justifyContent: "space-between",
    paddingBlock: space["2"],
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.full,
    backgroundColor: colors.muted,
  },
});

/** An email the person pasted: who wrote it isn't known. */
const pasted = (text: string): Mail => ({
  from: "",
  address: "",
  subject: "A customer’s email",
  text,
});

const testSays = "Test with a customer email";

const Asleep = ({
  name,
  onWake,
}: {
  name: string;
  /** None for a teammate that isn't the person's. */
  onWake: (() => void) | undefined;
}) => (
  <div {...stylex.props(look.row, styles.asleep)}>
    <Text as="span" color="muted" size="sm">
      {`${name} is asleep. Nothing runs.`}
    </Text>
    {onWake === undefined ? null : (
      <Button onClick={onWake} size="sm">
        Wake it up
      </Button>
    )}
  </div>
);

/** The emails to test with, and the way to one's own. */
const TestMenu = ({
  samples,
  onTest,
  onPaste,
}: {
  samples: readonly Mail[];
  onTest: (mail: Mail) => void;
  onPaste: () => void;
}) => (
  <PromptInputActionMenu>
    <PromptInputActionMenuTrigger aria-label={testSays} />
    <PromptInputActionMenuContent align="start">
      <DropdownMenuGroup>
        <DropdownMenuLabel>{testSays}</DropdownMenuLabel>
        {samples.map((mail) => (
          <PromptInputActionMenuItem
            icon={MailIcon}
            key={mail.subject}
            onSelect={() => {
              onTest(mail);
            }}
          >
            {`${firstNameOf(mail.from)}: ${mail.subject}`}
          </PromptInputActionMenuItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <PromptInputActionMenuItem icon={PencilIcon} onSelect={onPaste}>
        Paste your own
      </PromptInputActionMenuItem>
    </PromptInputActionMenuContent>
  </PromptInputActionMenu>
);

/** Says that what is written next is an email to test with. */
const Testing = ({ onStop }: { onStop: () => void }) => (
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
        onClick={onStop}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  </PromptInputHeader>
);

export const Composer = ({
  teammate: { name, mood, thread },
  own,
  samples,
  onSay,
  onTest,
  onWake,
}: {
  teammate: Teammate;
  own: boolean;
  samples: readonly Mail[];
  onSay: (text: string) => void;
  onTest: (mail: Mail) => void;
  onWake: () => void;
}) => {
  const [pasting, setPasting] = useState(false);
  if (mood === "paused") {
    return <Asleep name={name} onWake={own ? onWake : undefined} />;
  }
  // Each press tries the next one.
  const tried = thread.filter(({ kind }) => kind === "mail").length;
  const next = samples[tried % Math.max(samples.length, 1)];
  const hint = pasting ? "Paste a customer’s email" : `Message ${name}`;
  return (
    <div {...stylex.props(look.stack, styles.root)}>
      {own && next !== undefined && mood !== "working" && !pasting ? (
        <div {...stylex.props(fadeIn)}>
          <Suggestions aria-label="Worth asking">
            <Suggestion
              onClick={() => {
                onTest(next);
              }}
              suggestion={testSays}
            >
              <Icon icon={FlaskConicalIcon} />
              {testSays}
            </Suggestion>
            <Suggestion
              onClick={onSay}
              suggestion="Send Brightwater a follow-up"
            />
          </Suggestions>
        </div>
      ) : null}
      <PromptInput
        aria-label={hint}
        compact={!pasting}
        key={pasting ? "test" : "message"}
        onSubmit={({ text }) => {
          const words = text.trim();
          if (words === "") {
            return;
          }
          if (pasting) {
            setPasting(false);
            onTest(pasted(words));
          } else {
            onSay(words);
          }
        }}
        style={styles.card}
      >
        {pasting ? (
          <Testing
            onStop={() => {
              setPasting(false);
            }}
          />
        ) : null}
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={hint}
            autoFocus={pasting}
            placeholder={hint}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            {own && !pasting ? (
              <TestMenu
                onPaste={() => {
                  setPasting(true);
                }}
                onTest={onTest}
                samples={samples}
              />
            ) : null}
          </PromptInputTools>
          <PromptInputSubmit />
        </PromptInputFooter>
      </PromptInput>
    </div>
  );
};
