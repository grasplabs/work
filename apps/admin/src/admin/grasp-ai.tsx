/**
 * Grasp's AI for one organization, as Grasp's staff set it: the model its
 * own AI runs on while it runs on Grasp's key, and the most that may come
 * to in a month. Staff also decide who may connect their own keys.
 * Each change is one command to its core, which checks the
 * model against its own catalog and audits the change. What can be chosen
 * comes from that core's snapshot, so the page offers what the core it
 * talks to can run, whichever release each is on. The organization's own
 * admins see both in its Grasp and choose neither.
 */

import type { AdminCommand } from "@grasp-os/shared/admin-command";
import type { AdminGraspAi } from "@grasp-os/shared/admin-snapshot";
import { graspAi } from "@grasp-os/shared/ai-providers";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import {
  Field,
  FieldContent,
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
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { z } from "zod";

import { providerName } from "./ai-status-words.ts";
import { CommandFailure, useCommand } from "./commands.tsx";
import { nearLimit } from "./platform-spend-sums.ts";
import {
  dollars,
  dollarsWhole,
  formatPercent,
  plural,
  whole,
} from "./words.ts";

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
    return "Limit reached. Raise the limit or wait for next month.";
  }
  return `${near ? "Near the monthly limit. " : ""}Each request must fit the remaining budget, including pending requests.`;
};

/** What pending requests hold and what the cache served, apart from what was spent. */
const RequestMeter = ({
  meter,
}: {
  meter: NonNullable<AdminGraspAi["meter"]>;
}) => (
  <>
    <Text color="muted" size="sm">
      {`${dollars(meter.heldUsd)} reserved. ${whole(meter.review)} ${plural(meter.review, "request needs", "requests need")} review. Usage is valued at list prices, before invoice reconciliation.`}
    </Text>
    {meter.inputTokens > 0 && (
      <Text color="muted" size="sm">
        {`Cache reads covered ${formatPercent(meter.cacheReadTokens / meter.inputTokens)} of input tokens (${whole(meter.cacheReadTokens)} of ${whole(meter.inputTokens)}). ${whole(meter.hits)} of ${whole(meter.reported)} reported ${plural(meter.reported, "request", "requests")} had a hit. ${whole(meter.cacheWriteTokens)} ${plural(meter.cacheWriteTokens, "token was", "tokens were")} written to cache.`}
      </Text>
    )}
  </>
);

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
      {ai.meter && <RequestMeter meter={ai.meter} />}
    </div>
  );
};

/**
 * Why a chat can't start under `limitUsd` though the month's spend is
 * still below it: what its request reserves doesn't fit in what is left.
 * None while it fits, or once spend alone reached the limit, which the
 * page says already.
 */
