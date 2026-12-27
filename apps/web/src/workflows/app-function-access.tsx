import type { Permission } from "@grasp-os/shared/permissions";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { nextBindingName } from "../apps/binding-connect.ts";
import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { RunReadFailed } from "./run-detail.tsx";

// Whether a workflow may call the App's function its step names, and the way
// to ask: the workflow's own permission for exactly that function, which an
// admin grants. Only ever asked by a press. Nothing is said once it has it;
// where that can't be read, or asking failed, that is said with a way to try
// again. The step is filled in all the same.

const styles = stylex.create({
  access: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    outline: "none",
  },
});

/** A function of an App, by its stable ID. */
interface AppFunction {
  app: string;
  function: string;
}

/** Access a workflow has, or that was asked for. */
type Standing = Extract<Permission["status"], "active" | "requested">;

/**
 * A name for a permission that starts with `name` and that no other has:
 * the workflow may hold one this person can't see, for an App they can't
 * open, whose name is taken all the same.
 */
const uniqueName = (name: string): string =>
  `${name.slice(0, 40)}_${crypto.randomUUID().slice(0, 8)}`;

/** How access to `called` stands among a workflow's `permissions`: given, asked for, or neither. */
const standing = (
  permissions: readonly Permission[],
  called: AppFunction
): Standing | undefined => {
  const statuses = new Set(
    permissions
      .filter(
        ({ object, actions, chat }) =>
          object.type === "app" &&
          object.appId === called.app &&
          object.function === called.function &&
          actions.includes("call") &&
          chat === null
      )
      .map(({ status }) => status)
  );
  return (["active", "requested"] as const).find((each) => statuses.has(each));
};

export const AppFunctionAccess = ({
  workflow,
  called,
  name,
  locked,
}: {
  workflow: string;
  called: AppFunction;
  /** What the workflow calls the App, which the permission is named after. */
  name: string;
  locked: boolean;
}) => {
  const { t } = useLingui();
  const subject = { type: "workflow", workflowId: workflow } as const;
  const { loaded, again } = useHeldCoreRead(
    `workflow-access:${workflow}`,
    async (session) => await session.permissions.list(subject),
    workflow
  );
  const { busy, failure, run } = useCoreAction();
  // What came of asking, as core answered: no other read has to say it.
  const [answered, setAnswered] = useState<Standing>();
  // Set before React draws `busy`: a second press asks for nothing.
  const asking = useRef(false);
  const line = useRef<HTMLDivElement>(null);
  const stands =
    answered ??
    (loaded?.state === "ready" ? standing(loaded.data, called) : undefined);
  // The button goes once it is asked for: focus stays on what came of it.
  useFocusLanding(answered, () => line.current);
  if (loaded === undefined || stands === "active") {
    return null;
  }
  if (loaded.state !== "ready" && stands === undefined) {
    return (
      <RunReadFailed
        failure={t`Grasp couldn't check access to this App just now.`}
        retry={again}
      />
    );
  }
  const ask = async (): Promise<void> => {
    if (asking.current) {
      return;
    }
    asking.current = true;
    const answer = await run(async (session) => {
      // As it stands now: someone may have asked since this was read, or an
      // earlier press have gone through though its answer never came.
      const now = await session.permissions.list(subject);
      const already = standing(now, called);
      if (already !== undefined) {
        return already;
      }
      await session.permissions.request({
        subject,
        object: { type: "app", appId: called.app, function: called.function },
        actions: ["call"],
        binding: nextBindingName(uniqueName(name), now),
      });
      return "requested";
    });
    asking.current = false;
    // Nothing where it failed: why stays, and so does the way to ask.
    setAnswered(answer);
  };
  return (
    <div>
      <div ref={line} tabIndex={-1} {...stylex.props(styles.access)}>
        <Text as="span" color="muted" size="sm">
          {stands === "requested"
            ? t`Waiting for approval to use this App.`
            : t`This step needs access to this App.`}
        </Text>
        {stands === "requested" ? null : (
          <Button
            disabled={busy || locked}
            focusableWhenDisabled
            onClick={() => {
              void ask();
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {t`Ask for access`}
          </Button>
        )}
      </div>
      <ErrorText>{failure}</ErrorText>
    </div>
  );
};
