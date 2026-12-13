/**
 * Grasp's AI for one organization, as Grasp's staff set it: the model its
 * own AI runs on while it runs on Grasp's key, and the most that may come
 * to in a month. Each is saved as one command (`grasp_ai.model`,
 * `grasp_ai.limit`, src/clients/commands.ts) to its core, which checks the
 * model against its own catalog and audits the change. What can be chosen
 * comes from that core's snapshot, so the page offers what the core it
 * talks to can run, whichever release each is on. The organization's own
 * admins see both in its Grasp and choose neither.
 */

import type { AdminGraspAi } from "@grasp-os/shared/admin-snapshot";
import {
  aiProviderIdSchema,
  aiProviders,
  graspAi,
} from "@grasp-os/shared/ai-providers";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { NumberField } from "@grasp-os/ui/components/number-field";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { CommandFailure, useCommand } from "./commands.tsx";
import { dollars, dollarsWhole } from "./words.ts";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["6"] },
  part: { display: "flex", flexDirection: "column", gap: space["3"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  // A choice at a readable width; the limit as wide as an amount.
  model: { maxWidth: "36rem" },
  limit: { maxWidth: "14rem" },
});

/** A provider's name for people, from its id as the core sent it. */
const providerName = (provider: string): string => {
  const known = aiProviderIdSchema.safeParse(provider);
  return known.success ? aiProviders[known.data].label : provider;
};

/** A model's name for people, from the core's list, or its id where the list doesn't have it. */
const nameOf = (ai: AdminGraspAi, model: string): string =>
  ai.models.find((each) => each.model === model)?.name ?? model;

/** Prices are a few dollars, or under one: to the cent where they have cents. */
const price = (usd: number): string =>
  Number.isInteger(usd) ? dollarsWhole(usd) : dollars(usd);

/** One model as the list says it: its name, and what a million tokens in and out cost. */
const optionWords = (
  ai: AdminGraspAi,
  model: AdminGraspAi["models"][number]
): string =>
  `${model.name}${model.model === ai.defaultModel ? " (default)" : ""}: ${price(model.inputUsd)} in, ${price(model.outputUsd)} out per million tokens`;

/** The providers in the order the core listed their models. */
const providersOf = (ai: AdminGraspAi): string[] => [
  ...new Set(ai.models.map(({ provider }) => provider)),
];

/**
 * Why the model staff chose isn't the one its calls go to, in a sentence;
 * none while it is.
 */
const fallbackWords = (ai: AdminGraspAi): string | null => {
  if (ai.chosen === null || ai.chosen === ai.model) {
    return null;
  }
  const offered = ai.models.find((each) => each.model === ai.chosen);
  const why =
    offered === undefined
      ? "its Grasp no longer offers it"
      : `Grasp has no ${providerName(offered.provider)} key there`;
  const chose = `Staff chose ${nameOf(ai, ai.chosen)} for it, but ${why}`;
  // With no model at all there is nothing else to choose.
  return ai.model === null
    ? `${chose}: it has no model on Grasp’s AI there now.`
    : `${chose}: its calls go to the default, ${nameOf(ai, ai.model)}. Choose another to keep it off the default.`;
};

