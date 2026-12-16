/**
 * Whether a source or a person was erased from a client's Brain, for
 * Grasp's staff answering the client's own question (GRA-1818): staff
 * type the source's key or the person's id as the client gave it, and
 * read yes or no, with when the ledger recorded it. Nothing else: no
 * list, no search, no content, and "not erased" alike for something that
 * never existed. Core writes every lookup to the company's audit log, by
 * the staff member, before it answers; nothing of it is kept here: what
 * is typed stays in the field (never in the address, the browser's own
 * suggestions or storage) until staff clear it or leave the page.
 */

import type { BrainErasureLookup } from "@grasp-os/shared/brain-report";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { brainErasureFn } from "../clients/brain-functions.ts";
import type { BrainErasureResult } from "../clients/brain.ts";
import { notThroughWords } from "../use-action.ts";
import { Choice } from "./choice.tsx";
import { answerKept, answerShown } from "./erasure-answer.ts";
import type { LookupAnswer } from "./erasure-answer.ts";
import { PagePart } from "./page-part.tsx";

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: space["4"] },
  buttons: { display: "flex", flexWrap: "wrap", gap: space["2"] },
});

const kinds = [
  { value: "source", label: "Source (by key)" },
  { value: "person", label: "Person (by user ID)" },
] as const;

type Kind = BrainErasureLookup["kind"];

/** What staff read for each answer that isn't a yes, and is the same for either kind. */
const answerWords: Readonly<
  Record<Exclude<BrainErasureResult["state"], "erased" | "not_erased">, string>
> = {
  erasing:
    "In progress. The erasure is recorded and still being written to the ledger or deleted.",
  skipped:
    "Not completed and will not retry. Erasure of this person from the Brain was recorded as skipped. Escalate to engineering.",
  unavailable:
    "The Brain cannot read its erasure ledger right now or is replaying it after a restore. Try again shortly.",
  not_answered: "The organization's workspace did not respond. Try again.",
};

/** The answers that say something is wrong: not a yes, a no, or not finished yet. */
const wrongStates = new Set<BrainErasureResult["state"]>([
  "skipped",
  "unavailable",
  "not_answered",
]);

/** What staff read when no erasure is recorded: a source may have gone with a person. */
const notErasedWords: Readonly<Record<Kind, string>> = {
  source:
    "No erasure for this source key was found in the staff-readable ledger. It may still have been erased via a person, chat, or connection erasure.",
  person: "No erasure for this person was found in the ledger.",
};

/** When the ledger recorded an erasure, in UTC and named so: staff pass it on to clients. */
const ledgerTimeOf = (at: string): string =>
  `${new Date(at).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" })} UTC`;

/** The line an answer about `kind` leaves, and whether it says something went wrong. */
const saidOf = (
  kind: Kind,
  result: BrainErasureResult
): { text: string; wrong: boolean } => {
  if (result.state === "erased") {
    return {
      text: `Erased. Permanently hidden and recorded in the Brain's ledger on ${ledgerTimeOf(result.at)}. It cannot be read or brought back by a restore. Stored data is deleted in the background, and associated files after a 15-minute grace period.`,
      wrong: false,
    };
  }
  if (result.state === "not_erased") {
    return { text: notErasedWords[kind], wrong: false };
  }
  return {
    text: answerWords[result.state],
    wrong: wrongStates.has(result.state),
  };
};

/** The lookup `kind` names, of what staff typed. */
const lookupOf = (kind: Kind, typed: string): BrainErasureLookup =>
  kind === "source" ? { kind, key: typed } : { kind, id: typed };

export const BrainErasureLookupSection = ({
  clientId,
}: {
  clientId: string;
}) => {
  const [kind, setKind] = useState<Kind>("source");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<LookupAnswer | null>(null);
  const [lastAsked, setLastAsked] = useState(0);
  // Only the answer to the lookup submitted last, while it is still what
  // is typed (erasure-answer.ts).
  const said = answerShown(answer, kind, typed, lastAsked);
  const lookUp = () => {
    const name = typed.trim();
    if (name === "") {
      return;
    }
    const asked = lastAsked + 1;
    const lookedUp = kind;
    setLastAsked(asked);
    setAnswer(null);
    setBusy(true);
    void (async () => {
      let next = { text: notThroughWords, wrong: true };
      try {
        next = saidOf(
          lookedUp,
          await brainErasureFn({
            data: { clientId, lookup: lookupOf(lookedUp, name) },
          })
        );
      } catch {
        // Said as failed: nothing of the error is for staff.
      }
      setAnswer((kept) =>
        answerKept(kept, { kind: lookedUp, name, asked, ...next })
      );
      setBusy(false);
    })();
  };
  return (
    <PagePart
      description="Verify whether a source or person was erased from the Brain using the key or ID provided by the organization. Every lookup is recorded in the organization's audit log under your name. Nothing you enter is stored here."
      title="Erasure lookup"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          lookUp();
        }}
        {...stylex.props(styles.form)}
      >
        <Field>
          <FieldLabel>Lookup type</FieldLabel>
          <Choice
            items={kinds}
            label="Lookup type"
            onValueChange={(value) => {
              const chosen = kinds.find((each) => each.value === value)?.value;
              if (chosen !== undefined) {
                setKind(chosen);
                setAnswer(null);
              }
            }}
            value={kind}
          />
        </Field>
        <Field>
          <FieldLabel>
            {kind === "source" ? "Source key" : "User ID"}
          </FieldLabel>
          <Input
            autoComplete="off"
            maxLength={256}
            onChange={(event) => {
              setTyped(event.target.value);
              setAnswer(null);
            }}
            required
            spellCheck={false}
            value={typed}
          />
          <FieldDescription>
            {kind === "source"
              ? "Format: producer and ID, for example upload:…"
              : "The person's user ID in this organization's workspace."}
          </FieldDescription>
        </Field>
        <div {...stylex.props(styles.buttons)}>
          <Button disabled={busy || typed.trim() === ""} type="submit">
            {busy ? "Looking up…" : "Look up"}
          </Button>
          {typed === "" ? null : (
            <Button
              onClick={() => {
                setTyped("");
                setAnswer(null);
              }}
              type="button"
              variant="ghost"
            >
              Clear
            </Button>
          )}
        </div>
        {said === null ? null : (
          <Alert
            appearance="subtle"
            variant={said.wrong ? "destructive" : "default"}
          >
            <AlertDescription>{said.text}</AlertDescription>
          </Alert>
        )}
      </form>
    </PagePart>
  );
};
