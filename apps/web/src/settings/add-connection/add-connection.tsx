// Add connection: adding one of many providers, after Capy's "Add a connection" sheet. A trigger opens
// a wide sheet along the end: its title and close, a search field, then the providers in groups
// (the groups are data), two tiles to a row, one on a phone. Each tile is the provider's mark in its
// square, its name and its host, muted. A tile already connected ends in a quiet "Add another"; a
// tile that opens the key step ends in a chevron. Choosing one moves the sheet to its key step: back,
// the tile as its head, the key (masked, show and hide, Paste), a name if `nameField`, the link to where
// keys are made, and Cancel and Connect. The host checks the key: `onConnect` resolves, and the step
// says it connected, or rejects, and the key is cleared and the reason stands under it.
//
//   <AddConnection groups={groups} onConnect={async ({ provider, key, name }) => { await core.add(provider, key, name); }} />
//
// Its words are Lingui's (words.ts), any of them the host's own instead (`words`). The old
// library's Add connection; Damsko has none (the rename map's "add-connection →
// apps/web/src/settings/add-connection/"), so it is Settings' own, of Damsko's parts.

import { Button } from "@grasp-os/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@grasp-os/ui/components/sheet";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { KeyStep, readClipboard, StepFoot } from "./key-step.tsx";
import type { KeyStepValues } from "./key-step.tsx";
import type {
  AddConnectionChoice,
  AddConnectionGroup,
  AddConnectionProvider,
  AddConnectionStatus,
} from "./model.ts";
import { ConnectionSearch, ConnectionTiles, TILE } from "./tiles.tsx";
import { useAddConnectionWords } from "./words.ts";
import type { AddConnectionWords } from "./words.ts";

/** Every prop an AddConnection takes. */
export interface AddConnectionProps {
  /** The providers, in groups under their headings ("API keys"), in order. */
  groups: readonly AddConnectionGroup[];
  /**
   * Checks and adds the key. Resolve when it works, `quiet` where the host says how it went
   * itself: the sheet then closes without saying it connected. Reject with an Error whose message
   * is the provider's reason, or with nothing for "That key didn't work".
   */
  onConnect: (choice: AddConnectionChoice) => Promise<{ quiet: boolean }>;
  /** A tile with `opens="host"` was chosen: the sheet closes, and the host opens its own way in. */
  onSelect?: (provider: string) => void;
  /** Open now. Pass it with `onOpenChange` to open and close the sheet yourself. */
  open?: boolean;
  /** Open when the page loads. @default false */
  defaultOpen?: boolean;
  /** Runs when the sheet opens or closes. */
  onOpenChange?: (open: boolean) => void;
  /** Any of the words, in place of the English ones. */
  words?: Partial<AddConnectionWords>;
  /** Ask for an optional name for the key, handed to `onConnect`. Give it only where the host keeps the name. @default false */
  nameField?: boolean;
}

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  // The panel's own column: the search, the body and the foot one under another.
  contents: { display: "contents" },
  // A view arriving: a short fade up, within the ui time, at once with reduced motion.
  view: {
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
});

const empty: KeyStepValues = {
  key: "",
  name: "",
  address: "",
  outputLimit: null,
};

/** Runs the host's connect: what it answered when it worked, else what it threw. */
const attempt = async (
  onConnect: AddConnectionProps["onConnect"],
  choice: AddConnectionChoice
): Promise<{ quiet: boolean } | { refused: unknown }> => {
  try {
    return await onConnect(choice);
  } catch (error) {
    return { refused: error };
  }
};

/** A refusal's words: the provider's reason, or the component's own. */
const reasonOf = (refusal: unknown, fallback: string) =>
  refusal instanceof Error && refusal.message !== ""
    ? refusal.message
    : fallback;

/** Focuses what `selector` finds in the sheet once the next view is drawn. */
const focusLater = (box: HTMLElement | null, selector: string) => {
  requestAnimationFrame(() => {
    box?.parentElement?.querySelector<HTMLElement>(selector)?.focus();
  });
};

/** Each provider by its id, across the groups. */
const findProvider = (
  groups: readonly AddConnectionGroup[],
  id: string | null
) =>
  id === null
    ? undefined
    : groups
        .flatMap((group) => group.providers)
        .find((provider) => provider.id === id);

