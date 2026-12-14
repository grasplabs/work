import { isExpectedError } from "@grasp-os/shared/errors";
import type { HomePreferences } from "@grasp-os/shared/home-preferences";
import { dismissItemSchema } from "@grasp-os/shared/waiting";
import type { HomeItemStateEntry } from "@grasp-os/shared/waiting";
import { Card } from "@grasp-os/ui/components/card";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { z } from "zod";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { useCore } from "../use-core.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { HomeActionBody } from "./home-action-body.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { HomeBriefBody } from "./home-brief-body.tsx";
import { CardHead } from "./home-card-head.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { CardTools } from "./home-card-tools.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeNoticeBody } from "./home-notice-body.tsx";

// A card on Home: its head (home-card-head.tsx), its body by its kind,
// and at its foot its answers and its own tools (ask in chat, remind me
// later, mark done), with why core refused what was asked at the row's
// end; pressed again, it tries again. Settled, its body folds away and its
// head says in a word what was done, and when: a verdict acts outside
// Grasp and is never undone here, so there is no Undo. Put off until later
// or marked done, its head says so, with Undo, which puts it back; an Undo
// core refused says why beside it.

/** What became of a settled card, in a word: approved, declined or answered. */
export type SettledResult = "approved" | "declined" | "answered";

/** How a card left what waits, this visit. */
export type CardOutcome =
  | { kind: "settled"; result: SettledResult; said: string; at: string }
  | { kind: "setAside"; state: HomeItemStateEntry }
  | {
      kind: "muted";
      rule: string;
      added: boolean;
      preferences: HomePreferences;
      version: number;
      state: HomeItemStateEntry;
    };

/** The kinds of notice of what waits a person may mark done. */
export type DismissibleKind = z.input<typeof dismissItemSchema>["kind"];

/** What a card's body acts with. */
export interface CardAct {
  /** While something of the card's is on its way to core. */
  busy: boolean;
  /** The question was closed by another answer first: nothing more is asked of it. */
  closed: boolean;
  /** Why core refused what was last asked, until it is asked again. */
  problem: string | undefined;
  /** The card's own tools, after the body's answers at its foot. */
  tools: ReactNode;
  /**
   * Gives `work` (a verdict, an answer) to core. Through, the card settles
   * as `result`, saying `said` (the whole of it, with its title, for a
   * screen reader); or, `keep`, it stays, as something of it still waits.
   * Refused, it stays, saying why.
   */
  settle: (
    work: (session: Session) => Promise<unknown>,
    said: string,
    result: SettledResult,
    keep?: boolean
  ) => Promise<void>;
  /** Settled already where it was answered: the card settles as `result`, saying `said`. */
  settled: (said: string, result: SettledResult) => void;
  /** Changed elsewhere, as core said: what waits is read again, saying `said`, the card staying while it still waits. */
  reread: (said: string) => void;
}

/** The kinds whose body draws its own foot: the card's tools stand under it. */
const ownFoot = new Set<HomeItem["subject"]["kind"]>([
  "decision",
  "openQuestion",
  "bindingApproval",
  "everyonesOutcome",
]);

/**
 * Gives `work` to core: what it answered once through, else why it
 * wasn't. Outside components, as the React Compiler can't compile `try`.
 */
const give = async <T,>(
  core: ReturnType<typeof useCore>,
  work: (session: Session) => Promise<T>
): Promise<
  { went: true; value: T } | { went: false; reason: string; closed: boolean }
> => {
  try {
    return { went: true, value: await core.withSession(work) };
  } catch (error) {
    return {
      went: false,
      reason: changeFailureText(error),
      closed: isExpectedError(error) && error.code === "brain.gap_closed",
    };
  }
};

/**
 * Marks `item` done, for the person alone: only a notice of what waits,
 * never what waits on a decision.
 */
const doneCall = (item: HomeItem) => {
  const notice = dismissItemSchema.shape.kind.safeParse(item.subject.kind);
  const itemId = item.id;
  return notice.success
    ? async (session: Session) =>
        await session.waiting.dismiss({ itemId, kind: notice.data })
    : undefined;
};

/**
 * A card on Home. `outcome`: how it left what waits this visit, kept in
 * place; `onOutcome` hears it, as the page reads what waits again.
 */
