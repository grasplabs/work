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
import { useRouteContext, useRouter } from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { failureText } from "../error-words.ts";
import { onItsWay } from "../newer-build.ts";
import { useCore } from "../use-core.ts";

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
  preview?: BrainForgetPreview;
  failure?: string;
}

/** A removal on its way: the target and the seconds left to take it back. */
interface Going {
  target: BrainForgetTarget;
  left: number;
}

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
const UndoCard = ({ going, onUndo }: { going: Going; onUndo: () => void }) => {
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
        value={(going.left / graceSeconds) * 100}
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
  const [asking, setAsking] = useState<Asking | null>(null);
  const [going, setGoing] = useState<Going | null>(null);
  // What was said yes to and not yet taken out.
  const pending = useRef<BrainForgetTarget | null>(null);

  // A second at a time; after the last one it is taken out.
  useEffect(() => {
    const timer =
      going === null
        ? undefined
        : setTimeout(() => {
            if (going.left > 1) {
              setGoing({ ...going, left: going.left - 1 });
              return;
            }
            pending.current = null;
            setGoing(null);
            void takeOut(core, router, going.target);
          }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [going, core, router]);

  // Counting down to a removal: no navigation loads the page anew
  // meanwhile (newer-build.ts), which would skip the removal below.
  const counting = going !== null;
  useEffect(() => (counting ? onItsWay() : undefined), [counting]);

  // The Brain is left while a removal is on its way: it happens now.
  useEffect(
    () => () => {
      const target = pending.current;
      if (target !== null) {
        pending.current = null;
        void takeOut(core, router, target);
      }
    },
    [core, router]
  );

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
    setAsking({ target, what });
    void preview(target);
  };

  /** The yes to `target`; one still counting down is taken out now. */
  const remove = (target: BrainForgetTarget): void => {
    if (pending.current !== null) {
      void takeOut(core, router, pending.current);
    }
    pending.current = target;
    setGoing({ target, left: graceSeconds });
    setAsking(null);
  };

  const what = asking?.what ?? "";
  /** What was said in a source, which goes with it. */
  const said =
    asking !== null && "source" in asking.target
      ? (asking.preview?.statements ?? [])
      : [];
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
                {said.length > 0 ? (
                  <span {...stylex.props(styles.line)}>
                    {t`${plural(said.length, { one: "# thing that was said in it goes with it.", other: "# things that were said in it go with it." })}`}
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
      {going === null ? null : (
        <UndoCard
          going={going}
          onUndo={() => {
            pending.current = null;
            setGoing(null);
          }}
        />
      )}
    </ForgetContext>
  );
};