/** The sheet of providers, and the key step that follows a tile. */
export const AddConnection = ({
  groups,
  onConnect,
  onSelect,
  open: openGiven,
  defaultOpen = false,
  onOpenChange,
  words: given,
  nameField = false,
}: AddConnectionProps) => {
  const words = { ...useAddConnectionWords(), ...given };
  const formId = useId();
  const [openOwn, setOpenOwn] = useState(defaultOpen);
  const open = openGiven ?? openOwn;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [values, setValues] = useState(empty);
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState<AddConnectionStatus>("idle");
  const [refusal, setRefusal] = useState("");
  // Each opening and each provider's step is its own: a connect or a paste that resolves after the
  // sheet closed, opened again or moved to another provider is dropped, so it cannot fill another step.
  const [step, setStep] = useState(() => ({}));
  const live = useRef({ step, values });
  useLayoutEffect(() => {
    live.current = { step, values };
  }, [step, values]);
  // Each opening starts at the tiles, the search empty; with one provider alone, at its key step.
  const [first, ...others] = groups.flatMap((group) => group.providers);
  const only = others.length === 0 ? first?.id : undefined;
  const [seen, setSeen] = useState(open);
  if (seen !== open) {
    setSeen(open);
    setStep({});
    if (open) {
      setQuery("");
      setChosen(only ?? null);
      setValues(empty);
      setRevealed(false);
      setStatus("idle");
    }
  }
  const box = useRef<HTMLDivElement>(null);
  const provider = findProvider(groups, chosen);
  const view =
    provider === undefined
      ? "tiles"
      : `${provider.id}:${status === "done" ? "done" : "form"}`;
  const setOpen = (next: boolean) => {
    setOpenOwn(next);
    onOpenChange?.(next);
  };
  const choose = (picked: AddConnectionProvider) => {
    if ((picked.opens ?? "key") === "host") {
      onSelect?.(picked.id);
      setOpen(false);
      return;
    }
    setValues(empty);
    setRevealed(false);
    setStatus("idle");
    setChosen(picked.id);
    setStep({});
    focusLater(box.current, "[data-first]");
  };
  const back = () => {
    if (chosen !== null) {
      focusLater(
        box.current,
        `[data-provider="${CSS.escape(chosen)}"] ${TILE}`
      );
    }
    setChosen(null);
    setStatus("idle");
    setValues(empty);
    setStep({});
  };
  // One send of a step at a time: a paste sends by itself a frame later, and an Enter or a press
  // of Connect can come before it.
  const sending = useRef<object | null>(null);
  const connect = async () => {
    if (provider === undefined || sending.current === step) {
      return;
    }
    sending.current = step;
    setStatus("working");
    const outcome = await attempt(onConnect, {
      provider: provider.id,
      key: values.key,
      name: values.name.trim(),
      ...(provider.address === true ? { address: values.address } : {}),
      outputLimit: values.outputLimit,
    });
    if (sending.current === step) {
      sending.current = null;
    }
    if (live.current.step !== step) {
      return;
    }
    if ("quiet" in outcome) {
      setValues(empty);
      if (outcome.quiet) {
        setOpen(false);
        return;
      }
      setStatus("done");
      focusLater(box.current, "[data-done]");
      return;
    }
    // The reason under the key, and the key cleared and focused: a secret that did not work is not kept.
    focusLater(box.current, "[data-first]");
    setRefusal(reasonOf(outcome.refused, words.refused));
    setValues({ ...values, key: "" });
    setStatus("refused");
  };
  const paste = async () => {
    const clip = await readClipboard();
    // A permission prompt can stand a while: what changed under it wins over the clipboard.
    if (live.current.step !== step || live.current.values !== values) {
      return;
    }
    if (clip !== null && clip.trim() !== "") {
      setValues({ ...values, key: clip.trim() });
      setStatus("idle");
      // The paste is the press: connected and checked at once.
      requestAnimationFrame(() => {
        box.current?.querySelector("form")?.requestSubmit();
      });
    }
    // The field takes the focus either way: a refused clipboard leaves the keys to paste.
    focusLater(box.current, "[data-first]");
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        // Held open while the key is checked.
        if (!next && status === "working") {
          details.cancel();
          return;
        }
        setOpen(next);
      }}
    >
      <SheetTrigger asChild>
        <Button size="sm" variant="outline">
          <Icon icon={PlusIcon} />
          {words.trigger}
        </Button>
      </SheetTrigger>
      <SheetContent size="lg">
        <SheetTitle>{words.title}</SheetTitle>
        <div
          ref={box}
          data-slot="add-connection"
          {...stylex.props(styles.contents)}
        >
          {provider === undefined && (
            <ConnectionSearch
              query={query}
              onQueryChange={setQuery}
              words={words}
            />
          )}
          <SheetBody>
            <div key={view} {...stylex.props(styles.view)}>
              {provider === undefined ? (
                <ConnectionTiles
                  groups={groups}
                  query={query}
                  onChoose={choose}
                  words={words}
                />
              ) : (
                <KeyStep
                  provider={provider}
                  nameField={nameField}
                  values={values}
                  onValues={(next) => {
                    setValues(next);
                    if (status === "refused") {
                      setStatus("idle");
                    }
                  }}
                  status={status}
                  refusal={refusal}
                  revealed={revealed}
                  onReveal={() => {
                    setRevealed(!revealed);
                  }}
                  onPaste={() => {
                    void paste();
                  }}
                  onBack={only === undefined ? back : undefined}
                  onSubmit={() => {
                    void connect();
                  }}
                  formId={formId}
                  words={words}
                />
              )}
            </div>
          </SheetBody>
          {provider !== undefined && (
            <StepFoot status={status} formId={formId} words={words} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