export const HomeCard = ({
  item,
  directory,
  outcome,
  flash,
  muteFull = false,
  onOutcome,
}: {
  item: HomeItem;
  /** Who and what the read names, by ID. */
  directory: Directory;
  outcome: CardOutcome | undefined;
  /** Its row was just picked: a ring for a moment. */
  flash: boolean;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull?: boolean;
  /** It left what waits (or came back, `undefined`), saying `said`. */
  onOutcome: (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    said: string
  ) => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const titleId = useId();
  const resultId = useId();
  const heading = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [closed, setClosed] = useState(false);
  const { id: itemId, title } = item;
  /** Gives `work` to core, then `after` with its answer; refused, says why. */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    after: (value: T) => Promise<void>
  ): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    const given = await give(core, work);
    if (given.went) {
      await after(given.value);
      // The button pressed went with the body: focus stays on the card.
      heading.current?.focus();
    } else {
      setProblem(given.reason);
      setClosed(given.closed);
    }
    setBusy(false);
  };
  /** Sets the card aside as core keeps it. */
  const setAside = async (state: HomeItemStateEntry) => {
    await onOutcome(
      item,
      { kind: "setAside", state },
      state.status === "dismissed"
        ? t`Marked done: ${title}`
        : t`Put off until later: ${title}`
    );
  };
  const done = doneCall(item);
  const tools = (
    <CardTools
      busy={busy}
      item={item}
      onDone={
        done === undefined
          ? undefined
          : () => {
              void attempt(done, setAside);
            }
      }
      onSnooze={(until) => {
        void attempt(
          async (session) =>
            await session.waiting.snooze({
              itemId,
              snoozeUntil: until.toISOString(),
            }),
          setAside
        );
      }}
    />
  );
  const act: CardAct = {
    busy,
    closed,
    problem,
    tools,
    settle: async (work, said, result, keep = false) => {
      await attempt(work, async () => {
        const at = new Date().toISOString();
        await onOutcome(
          item,
          keep ? undefined : { kind: "settled", result, said, at },
          said
        );
      });
    },
    settled: (said, result) => {
      const at = new Date().toISOString();
      void onOutcome(item, { kind: "settled", result, said, at }, said);
    },
    reread: (said) => {
      void onOutcome(item, undefined, said);
    },
  };
  const mute = (rule: string) => {
    void attempt(
      async (session) => await session.home.muteSimilar({ itemId, rule }),
      async ({ preferences, version, added, updatedAt }) => {
        await onOutcome(
          item,
          {
            kind: "muted",
            rule,
            added,
            preferences,
            version,
            state: { status: "dismissed", updatedAt },
          },
          t`Grasp leaves out “${rule}” from now on.`
        );
      }
    );
  };
  const undo = () => {
    void attempt(
      async (session) => {
        if (outcome?.kind === "muted" && outcome.added) {
          await session.home.setPreferences(
            {
              ...outcome.preferences,
              muteRules: outcome.preferences.muteRules.filter(
                (each) => each !== outcome.rule
              ),
            },
            outcome.version
          );
        }
        await session.waiting.reopen({ itemId });
      },
      async () => {
        await onOutcome(item, undefined, t`Back on Home: ${title}`);
      }
    );
  };
  const open = outcome === undefined;
  // Back among what waits (Bring back, or a reminder come due): what was
  // refused while it was away no longer stands.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setProblem(undefined);
    setClosed(false);
  }
  return (
    <Card asChild padding="none">
      <li
        data-home-item={itemId}
        {...stylex.props(
          cardStyles.card,
          flash && cardStyles.flash,
          arrival.rise
        )}
      >
        {/* Named by what to do while it waits; once it left, by that and what became of it. */}
        <section
          aria-labelledby={open ? titleId : `${titleId} ${resultId}`}
          {...stylex.props(cardStyles.stack)}
        >
          <CardHead
            busy={busy}
            heading={heading}
            item={item}
            onUndo={undo}
            outcome={outcome}
            problem={problem}
            resultId={resultId}
            titleId={titleId}
          />
          <CollapsibleSection open={open} style={cardStyles.under}>
            <div {...stylex.props(cardStyles.body)}>
              {item.body === "action" ? (
                <HomeActionBody act={act} directory={directory} item={item} />
              ) : null}
              {item.body === "decision" ? (
                <HomeDecisionBody act={act} item={item} />
              ) : null}
              {item.body === "notice" ? (
                <HomeNoticeBody act={act} item={item} />
              ) : null}
              {item.body === "brief" && item.subject.kind === "brief" ? (
                <HomeBriefBody
                  act={act}
                  entry={item.subject.entry}
                  item={item}
                  muteFull={muteFull}
                  onMute={mute}
                />
              ) : null}
              {ownFoot.has(item.subject.kind) ? (
                <HomeAnswers act={act} answers={[]} />
              ) : null}
            </div>
          </CollapsibleSection>
        </section>
      </li>
    </Card>
  );
};
