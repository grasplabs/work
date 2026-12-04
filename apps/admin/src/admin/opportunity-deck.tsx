/**
 * The opportunity map in an organization's Steps: staff ask the company's
 * own Grasp to write the map and draw every piece of work it rests on
 * (src/clients/opportunity-deck.ts), which takes it some minutes in the
 * background, then download the deck as one HTML file to present, or to
 * print to PDF. Nothing is sent to the company: the file goes to the staff
 * member's browser alone.
 */
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useState } from "react";

import { deckFileFn, deckFn } from "../clients/opportunity-deck-functions.ts";
import type { DeckState } from "../clients/opportunity-deck-functions.ts";
import type { DeckRefusal } from "../clients/opportunity-deck.ts";
import { formatDate } from "./words.ts";

const styles = stylex.create({
  deck: { display: "flex", flexDirection: "column", gap: space["4"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  reasons: { margin: 0, paddingInlineStart: space["5"] },
});

/** How often the page reads where a deck being made stands. */
const pollMs = 15_000;

/** What staff read when the company's Grasp didn't answer, by why. */
const refusals: Readonly<Record<DeckRefusal | "no_deck", string>> = {
  not_deployed:
    "This organization has no Grasp to ask yet: it isn’t deployed, or the admin can’t reach it.",
  shut_out:
    "This organization doesn’t let Grasp staff in. Its admins can turn Grasp staff access back on in its settings.",
  older_release:
    "This organization runs an older release, which lets Grasp’s staff in only while a staff window is open. Deploy a current release to it first.",
  refused: "This organization’s Grasp turned the request away.",
  not_answered:
    "This organization’s Grasp didn’t answer. Try again in a moment.",
  no_deck: "There is no deck yet: make one first.",
};

/** Why the last attempt gave no deck, in the page's words where core gave a code. */
const reasonWords: Readonly<Record<string, string>> = {
  no_kickoff:
    "Bring in the first conversation first: the map starts from what leadership asked.",
  no_opportunities: "Nothing has been drawn from the interviews yet.",
  nothing_drawn:
    "There is nothing to put in the deck yet: no work has been drawn.",
  staff_not_let_in:
    "This organization stopped letting Grasp staff in while it was being made.",
  failed: "Something went wrong while it was being made. Make it again.",
  cut_off: "It stopped before it was done, so it was given up. Make it again.",
  changed:
    "What the map rests on changed since it was made, so it was put away. Make it again.",
  daily_limit:
    "The map was already made as often as it may be in one day. Make it again tomorrow.",
};

/** Saves `html` as the file `name` in the staff member's browser. */
const save = (name: string, html: string): void => {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
};

/** What asking for the deck came to: where it stands, if it answered, and what to show staff. */
const asked = async (
  clientId: string,
  kind: "status" | "make"
): Promise<{ next: DeckState | null; failure: string | null }> => {
  try {
    const next = await deckFn({ data: { clientId, ask: { kind } } });
    return {
      next,
      failure: next.refused === null ? null : refusals[next.refused],
    };
  } catch {
    return { next: null, failure: refusals.not_answered };
  }
};

/** Saves the deck as a file in the staff member's browser: why not, or null once saved. */
const downloaded = async (clientId: string): Promise<string | null> => {
  try {
    const file = await deckFileFn({ data: { clientId } });
    if (file.refused !== null) {
      return refusals[file.refused];
    }
    save(file.name, file.html);
    return null;
  } catch {
    return refusals.not_answered;
  }
};

/** "14:05" from an ISO time, in the staff member's own clock. */
const timeOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Where the deck stands, in a line. */
const Stands = ({
  state,
}: {
  state: Extract<DeckState, { refused: null }>;
}) => {
  if (state.making !== null) {
    return (
      <div {...stylex.props(styles.row)}>
        <Spinner />
        <Text color="muted" size="sm">
          Being made since {timeOf(state.making)}. It takes about ten minutes;
          this page checks by itself.
        </Text>
      </div>
    );
  }
  if (state.madeAt !== null) {
    return (
      <Text color="muted" size="sm">
        Last made on {formatDate(state.madeAt)} at {timeOf(state.madeAt)}.
      </Text>
    );
  }
  return (
    <Text color="muted" size="sm">
      No map made yet.
    </Text>
  );
};

/** Making the opportunity map and downloading its deck. */
export const OpportunityDeck = ({ clientId }: { clientId: string }) => {
  const [state, setState] = useState<DeckState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const ask = useCallback(
    async (kind: "status" | "make"): Promise<void> => {
      const { next, failure: why } = await asked(clientId, kind);
      if (next !== null) {
        setState(next);
      }
      setFailure(why);
    },
    [clientId]
  );
  const making = state?.refused === null && state.making !== null;
  // Looks where it stands on opening, and again every while one is being made: never the deck, which only a download reads.
  useEffect(() => {
    const read = (): void => {
      setTimeout(() => {
        void ask("status");
      }, 0);
    };
    read();
    const timer = making ? setInterval(read, pollMs) : undefined;
    return () => {
      clearInterval(timer);
    };
  }, [making, ask]);
  /** Runs `step`, which never throws, with the buttons held while it runs. */
  const run = async (step: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setFailure(null);
    await step();
    setBusy(false);
  };
  const download = async (): Promise<void> => {
    setFailure(await downloaded(clientId));
  };
  const ready = state?.refused === null ? state : null;
  const made = ready !== null && ready.madeAt !== null;
  return (
    <Part aria-labelledby="opportunity-map">
      <SectionHeader
        description="Written from the kickoff and every interview, with each piece of work drawn as it runs today, what Grasp could take over, and the shorter flow after. It opens in any browser; print it to PDF to share. Nothing is sent to the company."
        id="opportunity-map"
        title="The opportunity map"
        variant="group"
      />
      <div {...stylex.props(styles.deck)}>
        {ready === null ? null : <Stands state={ready} />}
        {ready?.heldBack ? (
          <Alert appearance="subtle" variant="destructive">
            <AlertDescription>
              The last attempt was held back on {formatDate(ready.heldBack.at)}:
              <ul {...stylex.props(styles.reasons)}>
                {/* Reasons may repeat: each by its place, which never moves. */}
                {ready.heldBack.reasons.map((reason, at) => (
                  <li key={at}>{reasonWords[reason] ?? reason}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        <div {...stylex.props(styles.row)}>
          <Button
            disabled={busy || making}
            onClick={() => {
              void run(async () => {
                await ask("make");
              });
            }}
          >
            {made ? "Make it again" : "Make the map"}
          </Button>
          <Button
            disabled={busy || !made}
            onClick={() => {
              void run(download);
            }}
            variant="outline"
          >
            Download the deck
          </Button>
          {busy ? <Spinner /> : null}
        </div>
        {failure === null ? null : (
          <Alert appearance="subtle" variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
      </div>
    </Part>
  );
};
