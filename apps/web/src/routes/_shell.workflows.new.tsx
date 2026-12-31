import { canBuild } from "@grasp-os/shared/roles";
import { stephen } from "@grasp-os/souls/design";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  PlayIcon,
  PlusIcon,
  SplitIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { openChat } from "../chat/chat-layout.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { useCreationChat } from "../chat/use-creation-chat.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { BlueprintCanvas } from "../frame/blueprint-canvas.tsx";
import { CanvasBar } from "../frame/canvas-bar.tsx";
import { ItemShell } from "../frame/item-shell.tsx";
import { SoulFigure } from "../souls/soul-figure.tsx";
import { exampleSource, exampleTitle } from "../workflows/example-workflow.ts";

// A new workflow: told to Grasp in the chat beside it, which plans it with
// the person, or started on the canvas by hand, empty or from an example,
// in one press. It is named where it stands afterwards, in its bar.

const styles = stylex.create({
  stephen: { width: space["20"], height: space["20"] },
  start: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    alignItems: "center",
    maxWidth: "28rem",
  },
  buttons: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexWrap: "wrap",
    justifyContent: "center",
  },
  flow: { display: "flex", alignItems: "center", flexShrink: 0 },
  node: {
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    width: space["12"],
    height: space["12"],
    color: colors.pine,
  },
  edge: {
    backgroundColor: colors.border,
    width: "min(2rem, 5vw)",
    height: size.hairline,
  },
});

/** What a workflow is, drawn small: something starts it, Grasp works, a path is taken, a person decides. */
const Sketch = () => (
  <div aria-hidden="true" {...stylex.props(styles.flow)}>
    <span {...stylex.props(styles.node)}>
      <Icon icon={PlayIcon} />
    </span>
    <span {...stylex.props(styles.edge)} />
    <span {...stylex.props(styles.stephen)}>
      <SoulFigure design={stephen} size="fill" still />
    </span>
    <span {...stylex.props(styles.edge)} />
    <span {...stylex.props(styles.node)}>
      <Icon icon={SplitIcon} />
    </span>
    <span {...stylex.props(styles.edge)} />
    <span {...stylex.props(styles.node)}>
      <Icon icon={UsersIcon} />
    </span>
  </div>
);

const NewWorkflow = () => {
  const { t, i18n } = useLingui();
  const { chat } = Route.useSearch();
  const { open, instruction, running } = useCreationChat("workflow", chat);
  const { asked, modelsUnavailable } = useGlobalChat();
  const navigate = useNavigate();
  const { busy, run, failure } = useCoreAction();
  const example = i18n._(exampleTitle);
  // The example's workflow, made but still empty as its steps weren't saved:
  // another press fills it in rather than make a second one.
  const [unfilled, setUnfilled] = useState<string>();
  const start = async (from: "blank" | "example"): Promise<void> => {
    const fromExample = from === "example";
    const made = fromExample ? unfilled : undefined;
    const id =
      made ??
      (await run(async (session) => {
        const created = await session.workflowResources.create(
          // Its name for good, in core's letters; people read its title.
          `workflow-${crypto.randomUUID()}`,
          fromExample ? example : t`Untitled workflow`
        );
        return created.id;
      }));
    if (id === undefined) {
      return;
    }
    if (fromExample) {
      const saved = await run(
        async (session) =>
          await session.workflowResources.edit(id, {
            revision: 0,
            source: exampleSource(i18n),
          })
      );
      if (saved === undefined) {
        setUnfilled(id);
        return;
      }
    }
    await navigate({
      to: "/workflows/$workflow",
      params: { workflow: id },
      replace: true,
    });
  };
  const off = busy || running;
  return (
    <ItemShell
      bar={
        <CanvasBar
          back={{ label: t`Workflows`, to: "/workflows" }}
          name={t`New workflow`}
        />
      }
    >
      <BlueprintCanvas
        hint={
          instruction === undefined
            ? t`What should this workflow do?`
            : undefined
        }
        sketch={<Sketch />}
      >
        <div {...stylex.props(styles.start)}>
          <Text color="muted">
            {instruction ??
              t`Describe what starts it and what should happen next in chat. Grasp will suggest a plan for you to review.`}
          </Text>
          <div {...stylex.props(styles.buttons)}>
            {instruction !== undefined && open ? null : (
              <Button
                // Open already, the chat says itself why it has no box.
                disabled={open && modelsUnavailable?.why === "provider"}
                onClick={() => {
                  openChat();
                  // The cursor goes to its box, whether it was open or not.
                  if (instruction === undefined) {
                    asked();
                  }
                }}
              >
                {instruction === undefined ? t`Describe in chat` : t`Open chat`}
              </Button>
            )}
            <Button
              disabled={off}
              onClick={() => {
                void start("blank");
              }}
              variant="outline"
            >
              <Icon icon={PlusIcon} />
              {t`Start from scratch`}
            </Button>
            <Button
              disabled={off}
              onClick={() => {
                void start("example");
              }}
              variant="outline"
            >
              {t`Try an example: ${example}`}
            </Button>
          </div>
          <ErrorText>{failure}</ErrorText>
        </div>
      </BlueprintCanvas>
    </ItemShell>
  );
};

export const Route = createFileRoute("/_shell/workflows/new")({
  staticData: { chat: chatPresence.docked },
  validateSearch: (search: Record<string, unknown>): { chat?: string } => ({
    chat:
      typeof search.chat === "string" && search.chat ? search.chat : undefined,
  }),
  beforeLoad: ({ context: { identity } }) => {
    if (!canBuild(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/workflows", replace: true });
    }
  },
  component: NewWorkflow,
});
