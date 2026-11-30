import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@grasp-os/ui/components/prompt-input";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { PlayIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { chatPresence } from "../chat/chat-presence.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { FlowCanvas } from "../workflows/canvas/flow-canvas.tsx";
import { FlowPhases } from "../workflows/canvas/flow-phases.tsx";
import { FlowSpine } from "../workflows/canvas/flow-spine.tsx";
import { FlowTree } from "../workflows/canvas/flow-tree.tsx";
import { FlowWrap } from "../workflows/canvas/flow-wrap.tsx";
import {
  samplePhases,
  sampleRun,
  sampleTasks,
} from "../workflows/canvas/sample.ts";
import { stepKinds } from "../workflows/canvas/step-kinds.ts";

// Concepts for the workflow canvas (concept/workflow-canvas only, never
// merged): one sample workflow drawn after Ruben's references, a concept
// a letter (`?c=a`), to choose from.

const styles = stylex.create({
  // Concept B: Grasp's chat on the left, the canvas taking the rest.
  split: { display: "flex", flexGrow: 1, minHeight: 0 },
  chat: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "24rem",
    padding: space["4"],
    gap: space["4"],
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  thread: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["4"],
    overflowY: "auto",
  },
});

/** The concept's bar: its name, Live, and its few actions. */
const Bar = ({ switcher }: { switcher: ReactNode }) => {
  const { t } = useLingui();
  const back = { label: t`Workflows`, to: "/workflows" } as const;
  return (
    <ItemBar
      actions={
        <>
          {switcher}
          <Button size="sm" variant="ghost">{t`Runs`}</Button>
          <Button size="sm" variant="ghost">{t`Settings`}</Button>
          <Button size="sm" variant="outline">
            <Icon icon={PlayIcon} />
            {t`Run`}
          </Button>
          <Button size="sm">{t`Publish`}</Button>
        </>
      }
      back={back}
      name="Client onboarding"
      state={<Badge variant="success">{t`Live`}</Badge>}
    />
  );
};

/** Which concept shows: A, B or C, for the comparison only. */
const Switcher = ({ concept }: { concept: string }) => {
  const navigate = useNavigate();
  return (
    <ToggleGroup
      aria-label="Concept"
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          void navigate({ to: "/workflows/concept", search: { c: value } });
        }
      }}
      size="sm"
      value={[concept]}
    >
      <ToggleGroupItem value="a">A</ToggleGroupItem>
      <ToggleGroupItem value="b">B</ToggleGroupItem>
      <ToggleGroupItem value="c">C</ToggleGroupItem>
      <ToggleGroupItem value="d">D</ToggleGroupItem>
    </ToggleGroup>
  );
};

const starts = "When an email arrives at aanvragen@";

/** Concept B's chat: how the workflow was asked for, and the box to change it. */
const BuilderChat = () => (
  <aside aria-label="Chat" {...stylex.props(styles.chat)}>
    <div {...stylex.props(styles.thread)}>
      <Message align="end">
        <MessageContent>
          When a new client application comes in by email, set them up and send
          a welcome mail once Finance approves.
        </MessageContent>
      </Message>
      <Message status="done">
        <MessageContent>
          <MessageResponse>
            I made **Client onboarding** in three phases: *Intake* reads the
            email and checks a client is named, *Review* reads each document and
            asks Finance to approve, *Welcome* waits for the signed contract and
            sends the welcome email. The last run is waiting for the contract.
          </MessageResponse>
        </MessageContent>
      </Message>
    </div>
    <PromptInput aria-label="Change it">
      <PromptInputBody>
        <PromptInputTextarea
          aria-label="Change it"
          placeholder="Say what should change"
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputSubmit />
      </PromptInputFooter>
    </PromptInput>
  </aside>
);

const ConceptPage = () => {
  const { c } = Route.useSearch();
  const { t, i18n } = useLingui();
  const onAdd = (kind: keyof typeof stepKinds): void => {
    toast(i18n._(stepKinds[kind].add));
  };
  const switcher = <Switcher concept={c} />;
  if (c === "b") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <div {...stylex.props(styles.split)}>
          <BuilderChat />
          <FlowCanvas label={t`Client onboarding`}>
            <FlowPhases
              phases={samplePhases}
              starts={starts}
              states={sampleRun}
              tasks={sampleTasks}
            />
          </FlowCanvas>
        </div>
      </ItemShell>
    );
  }
  if (c === "d") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowWrap
            onAdd={onAdd}
            phases={samplePhases}
            starts={starts}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  if (c === "c") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowTree
            onAdd={onAdd}
            starts={starts}
            states={sampleRun}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  return (
    <ItemShell bar={<Bar switcher={switcher} />}>
      <FlowCanvas label={t`Client onboarding`}>
        <FlowSpine
          onAdd={onAdd}
          onStep={() => {
            // A step opens beside the canvas.
          }}
          starts={starts}
          states={sampleRun}
          tasks={sampleTasks}
        />
      </FlowCanvas>
    </ItemShell>
  );
};

export const Route = createFileRoute("/_shell/workflows/concept")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (search: Record<string, unknown>) => ({
    c: typeof search.c === "string" ? search.c : "a",
  }),
  component: ConceptPage,
});
