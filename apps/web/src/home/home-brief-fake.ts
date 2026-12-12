import { homeBriefErrors } from "@grasp-os/shared/home-brief";
import type {
  HomeBriefCard,
  HomeBriefView,
  HomePreferences,
} from "@grasp-os/shared/home-brief";

// The person's Home brief as a fake core keeps it, for Home's tests
// (home-harness.tsx): the notices it holds, what each call was asked, and
// a refresh that runs until the brief is read once more, then is written
// with `written` replacing open notices; refused within the cooldown when `cooldown`.

/** What each of the brief's calls was asked. */
export interface BriefAsked {
  refresh: number;
  savePreferences: unknown[];
  setFeedback: { cardId: string; feedback: unknown; muteRule?: string }[];
  snooze: unknown[];
  dismiss: unknown[];
  reopen: unknown[];
}

const noPreferences: HomePreferences = {
  enabledConnectionIds: [],
  focusRules: [],
  muteRules: [],
};

/** A fake core's `session.home`, and what it was asked. */
export const fakeBrief = ({
  cards = [],
  written = [],
  cooldown = false,
  readInterrupted = false,
  preferences = noPreferences,
}: {
  cards?: HomeBriefCard[];
  /** What a refresh writes. */
  written?: HomeBriefCard[];
  cooldown?: boolean;
  readInterrupted?: boolean;
  preferences?: HomePreferences;
}) => {
  let kept = cards;
  let chosen = preferences;
  let runStatus: HomeBriefView["runStatus"] =
    cards.length === 0 ? "idle" : "ready";
  const asked: BriefAsked = {
    refresh: 0,
    savePreferences: [],
    setFeedback: [],
    snooze: [],
    dismiss: [],
    reopen: [],
  };
  const view = (): HomeBriefView => ({
    dayKey: "2026-11-17",
    runStatus,
    summaryText: null,
    cards: kept,
    lastRefreshAt: null,
    nextRefreshAt: null,
    preferences: chosen,
  });
  /** Changes card `cardId` as core keeps it, and answers it. */
  const change = async (
    cardId: string,
    patch: Partial<HomeBriefCard>
  ): Promise<HomeBriefCard> => {
    kept = kept.map((card) =>
      card.id === cardId ? { ...card, ...patch } : card
    );
    const card = kept.find(({ id }) => id === cardId);
    if (card === undefined) {
      throw homeBriefErrors.create("home.card_not_found");
    }
    return await Promise.resolve(card);
  };
  const home = {
    read: async () => {
      if (runStatus === "running") {
        runStatus = "ready";
        kept = [...written, ...kept.filter(({ status }) => status !== "open")];
        if (readInterrupted) {
          throw new Error("Read interrupted");
        }
        return await Promise.resolve({ ...view(), runStatus: "running" });
      }
      return await Promise.resolve(view());
    },
    refresh: async () => {
      asked.refresh += 1;
      await Promise.resolve();
      if (cooldown) {
        throw homeBriefErrors.create("home.refresh_cooldown");
      }
      runStatus = "running";
      return view();
    },
    savePreferences: async (next: HomePreferences) => {
      asked.savePreferences.push(next);
      chosen = next;
      return await Promise.resolve(chosen);
    },
    setFeedback: async (input: {
      cardId: string;
      feedback: "up" | "down" | null;
      muteRule?: string;
    }) => {
      asked.setFeedback.push(input);
      if (input.muteRule !== undefined) {
        chosen = {
          ...chosen,
          muteRules: [...chosen.muteRules, input.muteRule],
        };
      }
      await change(input.cardId, { feedback: input.feedback });
      return { feedback: input.feedback, preferences: chosen };
    },
    snooze: async (input: { cardId: string; snoozeUntil: string }) => {
      asked.snooze.push(input);
      return await change(input.cardId, {
        status: "snoozed",
        snoozeUntil: input.snoozeUntil,
      });
    },
    dismiss: async (input: { cardId: string }) => {
      asked.dismiss.push(input);
      return await change(input.cardId, { status: "dismissed" });
    },
    reopen: async (input: { cardId: string }) => {
      asked.reopen.push(input);
      return await change(input.cardId, { status: "open", snoozeUntil: null });
    },
  };
  return { home, asked };
};
