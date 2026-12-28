import type {
  BrainForgetPreview,
  BrainForgetTarget,
} from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { Progress } from "@grasp-os/ui/components/progress";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { toast } from "@grasp-os/ui/components/toast";
import {
  colors,
  font,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useLocation,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { createContext, use, useEffect, useState } from "react";
import type { ReactNode } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import { onItsWay } from "../core/newer-build.ts";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";
import { useGrace } from "../hooks/use-grace.ts";

// Taking something out of the brain, the same way wherever it is offered
// (the prototype's `components/brain-forget.tsx`): it asks first and says
// what goes with it, from core's preview, since it can't be brought back.
// After the yes a card at the foot of the page counts five seconds down
// with a way to take it back; only then does core take it out. The Brain's
// layout holds it (`ForgetProvider`), so it counts on from page to page of
// the Brain. Leaving the Brain, or a yes to something else, does it at
// once: the yes was given.

/** How long a removal can be taken back before it is real, in seconds. */
const graceSeconds = 5;

const styles = stylex.create({
  // Each thing the question says on a line of its own.
  line: { display: "block" },
  lines: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  failure: { display: "block", color: colors.destructive },
  card: {
    position: "fixed",
    insetInline: space["4"],
    insetBlockEnd: space["6"],
    zIndex: 50,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    boxSizing: "border-box",
    maxWidth: `calc(6 * ${space["16"]})`,
    marginInline: "auto",
    padding: space["3"],
    borderRadius: radius.base,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
  },
  said: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** Whether the person may take things out of the brain: the company's admins, as core decides it. */
export const useCanForget = (): boolean => {
  const { identity } = useRouteContext({ from: "/_shell" });
  return isAdmin(identity.role);
};

/** What is asked about: the target, what to call it, and what core said goes with it. */
interface Asking {
  target: BrainForgetTarget;
  what: string;
  /** The page it was asked on: gone with it. */
  at: string;
  preview?: BrainForgetPreview;
  failure?: string;
}

/** Whether both name the same source, or the same things said. */
const isSame = (one: BrainForgetTarget, other: BrainForgetTarget): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

/** Whether the page of the source `target` names is the one open. */
const isOpen = (router: AnyRouter, target: BrainForgetTarget): boolean =>
  "source" in target &&
  router.state.matches.some(
    ({ routeId, params }) =>
      routeId === "/_shell/brain/$noteId" &&
      "noteId" in params &&
      params.noteId === target.source
  );

/**
 * Takes `target` out of the brain for good, then reads the brain again as
 * core has it now, taken out or not. Where core didn't, a toast says so,
 * whichever page is open by then. Once a source is gone its page is too:
 * back to the brain, if it is still the one open.
 */
const takeOut = async (
  core: CoreConnection,
  router: AnyRouter,
  target: BrainForgetTarget
): Promise<void> => {
  let gone = true;
  try {
    await core.withSession(
      async (session) => await session.brain.forget(target)
    );
  } catch (error) {
    gone = false;
    toast.error(changeFailureText(error));
  }
  await router.invalidate({ sync: true });
  if (gone && isOpen(router, target)) {
    await router.navigate({ to: "/brain" });
  }
};

/** Whether the question still waits for core to say what goes with it. */
const readingPreview = (asking: Asking | null): boolean =>
  asking !== null &&
  asking.preview === undefined &&
  asking.failure === undefined;

/** The card at the foot of the page while a removal can still be taken back. */
const UndoCard = ({ left, onUndo }: { left: number; onUndo: () => void }) => {
  const { t } = useLingui();
  return (
    <output {...stylex.props(styles.card)}>
      <span {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.said)}>
          <Trans>Removed from the brain</Trans>
        </span>
        <Button onClick={onUndo} size="sm" variant="ghost">
          {t({
            message: "Undo",
            context: "take a removal back before it happens",
          })}
        </Button>
      </span>
      <Progress
        aria-label={t`Time left to undo`}
        size="sm"
        value={(left / graceSeconds) * 100}
      />
    </output>
  );
};

type Ask = (target: BrainForgetTarget, what: string) => void;

const ForgetContext = createContext<Ask | null>(null);

/** Opens the question that takes a target, named `what`, out of the brain, on any page of the Brain. */
export const useForget = (): Ask => {
  const ask = use(ForgetContext);
  if (ask === null) {
    throw new Error("useForget is for the Brain's pages, inside its layout");
  }
  return ask;
};

/** Holds the question and the removal on its way for the Brain's pages, `children`. */
export const ForgetProvider = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const at = useLocation({ select: ({ pathname }) => pathname });
  const [asking, setAsking] = useState<Asking | null>(null);
  if (asking !== null && asking.at !== at) {
    setAsking(null);
  }
  const take = (target: BrainForgetTarget): void => {
    void takeOut(core, router, target);
  };
  const { held, hold, undo } = useGrace<BrainForgetTarget>({
    seconds: graceSeconds,
    go: take,
    goOnLeave: take,
  });

  // Counting down to a removal: no navigation loads the page anew
  // meanwhile (core/newer-build.ts), which would only ask them to stay.
  const counting = held !== null;
  useEffect(() => (counting ? onItsWay() : undefined), [counting]);

  /** Reads what goes with `target` from core, into the question while it still asks about it. */
  const preview = async (target: BrainForgetTarget): Promise<void> => {
    let said: Pick<Asking, "preview" | "failure">;
    try {
      said = {
        preview: await core.withSession(
          async (session) => await session.brain.forgetPreview(target),
          undefined,
          { repeatable: true }
        ),
      };
    } catch (error) {
      said = { failure: failureText(error) };
    }
    setAsking((now) => (now?.target === target ? { ...now, ...said } : now));
  };

  const ask: Ask = (target, what) => {
    setAsking({ target, what, at });
    void preview(target);
  };

  /** The yes to `target`: anything else still counting down is taken out now, the same counts anew. */
  const remove = (target: BrainForgetTarget): void => {
    if (held !== null && !isSame(held.value, target)) {
      take(held.value);
    }
    hold(target);
    setAsking(null);
  };

  const what = asking?.what ?? "";
  /** How many things were said in a source, which go with it. */
  const statements =
    asking !== null && "source" in asking.target
      ? (asking.preview?.statements.length ?? 0)
      : 0;
  return (
    // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
    <ForgetContext value={ask}>
      {children}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setAsking(null);
          }
        }}
        open={asking !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Remove ${what} from the brain?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <span {...stylex.props(styles.lines)}>
                <span {...stylex.props(styles.line)}>
                  <Trans>
                    It is gone for good and cannot be brought back. The audit
                    trail keeps that it was removed and by whom, never what it
                    was.
                  </Trans>
                </span>
                {statements > 0 ? (
                  <span {...stylex.props(styles.line)}>
                    {t`${plural(statements, { one: "# thing that was said in it goes with it.", other: "# things that were said in it go with it." })}`}
                  </span>
                ) : null}
                {asking?.failure === undefined ? null : (
                  <span {...stylex.props(styles.failure)}>
                    {asking.failure}
                  </span>
                )}
                {/* While core says what goes with it, the answer that removes it waits. */}
                {readingPreview(asking) ? (
                  <Spinner aria-label={t`Loading`} />
                ) : null}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction variant="outline">{t`Keep it`}</AlertDialogAction>
            <AlertDialogAction
              disabled={asking?.preview === undefined}
              onClick={() => {
                if (asking?.preview !== undefined) {
                  remove(asking.target);
                }
              }}
              variant="destructive"
            >
              {t`Remove it`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {held === null ? null : <UndoCard left={held.left} onUndo={undo} />}
    </ForgetContext>
  );
};