/** The model Grasp's AI runs on for it: what can be chosen, by provider, with prices and where each runs. */
const ModelChoice = ({
  clientId,
  ai,
}: {
  clientId: string;
  ai: AdminGraspAi;
}) => {
  const { busy, failure, give } = useCommand(clientId);
  // The model picked and not saved yet; none while the page shows what is
  // set: what staff chose, even where it can't run (so choosing what runs
  // instead, the default included, is a change), else what runs.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? ai.chosen ?? ai.model ?? "";
  const listed = ai.models.some((each) => each.model === shown);
  const picked = ai.models.find((each) => each.model === shown && each.keyed);
  const fallback = fallbackWords(ai);
  const changed = draft !== null && draft !== ai.chosen;
  // A model picked that the list (read again since) no longer offers, or
  // offers out of use, is not one to send.
  const savable = changed && picked !== undefined;
  return (
    <div {...stylex.props(styles.part)}>
      <Field disabled={busy} style={styles.model}>
        <FieldLabel>Model</FieldLabel>
        <NativeSelect
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          value={shown}
        >
          {shown === "" ? (
            <NativeSelectOption disabled value="">
              No model can run on Grasp’s AI there
            </NativeSelectOption>
          ) : null}
          {/* What is set but not offered now, shown as it is rather than as the first offered. */}
          {shown === "" || listed ? null : (
            <NativeSelectOption disabled value={shown}>
              {`${shown}: not offered now`}
            </NativeSelectOption>
          )}
          {providersOf(ai).map((provider) => {
            const models = ai.models.filter(
              (each) => each.provider === provider
            );
            const keyed = models.some((each) => each.keyed);
            return (
              <NativeSelectOptGroup
                disabled={!keyed}
                heading={
                  keyed
                    ? providerName(provider)
                    : `${providerName(provider)}: not available, Grasp has no key for it there`
                }
                key={provider}
              >
                {models.map((each) => (
                  <NativeSelectOption
                    disabled={!each.keyed}
                    key={each.model}
                    value={each.model}
                  >
                    {optionWords(ai, each)}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            );
          })}
        </NativeSelect>
        <FieldDescription>
          {picked === undefined
            ? "Its own AI’s calls on Grasp’s key go to this model, from the next call on."
            : `Its calls run at ${picked.whereItRuns}, from the next call on. Prices are list prices, which its limit counts.`}
        </FieldDescription>
      </Field>
      {fallback === null ? null : (
        <Alert live="polite" variant="warning">
          <AlertDescription>{fallback}</AlertDescription>
        </Alert>
      )}
      <CommandFailure failure={failure} />
      <div {...stylex.props(styles.row)}>
        <Button
          disabled={busy || !savable}
          onClick={() => {
            if (draft !== null && savable) {
              void (async () => {
                if (
                  await give({
                    type: "grasp_ai.model",
                    payload: { model: draft },
                  })
                ) {
                  setDraft(null);
                }
              })();
            }
          }}
        >
          Save model
        </Button>
        {changed ? (
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(null);
            }}
            variant="outline"
          >
            Leave it as it was
          </Button>
        ) : null}
        <Text color="muted" size="sm">
          {ai.chosen === null
            ? "Nobody chose for it: it runs on the default."
            : `Chosen: ${nameOf(ai, ai.chosen)}.`}
        </Text>
      </div>
    </div>
  );
};

/** Whether `limit` is one staff can set: whole US dollars, from 1 to the most. */
const isLimit = (limit: number | null): limit is number =>
  limit !== null &&
  Number.isInteger(limit) &&
  limit >= 1 &&
  limit <= graspAi.maxMonthlyLimitUsd;

/** Its monthly limit, against what this month came to, said before a lower one is saved. */
const LimitChoice = ({
  clientId,
  ai,
}: {
  clientId: string;
  ai: AdminGraspAi;
}) => {
  const { busy, failure, give } = useCommand(clientId);
  // The amount typed and not saved yet; undefined while the page shows what is kept.
  const [draft, setDraft] = useState<number | null | undefined>();
  const limit = draft === undefined ? ai.limitUsd : draft;
  const changed = draft !== undefined && draft !== ai.limitUsd;
  const valid = isLimit(limit);
  const overAlready = changed && valid && ai.spentUsd >= limit;
  return (
    <div {...stylex.props(styles.part)}>
      <Field
        data-invalid={changed && !valid}
        disabled={busy}
        style={styles.limit}
      >
        <FieldLabel>Monthly limit</FieldLabel>
        <NumberField
          format={{ maximumFractionDigits: 2 }}
          max={graspAi.maxMonthlyLimitUsd}
          min={1}
          onValueChange={(value) => {
            setDraft(value);
          }}
          prefix="$"
          step={1}
          value={limit}
        />
        {changed && !valid ? (
          <FieldError
            match={true}
          >{`A whole number of US dollars, from 1 to ${dollarsWhole(graspAi.maxMonthlyLimitUsd)}.`}</FieldError>
        ) : null}
      </Field>
      <Text color="muted" size="sm">
        {`This month its use of Grasp’s AI came to ${dollars(ai.spentUsd)} of ${dollarsWhole(ai.limitUsd)}${ai.limitChosen ? "" : ", the default limit"}. Past its limit, its calls on Grasp’s AI are refused until the next month.`}
      </Text>
      {overAlready ? (
        <Alert live="polite" variant="warning">
          <AlertDescription>
            {`This month’s use, ${dollars(ai.spentUsd)}, is already at or over ${dollarsWhole(limit)}: once this is saved, its calls on Grasp’s AI are refused until the next month.`}
          </AlertDescription>
        </Alert>
      ) : null}
      <CommandFailure failure={failure} />
      <div {...stylex.props(styles.row)}>
        <Button
          disabled={busy || !changed || !valid}
          onClick={() => {
            if (isLimit(limit)) {
              void (async () => {
                if (
                  await give({
                    type: "grasp_ai.limit",
                    payload: { limitUsd: limit },
                  })
                ) {
                  setDraft(undefined);
                }
              })();
            }
          }}
        >
          Save limit
        </Button>
        {changed ? (
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
            }}
            variant="outline"
          >
            Leave it as it was
          </Button>
        ) : null}
      </div>
    </div>
  );
};

/**
 * An organization's Grasp's AI, as its Grasp says it is now (`graspAi`;
 * none from a Grasp that can't take a choice yet, null when it couldn't
 * read which keys Grasp has there).
 */
export const GraspAiSettings = ({
  clientId,
  graspAi: ai,
}: {
  clientId: string;
  graspAi: AdminGraspAi | null | undefined;
}) => (
  <Part aria-labelledby="grasp-ai">
    <SectionHeader
      description="The model its own AI runs on while it uses Grasp’s AI, and the most that may cost Grasp in a month. Its admins see both in its Grasp and choose neither."
      id="grasp-ai"
      title="Grasp’s AI"
    />
    {ai === undefined ? (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyTitle>Not chosen here yet</EmptyTitle>
          <EmptyDescription>
            {`This organization’s Grasp runs Grasp’s AI on the default model, with a limit of ${dollarsWhole(graspAi.monthlyLimitUsd)} a month, and can’t take a choice yet. Update its Grasp from Setup to choose for it.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : null}
    {ai === null ? (
      <Alert variant="warning">
        <AlertDescription>
          Its Grasp couldn’t say which keys Grasp has there just now, so its
          Grasp’s AI can’t be shown. Try again in a moment.
        </AlertDescription>
      </Alert>
    ) : null}
    {ai === null || ai === undefined ? null : (
      <div {...stylex.props(styles.parts)}>
        {ai.source === "grasp" ? null : (
          <Text color="muted" size="sm">
            Its AI runs on its own key now: these apply once its admins choose
            Grasp’s AI.
          </Text>
        )}
        <ModelChoice ai={ai} clientId={clientId} />
        <LimitChoice ai={ai} clientId={clientId} />
      </div>
    )}
  </Part>
);
