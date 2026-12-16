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
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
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
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { CommandFailure, useCommand } from "./commands.tsx";
import { nearLimit } from "./platform-spend-sums.ts";
import { dollars, dollarsWhole, formatPercent } from "./words.ts";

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
  // The month's use against the limit: the bar as wide as the choice of model.
  meter: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    maxWidth: "36rem",
  },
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

/** One model as the list names it: its name, and "(default)" for the default. */
const labelOf = (
  ai: AdminGraspAi,
  model: AdminGraspAi["models"][number]
): string =>
  `${model.name}${model.model === ai.defaultModel ? " (default)" : ""}`;

/** Under its name: what a million tokens in and out cost at list price, and where it runs. */
const detailOf = (model: AdminGraspAi["models"][number]): string =>
  `${price(model.inputUsd)} input, ${price(model.outputUsd)} output per 1M tokens · ${model.whereItRuns}`;

/** The providers in the order the core listed their models. */
const providersOf = (ai: AdminGraspAi): string[] => [
  ...new Set(ai.models.map(({ provider }) => provider)),
];

/**
 * What the model's list offers: what is set but no longer offered first,
 * out of use, so it shows as it is rather than as the first offered; then
 * each provider's models under its name, a provider without Grasp's key
 * there out of use and saying why.
 */
const modelItems = (ai: AdminGraspAi, shown: string): ComboboxItems => [
  ...(shown === "" || ai.models.some((each) => each.model === shown)
    ? []
    : [
        { value: shown, label: `${shown} (no longer offered)`, disabled: true },
      ]),
  ...providersOf(ai).map((provider) => {
    const models = ai.models.filter((each) => each.provider === provider);
    const keyed = models.some((each) => each.keyed);
    return {
      type: "group" as const,
      label: keyed
        ? providerName(provider)
        : `${providerName(provider)} (unavailable: no Grasp key in this deployment)`,
      items: models.map((each) => ({
        value: each.model,
        label: labelOf(ai, each),
        description: detailOf(each),
        keywords: [providerName(provider)],
        disabled: !each.keyed,
      })),
    };
  }),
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
      ? "this organization’s release no longer offers it"
      : `Grasp has no ${providerName(offered.provider)} key in this deployment`;
  const chose = `Staff selected ${nameOf(ai, ai.chosen)}, but ${why}.`;
  // With no model at all there is nothing else to choose.
  return ai.model === null
    ? `${chose} No model is currently available on Grasp’s AI for this organization.`
    : `${chose} Requests are using the default model (${nameOf(ai, ai.model)}) instead. Select another model to override the default.`;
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
        <Combobox
          items={modelItems(ai, shown)}
          // Its field says the chosen item's words as they were when chosen:
          // a list read again anew, so a model no longer offered says so.
          key={ai.models
            .map(({ model, keyed }) => `${model}:${String(keyed)}`)
            .join(" ")}
          onValueChange={(next) => {
            if (next !== null) {
              setDraft(next);
            }
          }}
          placeholder="No model available on Grasp’s AI"
          triggerLabel="Show models"
          value={shown === "" ? null : shown}
        >
          <ComboboxEmpty>No matching models</ComboboxEmpty>
        </Combobox>
        <FieldDescription>
          {picked === undefined
            ? "Applies to the next request made on Grasp’s AI keys."
            : `Runs on ${picked.whereItRuns}, starting with the next request. Monthly limits are calculated in USD at provider list prices.`}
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
            Reset
          </Button>
        ) : null}
        <Text color="muted" size="sm">
          {ai.chosen === null
            ? "Using the default model (no staff override)."
            : `Selected: ${nameOf(ai, ai.chosen)}.`}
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

/** What the limit does now, said so that the bar's colour isn't the only sign. */
const limitLine = (reached: boolean, near: boolean): string => {
  if (reached) {
    return "Limit reached. Requests on Grasp’s AI are blocked until next month.";
  }
  return near
    ? "Near the monthly limit. Requests on Grasp’s AI are blocked once the limit is reached until next month."
    : "Requests on Grasp’s AI are blocked once the limit is reached until next month.";
};

/**
 * This month's use of Grasp's AI against the limit that holds now, as a
 * bar and in words: amber from the share Platform calls near its limit,
 * red once it is reached and its calls are refused.
 */
const ThisMonth = ({ ai }: { ai: AdminGraspAi }) => {
  const reached = ai.spentUsd >= ai.limitUsd;
  const near = nearLimit({
    clientId: "",
    name: "",
    thisMonth: 0,
    lastMonth: 0,
    graspAi: { spent: ai.spentUsd, limit: ai.limitUsd },
  });
  let variant: "default" | "warning" | "destructive" = "default";
  if (reached) {
    variant = "destructive";
  } else if (near) {
    variant = "warning";
  }
  return (
    <div {...stylex.props(styles.meter)}>
      <Progress
        aria-label="Monthly Grasp AI spend against limit"
        getAriaValueText={() =>
          `${dollars(ai.spentUsd)} of ${dollarsWhole(ai.limitUsd)}`
        }
        max={ai.limitUsd}
        size="sm"
        value={Math.min(ai.spentUsd, ai.limitUsd)}
        variant={variant}
      />
      <Text color="muted" size="sm">
        {`Spent this month: ${dollars(ai.spentUsd)} of ${dollarsWhole(ai.limitUsd)} (${formatPercent(ai.spentUsd / ai.limitUsd)})${ai.limitChosen ? "" : " (default limit)"}. ${limitLine(reached, near)}`}
      </Text>
    </div>
  );
};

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
        <FieldLabel>Monthly limit (USD)</FieldLabel>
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
          >{`Enter a whole US dollar amount from $1 to ${dollarsWhole(graspAi.maxMonthlyLimitUsd)}.`}</FieldError>
        ) : null}
      </Field>
      <ThisMonth ai={ai} />
      {overAlready ? (
        <Alert live="polite" variant="warning">
          <AlertDescription>
            {`Spend this month (${dollars(ai.spentUsd)}) is already at or above ${dollarsWhole(limit)}. Saving this limit will block Grasp’s AI requests until next month.`}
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
            Reset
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
      description="Model and monthly USD spend cap for this organization when it uses Grasp’s AI keys instead of its own provider key. Organization admins can view both settings in their workspace, but only Grasp staff can change them."
      id="grasp-ai"
      title="Grasp’s AI"
    />
    {ai === undefined ? (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyTitle>Not configurable on this release</EmptyTitle>
          <EmptyDescription>
            {`This organization’s current release runs Grasp’s AI on the default model with a ${dollarsWhole(graspAi.monthlyLimitUsd)} monthly limit and does not support staff overrides yet. Update its release in Setup to configure these settings.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : null}
    {ai === null ? (
      <Alert variant="warning">
        <AlertDescription>
          Could not check which Grasp AI keys are available for this
          organization right now. Try again in a moment.
        </AlertDescription>
      </Alert>
    ) : null}
    {ai === null || ai === undefined ? null : (
      <div {...stylex.props(styles.parts)}>
        {ai.source === "grasp" ? null : (
          <Text color="muted" size="sm">
            This organization currently uses its own AI provider key. These
            settings take effect if its admins switch to Grasp’s AI.
          </Text>
        )}
        <ModelChoice ai={ai} clientId={clientId} />
        <LimitChoice ai={ai} clientId={clientId} />
      </div>
    )}
  </Part>
);