const chatHoldWords = (ai: AdminGraspAi, limitUsd: number): string | null => {
  const { model, chatHoldUsd, spentUsd } = ai;
  const heldUsd = ai.meter?.heldUsd ?? 0;
  const needed = spentUsd + heldUsd + (chatHoldUsd ?? 0);
  if (
    model === null ||
    chatHoldUsd === undefined ||
    spentUsd >= limitUsd ||
    needed <= limitUsd
  ) {
    return null;
  }
  const left = Math.max(0, limitUsd - spentUsd - heldUsd);
  return `Chats on ${nameOf(ai, model)} can’t start with a ${dollarsWhole(limitUsd)} limit. Each chat request reserves ${dollars(chatHoldUsd)} before it runs, and ${dollars(left)} is available after ${dollars(spentUsd)} spent and ${dollars(heldUsd)} already reserved. Reserved money isn’t spend: only the request’s actual cost counts once it is known. Set the limit to at least ${dollarsWhole(Math.ceil(needed))} or choose another model.`;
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
  const chatHold = valid ? chatHoldWords(ai, limit) : null;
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
      {chatHold === null ? null : (
        <Alert live="polite" variant="warning">
          <AlertDescription>{chatHold}</AlertDescription>
        </Alert>
      )}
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

const tokens = z.int().nonnegative();

/**
 * One exception of the reconciliation report that can be settled: usage
 * core holds only an estimate of, matched to exactly one request in the
 * provider's own records and priced by the report.
 */
const settleableSchema = z.object({
  id: z.uuid(),
  issue: z.literal("incompleteUsage"),
  match: z.literal("unique"),
  heldNanos: z.int().positive(),
  providerRequestId: z.string().min(1),
  providerUsage: z
    .strictObject({
      inputTokens: tokens,
      outputTokens: tokens,
      cacheReadTokens: tokens,
      cacheWriteTokens: tokens,
      cacheWriteHourTokens: tokens,
    })
    .refine(
      (usage) =>
        usage.cacheReadTokens + usage.cacheWriteTokens <= usage.inputTokens &&
        usage.cacheWriteHourTokens <= usage.cacheWriteTokens
    ),
  recoverableListNanos: tokens,
});

/** `text` as JSON; undefined when it isn't any. */
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** What staff confirm before a reservation ends, and the command it sends. */
interface Recovery {
  effect: string;
  confirmation: string;
  action: string;
  command: AdminCommand;
}

/**
 * How `text` ends one reservation: its ID alone releases it, a whole
 * exception settles it with the provider's counts. Undefined for anything
 * else; why is never said with what was pasted.
 */
const recoveryOf = (text: string): Recovery | undefined => {
  const released = z.uuid().safeParse(text);
  if (released.success) {
    return {
      effect:
        "Releasing makes the reserved amount available again. It isn’t a refund and doesn’t change recorded spend. The request must be at least an hour old, but its age or missing usage doesn’t prove it was free.",
      confirmation: "The provider confirmed it didn’t charge for this request",
      action: "Release reservation",
      command: {
        type: "grasp_ai.release",
        payload: { id: released.data, confirmedUnbilled: true },
      },
    };
  }
  const settled = settleableSchema.safeParse(jsonOf(text));
  if (!settled.success) {
    return undefined;
  }
  const { id, providerRequestId, providerUsage: usage } = settled.data;
  return {
    effect: `The provider counted ${whole(usage.inputTokens)} input tokens (${whole(usage.cacheReadTokens)} read from cache, ${whole(usage.cacheWriteTokens)} written to cache, ${whole(usage.cacheWriteHourTokens)} of those for one hour) and ${whole(usage.outputTokens)} output tokens. Settling records these counts as spend at list prices instead of the estimate, and ends the reservation. It doesn’t charge the customer.`,
    confirmation: "These counts match the provider’s record of this request",
    action: "Settle usage",
    command: {
      type: "grasp_ai.settle",
      payload: {
        id,
        providerRequestId,
        providerUsage: usage,
        confirmedUsage: true,
      },
    },
  };
};

/**
 * Ends one reservation left for review, from the reconciliation report
 * (scripts/reconcile-grasp-ai.ts): released when the provider charged
 * nothing, settled when it did. Core checks either against what it holds
 * and prices the counts itself.
 */
const EndReservation = ({ clientId }: { clientId: string }) => {
  const { busy, failure, give } = useCommand(clientId);
  const [typed, setTyped] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const text = typed.trim();
  const recovery = recoveryOf(text);
  const invalid = text !== "" && recovery === undefined;
  return (
    <div {...stylex.props(styles.part)}>
      <Field data-invalid={invalid} disabled={busy} style={styles.model}>
        <FieldLabel>End a reservation</FieldLabel>
        <Textarea
          autoComplete="off"
          mono
          onValueChange={(value) => {
            setTyped(value);
            // Confirmed for the request it named, not for another.
            setConfirmed(false);
          }}
          placeholder="Reservation ID or exception"
          rows={1}
          spellCheck={false}
          value={typed}
        />
        {invalid ? (
          <FieldError match={true}>
            Enter one reservation ID, or one incompleteUsage exception with a
            unique match and a price.
          </FieldError>
        ) : null}
        <FieldDescription>
          From the reconciliation report’s exceptions. Enter the ID to release a
          request the provider didn’t charge for, or paste a whole
          incompleteUsage exception to settle one it did.
        </FieldDescription>
      </Field>
      {recovery === undefined ? null : (
        <>
          <Text size="sm" style={styles.model}>
            {recovery.effect}
          </Text>
          <Field disabled={busy} orientation="horizontal">
            <Checkbox
              checked={confirmed}
              onCheckedChange={(checked) => {
                setConfirmed(checked === true);
              }}
            />
            <FieldLabel>{recovery.confirmation}</FieldLabel>
          </Field>
          <CommandFailure failure={failure} />
          <div {...stylex.props(styles.row)}>
            <Button
              disabled={busy || !confirmed}
              onClick={() => {
                void (async () => {
                  if (await give(recovery.command)) {
                    setTyped("");
                    setConfirmed(false);
                  }
                })();
              }}
              variant="outline"
            >
              {recovery.action}
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

/** Each switch changes one permission, so concurrent changes to the other survive. */
const AiAccessSettings = ({
  clientId,
  access,
  own,
}: {
  clientId: string;
  access: NonNullable<AdminGraspAi["access"]>;
  own: boolean;
}) => {
  const { busy, failure, give } = useCommand(clientId);
  return (
    <Part aria-labelledby="ai-access">
      <SectionHeader
        id="ai-access"
        title="AI provider access"
        description="Grasp AI is the default. Allow this organization to connect its own provider keys."
      />
      <div {...stylex.props(styles.part)}>
        <Field disabled={busy} orientation="horizontal" style={styles.model}>
          <FieldContent>
            <FieldLabel>Organization AI</FieldLabel>
            <FieldDescription>
              Admins can connect a shared key and choose models for everyone.
            </FieldDescription>
          </FieldContent>
          <Switch
            checked={access.organization}
            onCheckedChange={(allowed) => {
              void give({
                type: "grasp_ai.access",
                payload: { scope: "organization", allowed },
              });
            }}
          />
        </Field>
        {own ? (
          <Alert variant="warning">
            <AlertDescription>
              {access.organization
                ? "This organization uses its own key. Turning off access pauses requests on that key until an admin selects Grasp AI or you restore access."
                : "Requests on the organization’s key are paused. Restore access or ask an admin to select Grasp AI."}
            </AlertDescription>
          </Alert>
        ) : null}
        <Field disabled={busy} orientation="horizontal" style={styles.model}>
          <FieldContent>
            <FieldLabel>Personal AI</FieldLabel>
            <FieldDescription>
              Members can connect their own keys for personal use.
            </FieldDescription>
          </FieldContent>
          <Switch
            checked={access.personal}
            onCheckedChange={(allowed) => {
              void give({
                type: "grasp_ai.access",
                payload: { scope: "personal", allowed },
              });
            }}
          />
        </Field>
        <CommandFailure failure={failure} />
      </div>
    </Part>
  );
};

/**
 * An organization's Grasp's AI, as its Grasp says it is now (`graspAi`;
 * null when it couldn't read which keys Grasp has there).
 */
export const GraspAiSettings = ({
  clientId,
  graspAi: ai,
}: {
  clientId: string;
  graspAi: AdminGraspAi | null;
}) => (
  <>
    {ai?.access === undefined ? null : (
      <AiAccessSettings
        clientId={clientId}
        access={ai.access}
        own={ai.source === "own"}
      />
    )}
    <Part aria-labelledby="grasp-ai">
      <SectionHeader
        description="The monthly limit applies to organization requests on Grasp’s keys. Organization admins can see the model and limit. Only Grasp staff can change them."
        id="grasp-ai"
        title="AI budget (USD)"
      />
      {ai === null ? (
        <Alert variant="warning">
          <AlertDescription>
            Could not check which Grasp AI keys are available for this
            organization right now. Try again in a moment.
          </AlertDescription>
        </Alert>
      ) : null}
      {ai === null ? null : (
        <div {...stylex.props(styles.parts)}>
          {ai.source === "grasp" ? null : (
            <Text color="muted" size="sm">
              These settings take effect if the organization switches to Grasp
              AI.
            </Text>
          )}
          <ModelChoice ai={ai} clientId={clientId} />
          <LimitChoice ai={ai} clientId={clientId} />
          {ai.meter !== undefined && ai.meter.review > 0 ? (
            <EndReservation clientId={clientId} />
          ) : null}
        </div>
      )}
    </Part>
  </>
);
