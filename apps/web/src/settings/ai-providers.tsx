import {
  aiProviders,
  compatibleModelNamePattern,
} from "@grasp-os/shared/ai-providers";
import type {
  AiModelChoice,
  AiModelChoiceNow,
  AiProviderAdded,
  AiProviderListed,
  AiProvidersListing,
  AiSmallModelListed,
  AiSource,
  GraspAiListed,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { ConnectApiKey } from "@grasp-os/ui/blocks/connect-api-key-01/connect-api-key-01";
import { Alert } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import type { ProgressVariant } from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import {
  CableIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  GlobeIcon,
  Icon,
  RefreshCwIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { failureMessage } from "../chat/failure.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { codeOf, failureText } from "../error-words.ts";
import { formatDollars } from "../format.ts";
import {
  BrandChatGpt,
  BrandClaude,
  BrandGoogle,
  BrandMistral,
  BrandOpenRouter,
} from "../frame/brands.ts";
import { EU, Flag, US } from "../frame/flag.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { AddConnection } from "./add-connection/add-connection.tsx";
import {
  compatiblePrefix,
  keyStarts,
  isOutputLimit,
  modelItems,
  ModelPicker,
  OutputLimitField,
  providerRequest,
  useOrganizationAiDisabled,
} from "./ai-provider-fields.tsx";
import { PasteKey, submitOnPaste } from "./paste-key.tsx";
import { ReadOnlyRow } from "./read-only-row.tsx";
import {
  FactRow,
  RowAlert,
  SettingRow,
  SettingsCard,
  SettingsGroup,
} from "./section.tsx";
import type { SettingRowState } from "./section.tsx";
import { useSaveWords } from "./workspace-name.tsx";

// Settings › AI providers, as the library's Settings pattern has it: one
// compact card per topic, rows inside, every control on one edge. First,
// where Grasp's AI is offered, whose AI the organization runs on, with the
// switch at the row's end, which asks first: it moves everyone at once. On
// Grasp's AI its model and the month's use stand under it, a row each.
// Then one card, AI providers, a
// hairline between its parts. The organization's own AI provider keys
// (core's `aiProviders`, @grasp-os/shared/ai-providers), which pay for its
// model calls: each a row with its mark, its name over its key as dots and
// its last four, how its calls go, and Manage, where its key is tested,
// replaced or deleted in a small dialog. The Add connection sheet checks
// a provider's key before saving it. A key is pasted
// once into a password field, goes straight to core and on to connect,
// which seals it, and is never back on the page. Then the one choice most
// organizations make: the main model (core's default model), the providers'
// featured ones first. What else decides where a call goes is folded away
// under Advanced routing, its line saying how it stands: the fallbacks, in
// order, and the model for small tasks such as a chat's title: Automatic,
// the cheapest of the main model's provider, or one an admin chose, said
// with a warning, the fold open, while it can't be used and Automatic's
// runs instead. Its admins change it, Grasp staff among them. While nothing is
// connected and nothing answers, that card is where the first provider is
// connected: the library's Connect a service block, the
// providers as tiles, and the key in the same place, added and tested in
// one step (Ruben, 19 Nov 2026). An OpenAI-compatible endpoint, which also
// asks for its address and output limit, opens the sheet from under them.

/** Automatic's value in the list of models for small tasks: never a model's, as each is `<provider>/<model>`. */
const automaticValue = "automatic";

/** The most fallbacks a choice may have, as core takes it. */
const fallbacksMax = 5;

/** The part of the month's limit on Grasp's AI from which its bar warns. */
const nearLimit = 0.8;

/** Where each provider makes its keys, linked from the key step; none for an endpoint of one's own. */
const keyPages: Readonly<Record<OrganizationProviderId, string | undefined>> = {
  gemini: "https://aistudio.google.com/apikey",
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  mistral: "https://console.mistral.ai/api-keys",
  openrouter: "https://openrouter.ai/settings/keys",
  "openai-compatible": undefined,
};

/** Each provider's mark, where there is one. */
const marks: Readonly<Record<OrganizationProviderId, IconData | undefined>> = {
  anthropic: BrandClaude,
  gemini: BrandGoogle,
  openai: BrandChatGpt,
  mistral: BrandMistral,
  openrouter: BrandOpenRouter,
  "openai-compatible": undefined,
};

/** How a provider's last call failed, in plain words, by the gateway's kind. */
const failureKinds: Readonly<Record<string, MessageDescriptor>> = {
  auth: msg`It refused the key.`,
  quota: msg`Its account is out of credit.`,
  rate_limited: msg`It was too busy and asked to wait.`,
  refused: msg`It refused the call.`,
  provider_down: msg`It didn't answer.`,
};

/** Why a test failed, said to the admin on this page, by core's code; else the chat's own words. */
const testFailures: Readonly<Record<string, MessageDescriptor>> = {
  "model.provider_key_failed": msg`It refused the key.`,
  "model.provider_unavailable": msg`It didn't answer.`,
  "model.rate_limited": msg`It was too busy and asked to wait.`,
};

const styles = stylex.create({
  // Every control fills the rows' shared control column.
  control: { width: "100%" },
  ends: { display: "flex", alignItems: "center", gap: space["2"] },
  named: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  // Where a provider's key stands: one line under its name.
  keyStatus: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minHeight: size.controlSm,
    // Its controls are quiet: muted words and icons, no fill at rest.
    [ghostVars.ink]: colors.mutedForeground,
  },
  dot: {
    flexShrink: 0,
    width: "0.5rem",
    height: "0.5rem",
    borderRadius: radius.full,
    backgroundColor: colors.mutedForeground,
  },
  // The words and Check again stay together on one line.
  keyWords: { display: "flex", alignItems: "center", gap: space["2"] },
  keyText: { whiteSpace: "nowrap" },
  // No footer under it: the body keeps the dialog's own room at its foot,
  // as it has at its sides (Damsko's body leaves that to a footer).
  keyBody: { marginBlockEnd: `calc(${space["6"]} - ${space["2"]})` },
  // Remove key at the line's end, its words flush with the content's edge
  // (its padding pulled back; no state words, which Damsko centres in the
  // room the widest takes: the spinner, then the dialog, say how it went).
  // On a phone it takes a line of its own, still at the end.
  removeKey: {
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  dotWorking: { backgroundColor: colors.success },
  dotFailed: { backgroundColor: colors.destructive },
  // Takes no box of its own: it only hears a paste.
  contents: { display: "contents" },
  inline: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
  },
  grow: { flexGrow: 1, minWidth: 0 },
  list: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  fallback: { display: "flex", alignItems: "center", gap: space["1"] },
  // A part of the card under another (the models under the providers, the
  // fold under the main model): a hairline over it, as over any row.
  part: {
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  // The month's use over its bar, on the rows' own inset.
  usage: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
  },
  // Said in place of the providers' rows, on the rows' own inset.
  none: {
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
  },
  // Its words on the rows' own start edge, its chevron on their end edge.
  routingTrigger: {
    marginBlock: space["2"],
    marginInline: `calc(${space.tableCellInline} - ${size.collapsiblePadding})`,
  },
  routingWords: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    // Clear of the chevron after them.
    paddingInlineEnd: space["2"],
  },
});

type Change = (session: Session) => Promise<unknown>;

/**
 * A provider's mark, one size in every row of Settings (the library's
 * answer, 17 Nov 2026): its brand's mark alone at 20px, no tile; a plug
 * for a custom endpoint, which is no brand.
 */
const Mark = ({ provider }: { provider: OrganizationProviderId }) => {
  if (provider === "openai-compatible") {
    return <Icon icon={CableIcon} />;
  }
  const logo = marks[provider];
  return logo === undefined ? null : (
    <BrandIcon decorative logo={logo} name={provider} tile={false} />
  );
};

/** Whether `provider` shows a mark, so a row with none has no empty media. */
const hasMark = (provider: OrganizationProviderId): boolean =>
  provider === "openai-compatible" || marks[provider] !== undefined;

/** How a provider's calls went lately: a word for its badge, and why where they fail. */
const useStatus = () => {
  const { t, i18n } = useLingui();
  return ({
    status,
    updatedAt,
  }: Pick<AiProviderListed, "status" | "updatedAt">): {
    word: string;
    tone: "success" | "destructive" | "default";
    why?: string;
  } => {
    const unused = { word: t`Not used yet`, tone: "default" as const };
    if (status === null) {
      return unused;
    }
    // What was recorded before this key was saved was the old key's.
    const since = (at: number | null) =>
      at !== null && at >= updatedAt ? at : null;
    const lastOkAt = since(status.lastOkAt);
    const lastFailedAt = since(status.lastFailedAt);
    const { lastFailure } = status;
    if (
      lastOkAt !== null &&
      (lastFailedAt === null || lastOkAt >= lastFailedAt)
    ) {
      return {
        word: t({ message: "Working", context: "a provider's key works" }),
        tone: "success",
      };
    }
    if (lastFailedAt === null) {
      return unused;
    }
    const kind =
      lastFailure !== null && Object.hasOwn(failureKinds, lastFailure)
        ? failureKinds[lastFailure]
        : undefined;
    return {
      word: t`Not working`,
      tone: "destructive",
      why: kind === undefined ? undefined : i18n._(kind),
    };
  };
};

/** The models chosen, the default first while there is one. */
const chosenOf = (choice: AiModelChoiceNow | null): string[] => {
  if (choice === null) {
    return [];
  }
  return choice.defaultModel === null
    ? choice.fallbacks
    : [choice.defaultModel, ...choice.fallbacks];
};

/** A model's name for people: the catalog's, or a custom endpoint's own. */
const nameOf = (
  model: string,
  providers: readonly Pick<AiProviderListed, "models">[]
): string => {
  for (const provider of providers) {
    const found = provider.models.find((each) => each.model === model);
    if (found !== undefined) {
      return found.name;
    }
  }
  return model.startsWith(compatiblePrefix)
    ? model.slice(compatiblePrefix.length)
    : model;
};

/** Why a change failed, in the person's words. */
const reasonOf = (error: unknown): string => changeFailureText(error);

/** `work`, refused with why in the person's words: core's refusal, or the provider's. */
const withReason = async <T,>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw new Error(reasonOf(error), { cause: error });
  }
};

/** Why a test failed, by core's code: this page's short words, else the chat's own. */
const testFailureText = (code: string, i18n: I18n): string => {
  const short = Object.hasOwn(testFailures, code)
    ? testFailures[code]
    : undefined;
  return short === undefined ? failureMessage(code) : i18n._(short);
};

/**
 * Checks a provider's key with one tiny call: undefined when it works,
 * else why not, in this page's words. Core's own refusal of the check, or
 * no answer, throws, said as any other failure is.
 */
const useCheckKey = (
  provider: OrganizationProviderId,
  label: string,
  model: string | undefined
) => {
  const { i18n, t } = useLingui();
  const core = useCore();
  const router = useRouter();
  return async (): Promise<string | undefined> => {
    const outcome = await core
      .withSession(
        async (session) => await session.aiProviders.test(provider, model)
      )
      .catch((error: unknown) => {
        throw new Error(failureText(error), { cause: error });
      });
    // How its calls go is read again: the check was one.
    void router.invalidate();
    if (outcome.ok) {
      return undefined;
    }
    // The saved key itself refused: said with whose refusal it was.
    return outcome.code === "model.provider_key_failed"
      ? t`${label} refused this key`
      : testFailureText(outcome.code, i18n);
  };
};

/** Where a provider's key stands, as its dialog says at the top. */
type KeyState =
  | { is: "working" }
  | { is: "failed"; reason?: string | undefined }
  | { is: "checking" }
  | { is: "unused" };

/** Where the key stands by how its calls went lately (`useStatus`). */
const keyStateOf = ({
  tone,
  why,
}: ReturnType<ReturnType<typeof useStatus>>): KeyState => {
  if (tone === "success") {
    return { is: "working" };
  }
  return tone === "destructive"
    ? { is: "failed", reason: why }
    : { is: "unused" };
};

/** The words of where a key stands, its last four where it works or waits. */
const useKeyWords = () => {
  const { t } = useLingui();
  return (state: KeyState, last: string): string => {
    if (state.is === "checking") {
      return t`Checking…`;
    }
    if (state.is === "working") {
      return t`Working · key ends in ${last}`;
    }
    // No call with it yet: what the page knows is which key it is.
    if (state.is === "unused") {
      return t`Key ends in ${last}`;
    }
    const { reason } = state;
    return reason === undefined ? t`Not working` : t`Not working · ${reason}`;
  };
};

/**
 * One line under a provider's name: a dot and where its key stands, and
 * Check again beside it. With no model to ask (an endpoint of one's own
 * before one is named), what to do instead.
 */
const KeyStatus = ({
  state,
  last,
  canCheck,
  onCheck,
  children,
}: {
  state: KeyState;
  last: string;
  canCheck: boolean;
  onCheck: () => void;
  /** Remove key, quiet, at the line's end. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const wordsOf = useKeyWords();
  const cannot = t`Name a model it serves, under AI providers, to check it.`;
  return (
    <div {...stylex.props(styles.keyStatus)}>
      <span {...stylex.props(styles.keyWords)}>
        <span
          aria-hidden="true"
          {...stylex.props(
            styles.dot,
            state.is === "working" && styles.dotWorking,
            state.is === "failed" && styles.dotFailed
          )}
        />
        <output {...stylex.props(canCheck && styles.keyText)}>
          <Text as="span" color="muted" size="sm">
            {canCheck ? wordsOf(state, last) : cannot}
          </Text>
        </output>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label={t`Check again`}
              disabled={!canCheck || state.is === "checking"}
              onClick={onCheck}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={RefreshCwIcon} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{canCheck ? t`Check again` : cannot}</TooltipContent>
        </Tooltip>
      </span>
      {children}
    </div>
  );
};

/** Saves a new key at the provider's own address, with an endpoint's output limit. */
type Replace = (key: string, outputLimit: number | null) => Promise<Saved>;

/**
 * What Manage shows of a provider: where its key stands, with Check again;
 * a new key, checked with its provider before it is saved; and Remove key,
 * with a hold. A key the provider refuses leaves the old one in place, as
 * core keeps one key a provider. An endpoint of one's own has its output
 * limit above the key, saved with the key pasted below it. It is there only while the dialog is, so
 * each opening starts from how the provider stands then.
 */
const ManageKey = ({
  provider,
  onDone,
  onReplace,
  onDelete,
  testModel,
  checkKey,
}: {
  provider: AiProviderListed;
  /** Closes the dialog. */
  onDone: () => void;
  /** Checks and saves the key: the chat model it set, by name, or null. */
  onReplace: Replace;
  onDelete: () => Promise<void>;
  /** The model a check asks; null when there is none to ask yet. */
  testModel: string | undefined | null;
  /** One tiny call: undefined when the key works, else why not (`useCheckKey`). */
  checkKey: () => Promise<string | undefined>;
}) => {
  const { t } = useLingui();
  const statusOf = useStatus();
  // What a check here found; until one, how its calls went lately.
  const [checked, setChecked] = useState<KeyState>();
  const { label } = provider;
  const last = provider.mask.replace("…", "");
  const state = checked ?? keyStateOf(statusOf(provider));
  const endpoint = provider.provider === "openai-compatible";
  const [outputLimit, setOutputLimit] = useState(
    provider.maxOutputTokens ?? null
  );
  const recheck = async (): Promise<void> => {
    setChecked({ is: "checking" });
    try {
      const reason = await checkKey();
      setChecked(
        reason === undefined ? { is: "working" } : { is: "failed", reason }
      );
    } catch (error) {
      setChecked({ is: "failed", reason: reasonOf(error) });
    }
  };
  // Core checks the key before it saves it, in the one add: nothing is
  // tested again here (Check again does that) and nothing is rolled back.
  const check = async (key: string): Promise<string> => {
    if (!isOutputLimit(outputLimit)) {
      throw new Error(
        t`Fix the output token limit first, then paste the key again.`
      );
    }
    try {
      const { model, caveat } = await onReplace(key, outputLimit);
      // The page says it: nothing to read here, so the dialog closes.
      if (caveat) {
        return "";
      }
      // Accepted is not yet working: the dot waits for a call or a check.
      setChecked({ is: "unused" });
      return model === null
        ? t`Key accepted and saved.`
        : t`Key accepted and saved. ${model} is now in your chats.`;
    } catch (error) {
      // Nothing was saved, so the key in use keeps its state at the top;
      // under the field only what to do next.
      throw new Error(reasonOf(error), { cause: error });
    }
  };
  // Why the last removal failed, said under the field.
  const [kept, setKept] = useState<string>();
  // Throws where it failed, so the button never says it removed the key.
  const remove = async (): Promise<void> => {
    setKept(undefined);
    try {
      await onDelete();
    } catch (error) {
      setKept(reasonOf(error));
      throw error;
    }
    onDone();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span {...stylex.props(styles.named)}>
            <Mark provider={provider.provider} />
            {label}
          </span>
        </DialogTitle>
        <KeyStatus
          canCheck={testModel !== null}
          last={last}
          onCheck={() => {
            void recheck();
          }}
          state={state}
        >
          <HoldButton
            labels={{
              holdTo: () => t`Hold to remove the key`,
              ask: () => t`Remove the ${label} key?`,
              confirm: t`Remove`,
              cancel: t`Cancel`,
            }}
            errorText={t`Not removed`}
            loadingText={t`Removing`}
            onConfirm={remove}
            successText={t`Removed`}
            size="sm"
            style={styles.removeKey}
            variant="ghost"
          >
            {t`Remove key`}
          </HoldButton>
        </KeyStatus>
      </DialogHeader>
      <DialogBody style={styles.keyBody}>
        {endpoint ? (
          <OutputLimitField
            onValueChange={setOutputLimit}
            value={outputLimit}
          />
        ) : null}
        <PasteKey
          check={check}
          description={
            endpoint
              ? t`To change only the output token limit, paste the current key again.`
              : undefined
          }
          label={t`New key`}
          onWorked={onDone}
          placeholder={keyStarts[provider.provider]}
        />
        {kept === undefined ? null : (
          <Alert variant="destructive">{kept}</Alert>
        )}
      </DialogBody>
    </>
  );
};

/** Managing a provider, in a dialog over Settings. */
const KeyDialog = ({
  open,
  onOpenChange,
  ...managed
}: Omit<ComponentProps<typeof ManageKey>, "onDone"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent>
      <ManageKey
        {...managed}
        onDone={() => {
          onOpenChange(false);
        }}
      />
    </DialogContent>
  </Dialog>
);

/** One connected provider: its mark, its name over its key's last four, how its calls go, and Manage. */
const ProviderRow = ({
  provider,
  testModel,
  editable,
  onReplace,
  onDelete,
}: {
  provider: AiProviderListed;
  /** The model a test asks; null when there is none to ask yet (a custom endpoint before a model is named). */
  testModel: string | undefined | null;
  editable: boolean;
  onReplace: Replace;
  onDelete: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const statusOf = useStatus();
  const [managing, setManaging] = useState(false);
  const { label } = provider;
  const checkKey = useCheckKey(
    provider.provider,
    label,
    testModel ?? undefined
  );
  const last = provider.mask.replace("…", "");
  const status = statusOf(provider);
  // A line of its own only where something is wrong.
  const trouble = status.why;
  return (
    <Item size="xs">
      {hasMark(provider.provider) ? (
        <ItemMedia align="center">
          <Mark provider={provider.provider} />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>{`•••• ${last}`}</ItemDescription>
        {trouble === undefined ? null : (
          <ItemDescription>{trouble}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <span {...stylex.props(styles.ends)}>
          <Badge size="sm" variant={status.tone}>
            {status.word}
          </Badge>
          {editable ? (
            <>
              <Button
                aria-label={t`Manage ${label}`}
                onClick={() => {
                  setManaging(true);
                }}
                size="sm"
                variant="ghost"
              >
                {t`Manage`}
              </Button>
              <KeyDialog
                onDelete={onDelete}
                onOpenChange={setManaging}
                onReplace={onReplace}
                open={managing}
                provider={provider}
                testModel={testModel}
                checkKey={checkKey}
              />
            </>
          ) : null}
        </span>
      </ItemActions>
    </Item>
  );
};

/** A saved key: the chat model it set, and whether the page has more to say of it. */
interface Saved {
  /** By name; null where it set none. */
  model: string | null;
  /**
   * Saved, but not simply working: the page says what is left, so nothing
   * else says it works.
   */
  caveat: boolean;
}

/** Checks and saves a key, or throws with why not. */
type Connect = (
  provider: OrganizationProviderId,
  key: string,
  baseUrl: string,
  outputLimit: number | null
) => Promise<Saved>;

/**
 * Adding a provider once one is connected: the library's Add connection
 * sheet, the providers not connected yet as tiles, grouped by where they
 * run, then the chosen one's key, with the link to where its keys are made.
 * `connect` adds and tests it, and throws with the provider's reason, which
 * the sheet says under the key. The tiles stay as they were when the sheet
 * opened, so the provider just connected keeps its sheet open on its
 * connected step while the page reads again. `trigger` names the button
 * that opens it, where that isn't any provider.
 */
const AddProviderSheet = ({
  offered,
  connect,
  trigger,
}: {
  offered: AiProvidersListing["offered"];
  connect: Connect;
  trigger?: string;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(offered);
  if (!open && offered.length === 0) {
    return null;
  }
  const regions = [
    { id: "eu", label: t`European Union` },
    { id: "us", label: t`United States` },
    { id: "global", label: t`Global` },
    { id: "custom", label: t`Your own endpoint` },
  ] as const;
  const groups = regions
    .map(({ id, label }) => ({
      id,
      label,
      providers: shown
        .filter(({ provider }) => aiProviders[provider].region === id)
        .map(({ provider, label: name }) => {
          const brand = marks[provider];
          const keyHint = keyStarts[provider];
          const keyUrl = keyPages[provider];
          const [address] = Object.values(aiProviders[provider].baseUrls);
          return {
            id: provider,
            name,
            host:
              address === undefined
                ? t`Wherever your endpoint runs`
                : new URL(address).host,
            ...(brand === undefined ? { icon: CableIcon } : { logo: brand }),
            ...(keyHint === undefined ? {} : { keyHint }),
            ...(keyUrl === undefined ? {} : { keyUrl }),
            ...(provider === "openai-compatible" ? { address: true } : {}),
          };
        }),
    }))
    .filter(({ providers }) => providers.length > 0);
  return (
    <AddConnection
      groups={groups}
      onConnect={async ({ provider, key, address, outputLimit }) => {
        // A provider connected since the sheet opened stays in its tiles.
        // Its key can be replaced only from its row.
        const addable = offered.find((each) => each.provider === provider);
        if (addable === undefined) {
          const tile = shown.find((each) => each.provider === provider);
          const name = tile === undefined ? provider : tile.label;
          throw new Error(t`${name} is connected already.`);
        }
        const { caveat } = await withReason(
          connect(addable.provider, key, address ?? "", outputLimit)
        );
        return { quiet: caveat };
      }}
      onOpenChange={(next) => {
        if (next) {
          setShown(offered);
        }
        setOpen(next);
      }}
      open={open}
      words={{
        trigger: trigger ?? t`Add a provider`,
        title: t`Add a provider`,
      }}
    />
  );
};

/** A custom endpoint's models: those chosen, and those named here. */
const namedOf = (chosen: readonly string[], namedHere: readonly string[]) => [
  ...new Set(
    [...chosen, ...namedHere].filter((model) =>
      model.startsWith(compatiblePrefix)
    )
  ),
];

/** Naming a model a custom endpoint serves, so it can be chosen. */
const NameModel = ({ onName }: { onName: (model: string) => void }) => {
  const { t } = useLingui();
  const [name, setName] = useState("");
  const valid = compatibleModelNamePattern.test(name.trim());
  const add = (): void => {
    if (valid) {
      onName(`${compatiblePrefix}${name.trim()}`);
      setName("");
    }
  };
  return (
    <SettingRow
      help={t`As your endpoint names it, such as llama-3.3-70b`}
      label={t`Your endpoint's model`}
    >
      <div {...stylex.props(styles.inline)}>
        <Input
          style={styles.grow}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              add();
            }
          }}
          onValueChange={setName}
          size="sm"
          value={name}
        />
        <Button variant="outline" disabled={!valid} onClick={add} size="sm">
          {t`Add`}
        </Button>
      </div>
    </SettingRow>
  );
};

/** The fallbacks, in order, each moved or removed where they may change. */
const Fallbacks = ({
  fallbacks,
  providers,
  frozen,
  editable,
  onChange,
}: {
  fallbacks: readonly string[];
  providers: readonly AiProviderListed[];
  frozen: boolean;
  editable: boolean;
  onChange: (next: string[]) => void;
}) => {
  const { t } = useLingui();
  const move = (from: number, to: number): string[] => {
    const next = [...fallbacks];
    const [moved] = next.splice(from, 1);
    if (moved !== undefined) {
      next.splice(to, 0, moved);
    }
    return next;
  };
  return (
    <FactRow
      help={t`Used in this order when the main model's provider is down`}
      label={t`Fallback models`}
    >
      <ol aria-label={t`Fallback models`} {...stylex.props(styles.list)}>
        {fallbacks.map((model, at) => {
          const name = nameOf(model, providers);
          return (
            <li key={model} {...stylex.props(styles.fallback)}>
              <div {...stylex.props(styles.grow)}>
                <Text as="span" size="sm">
                  {name}
                </Text>
              </div>
              {editable ? (
                <>
                  <Button
                    aria-label={t`Move ${name} up`}
                    disabled={frozen || at === 0}
                    onClick={() => {
                      onChange(move(at, at - 1));
                    }}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <Icon icon={ChevronUpIcon} />
                  </Button>
                  <Button
                    aria-label={t`Move ${name} down`}
                    disabled={frozen || at === fallbacks.length - 1}
                    onClick={() => {
                      onChange(move(at, at + 1));
                    }}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <Icon icon={ChevronDownIcon} />
                  </Button>
                  <Button
                    aria-label={t`Remove ${name} from the fallbacks`}
                    disabled={frozen}
                    onClick={() => {
                      onChange(fallbacks.filter((each) => each !== model));
                    }}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <Icon icon={XIcon} />
                  </Button>
                </>
              ) : null}
            </li>
          );
        })}
      </ol>
    </FactRow>
  );
};

/**
 * The model for small tasks, saved as it is chosen: Automatic, named by
 * the model it goes to now, or one of the connected providers' models.
 * One chosen that can't be used now (its provider removed, or the model
 * no longer offered) stays in the field, not to be chosen again, with a
 * warning that Automatic's is used meanwhile, for whoever reads the row.
 * On Grasp's AI, Grasp's own model for them: shown, not offered, as what
 * was chosen waits for the organization's own keys.
 */
const SmallModel = ({
  providers,
  named,
  defaultModel,
  small,
  offered,
  automatic,
  onGrasp,
  editable,
  onChoose,
}: {
  providers: readonly AiProviderListed[];
  /** The custom endpoint's models named so far. */
  named: readonly string[];
  defaultModel: string | null;
  small: AiSmallModelListed;
  /** Every provider an admin can add: what names a model of one removed. */
  offered: AiProvidersListing["offered"];
  /** The model Automatic goes to now: none, and no row on the organization's own keys, until there is a default. */
  automatic: string | null;
  /** Grasp's model for small tasks while the organization runs on Grasp's AI, which they go to whatever was chosen. */
  onGrasp: string | undefined;
  editable: boolean;
  onChoose: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const words = useSaveWords();
  const [status, setStatus] = useState<SettingRowState>("idle");
  const [last, setLast] = useState<string | null>();
  const save = (next: string | null): void => {
    setLast(next);
    setStatus("saving");
    void (async () => {
      setStatus((await onChoose(next)) ? "saved" : "failed");
    })();
  };
  const label = t`Small-task model`;
  if (onGrasp !== undefined) {
    return (
      <ReadOnlyRow
        help={t`Your organization uses Grasp AI`}
        label={label}
        value={onGrasp}
      />
    );
  }
  if (automatic === null) {
    return null;
  }
  const modelName = nameOf(automatic, providers);
  const automaticName =
    automatic === defaultModel
      ? t`Automatic: same as the main model`
      : t`Automatic: ${modelName}`;
  const unusable =
    small.chosen !== null && !small.usable ? small.chosen : undefined;
  const help = t`Used for chat titles and other short background text`;
  return (
    <>
      {editable ? (
        <SettingRow
          help={help}
          label={label}
          onRetry={() => {
            if (last !== undefined) {
              save(last);
            }
          }}
          status={status}
          {...words}
        >
          <Combobox
            disabled={status === "saving"}
            items={[
              { value: automaticValue, label: automaticName },
              ...(unusable === undefined
                ? []
                : [
                    {
                      value: unusable,
                      label: nameOf(unusable, offered),
                      disabled: true,
                    },
                  ]),
              ...modelItems(
                providers,
                named,
                unusable === undefined ? [] : [unusable],
                t`Recommended`
              ),
            ]}
            style={styles.control}
            onValueChange={(model) => {
              if (model !== null && model !== "") {
                save(model === automaticValue ? null : model);
              }
            }}
            placeholder={t`Search models`}
            size="sm"
            value={small.chosen ?? automaticValue}
          >
            <ComboboxEmpty>{t`No model has that name`}</ComboboxEmpty>
          </Combobox>
        </SettingRow>
      ) : (
        <ReadOnlyRow
          help={help}
          label={label}
          value={
            small.chosen === null
              ? automaticName
              : nameOf(small.chosen, offered)
          }
        />
      )}
      {unusable === undefined ? null : (
        <RowAlert variant="warning">
          {t`The model you chose for small tasks isn't available anymore, so Automatic is used. Choose another model, or keep Automatic.`}
        </RowAlert>
      )}
    </>
  );
};

/** The model chosen for small tasks can't be used now, so Automatic's is: never on Grasp's AI, whose one model they go to. */
const smallUnusable = (
  small: AiSmallModelListed,
  onGrasp: string | undefined
) =>
  onGrasp === undefined &&
  small.automatic !== null &&
  small.chosen !== null &&
  !small.usable;

/**
 * How Advanced routing stands, in a few words, said while it is folded:
 * Automatic while nothing in it was changed, else its fallbacks and the
 * model for small tasks. Its fallbacks alone while small tasks have no
 * model to go to (the main model's provider was removed, and nothing is
 * left to fall back on), as the fold then has no row for them.
 */
const useRoutingSummary = () => {
  const { t } = useLingui();
  return ({
    fallbacks,
    smallTasks,
    smallModel,
    unusable,
  }: {
    fallbacks: number;
    /** Small tasks have a model to go to. */
    smallTasks: boolean;
    /** The model small tasks go to, by name; none for Automatic. */
    smallModel: string | undefined;
    /** The model chosen for them can't be used now. */
    unusable: boolean;
  }): string => {
    if (unusable) {
      return t`Small-task model unavailable`;
    }
    if (!smallTasks) {
      return t`${plural(fallbacks, {
        0: "No fallbacks",
        one: "# fallback",
        other: "# fallbacks",
      })}`;
    }
    if (smallModel !== undefined) {
      return t`${plural(fallbacks, {
        0: `${smallModel} for small tasks`,
        one: `# fallback · ${smallModel} for small tasks`,
        other: `# fallbacks · ${smallModel} for small tasks`,
      })}`;
    }
    return t`${plural(fallbacks, {
      0: "Automatic",
      one: "# fallback · Automatic small tasks",
      other: "# fallbacks · Automatic small tasks",
    })}`;
  };
};

/**
 * What else decides where a call goes, folded under one row that says how
 * it stands. Open from the start, and opened as it happens, while the model
 * chosen for small tasks can't be used (`attention`), so the warning inside
 * is seen; never folded by itself, so fixing that doesn't shut it.
 */
const RoutingFold = ({
  summary,
  attention,
  children,
}: {
  summary: string;
  attention: boolean;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(attention);
  const [was, setWas] = useState(attention);
  if (was !== attention) {
    setWas(attention);
    if (attention) {
      setOpen(true);
    }
  }
  return (
    <div {...stylex.props(styles.part)}>
      <Collapsible onOpenChange={setOpen} open={open}>
        <CollapsibleTrigger style={styles.routingTrigger}>
          <span {...stylex.props(styles.routingWords)}>
            {t`Advanced routing`}{" "}
            {open ? null : (
              <Text as="span" color="muted" size="sm">
                {summary}
              </Text>
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent asChild>
          <div>
            <FieldGroup>{children}</FieldGroup>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

/** Advanced routing: the fallbacks, in order, and the model for small tasks; nothing while there is neither to show. */
const Routing = ({
  providers,
  offered,
  onGrasp,
  choice,
  named,
  small,
  frozen,
  editable,
  onChooseFallbacks,
  onChooseSmall,
}: {
  providers: readonly AiProviderListed[];
  offered: AiProvidersListing["offered"];
  /** Grasp's model for small tasks while the organization runs on Grasp's AI. */
  onGrasp: string | undefined;
  choice: AiModelChoiceNow | null;
  /** The custom endpoint's models named so far. */
  named: readonly string[];
  small: AiSmallModelListed;
  /** The fallbacks can't change now: a save runs, or there is no main model to save them with. */
  frozen: boolean;
  editable: boolean;
  onChooseFallbacks: (next: string[]) => void;
  onChooseSmall: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const summaryOf = useRoutingSummary();
  const fallbacks = choice?.fallbacks ?? [];
  const addable =
    editable && choice !== null && fallbacks.length < fallbacksMax;
  if (!addable && fallbacks.length === 0 && small.automatic === null) {
    return null;
  }
  const unusable = smallUnusable(small, onGrasp);
  const chosenSmall =
    small.chosen === null ? undefined : nameOf(small.chosen, offered);
  return (
    <RoutingFold
      attention={unusable}
      summary={summaryOf({
        fallbacks: fallbacks.length,
        smallTasks: onGrasp !== undefined || small.automatic !== null,
        smallModel: onGrasp ?? chosenSmall,
        unusable,
      })}
    >
      {fallbacks.length === 0 ? null : (
        <Fallbacks
          editable={editable}
          fallbacks={fallbacks}
          frozen={frozen}
          onChange={onChooseFallbacks}
          providers={providers}
        />
      )}
      {addable ? (
        <SettingRow
          help={t`For when the main model's provider is down`}
          label={t`Add a fallback`}
        >
          <Combobox
            disabled={frozen}
            items={modelItems(
              providers,
              named,
              chosenOf(choice),
              t`Recommended`
            )}
            style={styles.control}
            onValueChange={(model) => {
              if (model !== null && model !== "") {
                onChooseFallbacks([...fallbacks, model]);
              }
            }}
            placeholder={t`Search models`}
            size="sm"
            value={null}
          >
            <ComboboxEmpty>{t`No model has that name`}</ComboboxEmpty>
          </Combobox>
        </SettingRow>
      ) : null}
      <SmallModel
        automatic={small.automatic}
        defaultModel={choice?.defaultModel ?? null}
        editable={editable}
        named={named}
        offered={offered}
        onChoose={onChooseSmall}
        onGrasp={onGrasp}
        providers={providers}
        small={small}
      />
    </RoutingFold>
  );
};

/**
 * What the main model is for: on Grasp's AI, only once the organization
 * switches to its own keys. That small tasks go to a cheaper one by
 * themselves is said only while it is so: not on Grasp's AI, not when an
 * admin chose their model, nor when Automatic's is the main model itself.
 */
const useMainHelp = (
  small: AiSmallModelListed,
  defaultModel: string | null,
  onGrasp: string | undefined
): string => {
  const { t } = useLingui();
  if (onGrasp !== undefined) {
    return t`Used once you switch to Organization AI.`;
  }
  const onItsOwn =
    (small.chosen === null || !small.usable) &&
    small.automatic !== null &&
    small.automatic !== defaultModel;
  return onItsOwn
    ? t`The default for chats, apps, and workflows. Small background tasks automatically use a low-cost model.`
    : t`The default for chats, apps, and workflows.`;
};

/** The main model, saved as it is chosen, over Advanced routing: the card's parts under its providers. */
const Models = ({
  providers,
  offered,
  onGrasp,
  choice,
  small,
  editable,
  onChoose,
  onChooseSmall,
}: {
  providers: readonly AiProviderListed[];
  offered: AiProvidersListing["offered"];
  /** Grasp's model for small tasks while the organization runs on Grasp's AI. */
  onGrasp: string | undefined;
  /** As core read it: never a model of a provider no longer connected. */
  choice: AiModelChoiceNow | null;
  small: AiSmallModelListed;
  editable: boolean;
  onChoose: (choice: AiModelChoice) => Promise<boolean>;
  onChooseSmall: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const words = useSaveWords();
  const [status, setStatus] = useState<SettingRowState>("idle");
  const [last, setLast] = useState<AiModelChoice>();
  // None once the provider it was of is removed: the fallbacks wait for
  // a new one, as a choice is saved with its default.
  const defaultModel = choice?.defaultModel ?? null;
  const chosen = chosenOf(choice);
  const [namedHere, setNamedHere] = useState<string[]>([]);
  const named = namedOf(
    small.chosen !== null && small.usable ? [...chosen, small.chosen] : chosen,
    namedHere
  );
  const custom = providers.some(
    ({ provider }) => provider === "openai-compatible"
  );
  const fallbacks = choice?.fallbacks ?? [];
  const save = (next: AiModelChoice): void => {
    setLast(next);
    setStatus("saving");
    void (async () => {
      setStatus((await onChoose(next)) ? "saved" : "failed");
    })();
  };
  const chooseFallbacks = (next: string[]): void => {
    if (defaultModel !== null) {
      save({ defaultModel, fallbacks: next });
    }
  };
  const help = useMainHelp(small, defaultModel, onGrasp);
  let defaultName = t`None: its provider was removed.`;
  if (choice === null) {
    defaultName = t`None yet`;
  } else if (defaultModel !== null) {
    defaultName = nameOf(defaultModel, providers);
  }
  return (
    <>
      <div {...stylex.props(styles.part)}>
        <FieldGroup>
          {editable && custom ? (
            <NameModel
              onName={(model) => {
                setNamedHere((now) =>
                  now.includes(model) ? now : [...now, model]
                );
              }}
            />
          ) : null}
          {editable ? (
            <SettingRow
              help={help}
              label={t`Main model`}
              onRetry={() => {
                if (last !== undefined) {
                  save(last);
                }
              }}
              status={status}
              {...words}
            >
              <ModelPicker
                disabled={status === "saving"}
                providers={providers}
                named={named}
                value={defaultModel}
                onChoose={(defaultChoice) => {
                  save({
                    defaultModel: defaultChoice,
                    fallbacks: fallbacks.filter(
                      (each) => each !== defaultChoice
                    ),
                  });
                }}
              />
            </SettingRow>
          ) : (
            <ReadOnlyRow
              help={help}
              label={t`Main model`}
              value={defaultName}
            />
          )}
          {choice !== null && defaultModel === null && editable ? (
            <RowAlert variant="warning">
              {t`The main model's provider was removed. Choose a new main model.`}
            </RowAlert>
          ) : null}
        </FieldGroup>
      </div>
      <Routing
        choice={choice}
        editable={editable}
        frozen={status === "saving" || defaultModel === null}
        named={named}
        offered={offered}
        onChooseFallbacks={chooseFallbacks}
        onChooseSmall={onChooseSmall}
        onGrasp={onGrasp}
        providers={providers}
        small={small}
      />
    </>
  );
};

/** The model a test of `provider` asks: its small model, or for a custom endpoint the first of its models chosen; null when it has none yet. */
const testModelOf = (
  provider: OrganizationProviderId,
  choice: AiModelChoiceNow | null
): string | undefined | null => {
  if (provider !== "openai-compatible") {
    return undefined;
  }
  return (
    chosenOf(choice).find((model) => model.startsWith(compatiblePrefix)) ?? null
  );
};

/** The models Grasp's AI runs on, as a sentence names them: the main one, and the one for small tasks when it is another. */
const useGraspModels = () => {
  const { t } = useLingui();
  return (grasp: GraspAiListed): string => {
    const model = grasp.model.name;
    const smallModel = grasp.small.name;
    return model === smallModel
      ? model
      : t`${model}, and ${smallModel} for small tasks`;
  };
};

/**
 * Why Grasp's AI doesn't answer everything asked of it now, in words; undefined
 * while it does. A chat that can't start isn't all of it off: a smaller
 * request may still fit.
 */
const useGraspTrouble = () => {
  const { t } = useLingui();
  return ({
    available,
    month,
    chatsBlocked,
  }: GraspAiListed): string | undefined => {
    if (!available) {
      return t`Grasp AI is unavailable. Contact Grasp support.`;
    }
    const limit = formatDollars(month.limitUsd);
    if (month.reached) {
      return t`You’ve reached this month’s Grasp AI limit of ${limit}. It resets next month.`;
    }
    if (chatsBlocked === null) {
      return undefined;
    }
    return {
      limit: t`Chats using Grasp AI can’t start because the monthly limit of ${limit} is lower than the amount one chat request reserves. Smaller requests may still work. Contact Grasp support to raise the limit or change the model.`,
      spent: t`Chats using Grasp AI can’t start because too little of this month’s ${limit} limit is left for one chat request. Smaller requests may still work. The limit resets next month.`,
      held: t`Chats using Grasp AI can’t start right now because part of this month’s ${limit} limit is reserved for requests that are still running or under review. Reserved money isn’t spent. Smaller requests may still work. Try again later, or contact Grasp support if this continues.`,
    }[chatsBlocked];
  };
};

/** What switching to `to` does, for everyone, said before it happens. */
const useSwitchConsequence = () => {
  const { t } = useLingui();
  const graspModelsOf = useGraspModels();
  const troubleOf = useGraspTrouble();
  return (to: AiSource, listing: AiProvidersListing): string => {
    const { grasp: graspAi, providers, choice } = listing;
    if (to === "grasp") {
      const model = graspModelsOf(graspAi);
      const limit = formatDollars(graspAi.month.limitUsd);
      const said = graspAi.month.reached
        ? [
            t`This month’s Grasp AI limit of ${limit} is already reached. Requests using Grasp AI will stop until next month.`,
          ]
        : [
            t`Grasp AI becomes the default for chats, apps, and workflows, using ${model}, up to ${limit} a month.`,
            troubleOf(graspAi),
          ];
      if (providers.length > 0 && listing.access.organization) {
        said.push(
          t`Your provider keys stay saved, so you can switch back at any time.`
        );
      }
      return said.filter((each) => each !== undefined).join(" ");
    }
    if (providers.length === 0) {
      return t`You have no provider connected, so AI stops for requests using Organization AI until you add one.`;
    }
    const [first] = chosenOf(choice);
    if (first === undefined) {
      return t`You haven’t chosen a main model, so AI stops for requests using Organization AI until you choose one.`;
    }
    const model = nameOf(first, providers);
    return t`Your organization pays its provider directly for requests using ${model}.`;
  };
};

/**
 * What the dialog asks before a switch to `to`, with its answers. It lives
 * only while the dialog is open, so each question starts at rest: none shows
 * how the switch before it went.
 */
const SwitchQuestion = ({
  to,
  listing,
  working,
  onConfirm,
}: {
  to: AiSource;
  /** The listing the question was asked over. */
  listing: AiProvidersListing;
  /** The switch runs: there is nothing left to cancel. */
  working: boolean;
  onConfirm: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const consequenceOf = useSwitchConsequence();
  const change = useAction(onConfirm, {
    loadingText: t`Switching`,
    successText: t`Switched`,
    errorText: t`Not switched`,
  });
  const [refused, setRefused] = useState<string>();
  const toGrasp = to === "grasp";
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {toGrasp ? t`Switch to Grasp AI?` : t`Switch to Organization AI?`}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {consequenceOf(to, listing)}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {refused === undefined ? null : (
        <Alert variant="destructive">{refused}</Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={working}>{t`Cancel`}</AlertDialogCancel>
        <Button
          errorText={change.labels.error}
          loadingText={change.labels.loading}
          onClick={() => {
            setRefused(undefined);
            void (async () => {
              const result = await change.run();
              if (!result.ok && !("busy" in result)) {
                setRefused(reasonOf(result.error));
              }
            })();
          }}
          size="sm"
          status={change.status}
          successText={change.labels.success}
        >
          {toGrasp ? t`Switch to Grasp AI` : t`Switch to Organization AI`}
        </Button>
      </AlertDialogFooter>
    </>
  );
};

/**
 * The switch to the other source, which asks first, as it moves every
 * chat, App and workflow at once. Refused, it says why in the dialog, which
 * stays open to try again.
 */
const SwitchSource = ({
  listing,
  busy,
  onSwitch,
}: {
  listing: AiProvidersListing;
  busy: boolean;
  onSwitch: (source: AiSource) => Promise<void>;
}) => {
  const { t } = useLingui();
  const other: AiSource = listing.source === "grasp" ? "own" : "grasp";
  const [asking, setAsking] = useState(false);
  // What was asked, kept while the dialog closes over a page that has
  // switched already, so its words never turn around.
  const [asked, setAsked] = useState({ to: other, listing });
  // Held open while it switches: Escape and Cancel wait for the answer, so
  // a refusal is always read.
  const [working, setWorking] = useState(false);
  return (
    <>
      <Button
        disabled={busy}
        onClick={() => {
          setAsked({ to: other, listing });
          setAsking(true);
        }}
        size="sm"
        variant="outline"
      >
        {other === "grasp"
          ? t`Switch to Grasp AI`
          : t`Switch to Organization AI`}
      </Button>
      <AlertDialog
        onOpenChange={(next, details) => {
          if (working) {
            details.cancel();
            return;
          }
          setAsking(next);
        }}
        open={asking}
      >
        <AlertDialogContent>
          <SwitchQuestion
            listing={asked.listing}
            onConfirm={async () => {
              setWorking(true);
              await onSwitch(asked.to).finally(() => {
                setWorking(false);
              });
              setAsking(false);
            }}
            to={asked.to}
            working={working}
          />
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

/** The month's use of Grasp's AI against its limit, over a thin bar: near the limit it warns, in words too, and at it the bar is red, with the card's alert to say why. */
const GraspUsage = ({
  month: { spentUsd, limitUsd, reached },
}: {
  month: AiProvidersListing["grasp"]["month"];
}) => {
  const { t } = useLingui();
  const spent = formatDollars(spentUsd);
  const limit = formatDollars(limitUsd);
  let variant: ProgressVariant = "default";
  const near = !reached && spentUsd >= limitUsd * nearLimit;
  if (reached) {
    variant = "destructive";
  } else if (near) {
    variant = "warning";
  }
  return (
    <div {...stylex.props(styles.part, styles.usage)}>
      <Meter
        getAriaValueText={() => t`${spent} of ${limit}`}
        max={limitUsd}
        size="sm"
        // The last call before the limit may go past it: the bar is full.
        value={Math.min(spentUsd, limitUsd)}
        variant={variant}
      >
        <MeterLabel>{t`Monthly usage`}</MeterLabel>
        <MeterValue>{() => t`${spent} of ${limit}`}</MeterValue>
      </Meter>
      {near ? (
        <Text color="muted" size="sm">
          {t`Approaching monthly limit`}
        </Text>
      ) : null}
    </div>
  );
};

/**
 * Whose AI the organization runs on: Grasp's AI, paid for by use up to a
 * month's limit, or its own provider keys; and, for the organization's own
 * admins, the way to switch. On Grasp's AI the models its calls go to and
 * the month's use follow, a row each, while it is there to answer; why it
 * doesn't stands last. Shown where this deployment offers Grasp's AI, or
 * the organization is on it.
 */
const Source = ({
  listing,
  editable,
  busy,
  onSwitch,
}: {
  listing: AiProvidersListing;
  editable: boolean;
  busy: boolean;
  onSwitch: (source: AiSource) => Promise<void>;
}) => {
  const { t } = useLingui();
  const { source, grasp: graspAi } = listing;
  const disabled = useOrganizationAiDisabled(graspAi.available);
  const trouble = useGraspTrouble()(graspAi);
  if (!graspAi.available && source !== "grasp" && listing.access.organization) {
    return null;
  }
  const onGrasp = source === "grasp";
  return (
    <SettingsCard aria-label={t`AI source`}>
      <Item size="xs">
        <ItemContent>
          <ItemTitle>
            {onGrasp ? (
              <span {...stylex.props(styles.named)}>
                {t`Grasp AI`}
                {trouble === undefined ? (
                  <Badge size="sm" variant="success">
                    {t({ message: "Active", context: "Grasp's AI is in use" })}
                  </Badge>
                ) : null}
              </span>
            ) : (
              t`Organization AI`
            )}
          </ItemTitle>
          {onGrasp ? (
            <ItemDescription>
              {t`Managed by Grasp. Usage counts toward your organization’s monthly limit.`}
            </ItemDescription>
          ) : (
            <ItemDescription>
              {listing.access.organization
                ? t`Your organization pays its provider directly.`
                : disabled}
            </ItemDescription>
          )}
        </ItemContent>
        {editable &&
        (onGrasp ? listing.access.organization : graspAi.available) ? (
          <ItemActions>
            <SwitchSource busy={busy} listing={listing} onSwitch={onSwitch} />
          </ItemActions>
        ) : null}
      </Item>
      {onGrasp && graspAi.available ? (
        <>
          <div {...stylex.props(styles.part)}>
            <Item size="xs">
              <ItemContent>
                <ItemTitle>{t`Model`}</ItemTitle>
                <ItemDescription>
                  {t`The default for chats, apps, and workflows.`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Text as="span" size="sm">
                  {graspAi.model.name}
                </Text>
              </ItemActions>
            </Item>
          </div>
          {graspAi.small.model === graspAi.model.model ? null : (
            <div {...stylex.props(styles.part)}>
              <Item size="xs">
                <ItemContent>
                  <ItemTitle>{t`Small-task model`}</ItemTitle>
                  <ItemDescription>
                    {t`Used for chat titles and other short background text`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Text as="span" size="sm">
                    {graspAi.small.name}
                  </Text>
                </ItemActions>
              </Item>
            </div>
          )}
          <GraspUsage month={graspAi.month} />
        </>
      ) : null}
      {onGrasp && trouble !== undefined ? (
        <RowAlert variant="warning">{trouble}</RowAlert>
      ) : null}
    </SettingsCard>
  );
};

/** Adds `provider`'s key, with a custom endpoint's address and output limit. */
const addProvider = async (
  session: Session,
  provider: OrganizationProviderId,
  key: string,
  baseUrl: string,
  outputLimit: number | null
): Promise<AiProviderAdded> =>
  await session.aiProviders.add(
    providerRequest(provider, key, baseUrl, outputLimit)
  );

/**
 * Connecting the first provider, in the card its row will stand in:
 * Damsko's Connect API key block, the named providers as tiles, and the
 * chosen one's key; an OpenAI-compatible endpoint, which has an output
 * limit too, in the Add a provider sheet. `connect` checks and saves it, and
 * throws with the provider's reason, which is said under the key.
 */
const FirstProvider = ({
  offered,
  connect,
}: {
  offered: AiProvidersListing["offered"];
  connect: Connect;
}) => {
  const { t } = useLingui();
  const regions = {
    eu: { icon: <Flag flag={EU} />, label: t`European Union` },
    global: { icon: <Icon icon={GlobeIcon} />, label: t`Global` },
    us: { icon: <Flag flag={US} />, label: t`United States` },
  };
  const providers = offered.flatMap(({ provider, label }) => {
    const logo = marks[provider];
    const placeholder = keyStarts[provider];
    const { region } = aiProviders[provider];
    return region === "custom"
      ? []
      : [
          {
            id: provider,
            name: label,
            ...(logo === undefined ? {} : { logo }),
            ...(placeholder === undefined ? {} : { placeholder }),
            region: regions[region],
          },
        ];
  });
  return (
    <SettingsGroup
      footer={
        <AddProviderSheet
          connect={connect}
          offered={offered.filter(
            ({ provider }) => provider === "openai-compatible"
          )}
          trigger={t`Use an OpenAI-compatible endpoint`}
        />
      }
      title={t`AI providers`}
    >
      {/* A pasted key connects at once, as everywhere a key is pasted. */}
      <div onPaste={submitOnPaste} {...stylex.props(styles.contents)}>
        <ConnectApiKey
          aria-label={t`Providers`}
          onConnect={async ({ provider, key }) => {
            const chosen = offered.find((each) => each.provider === provider);
            if (chosen !== undefined) {
              await withReason(connect(chosen.provider, key, "", null));
            }
          }}
          labels={{
            change: t`Change`,
            connect: t`Connect`,
            connectName: (name) => t`Connect ${name}`,
            connected: t`Connected`,
            connecting: t`Connecting`,
            key: t`Key`,
            keyLine: (last, region) =>
              region === undefined
                ? t`Key …${last}`
                : t`Key …${last} · ${region}`,
            keyMissing: t`Paste the key.`,
            keyNote: t`Only its last four characters are shown again.`,
            notConnected: t`Not connected`,
            replaceKey: t`Replace key`,
          }}
          providers={providers}
        />
      </div>
    </SettingsGroup>
  );
};

/** Settings › AI providers, on what core listed; `editable` for the organization's own admins. */
export const AiProvidersSettings = ({
  listing,
  editable,
}: {
  listing: AiProvidersListing;
  editable: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  // A notice that must outlive the dialog or card the change came from.
  const [notice, setNotice] = useState<string>();
  const { providers, offered, choice } = listing;
  /** A change, then the page read again; false where it failed, which the page says. */
  const change = async (action: Change): Promise<boolean> => {
    setNotice(undefined);
    const done = await run(async (session) => {
      await changeThenRefresh(
        async () => {
          await action(session);
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
      return true;
    });
    return done === true;
  };
  /** A change from a dialog: it throws where it failed, so the dialog says why. */
  const changeOrThrow = async (action: Change): Promise<void> => {
    setNotice(undefined);
    await core.withSession(async (session) => {
      await changeThenRefresh(
        async () => {
          await action(session);
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  const connect: Connect = async (provider, key, baseUrl, outputLimit) => {
    // The chat model the key set, if any: core says it once, on the add.
    const set: Saved = { model: null, caveat: false };
    await changeOrThrow(async (session) => {
      try {
        const added = await addProvider(
          session,
          provider,
          key,
          baseUrl,
          outputLimit
        );
        // A model joins the chats only where they run on the
        // organization's own keys, not on Grasp's AI.
        set.model =
          listing.source === "grasp" ? null : (added.addedModel?.name ?? null);
        if (!added.checked) {
          set.caveat = true;
          setNotice(t`The key was saved without a check.`);
        }
      } catch (error) {
        if (codeOf(error) !== "ai_provider.model_setup_failed") {
          throw error;
        }
        // The key was saved. Refreshing can close the first provider card.
        set.caveat = true;
        setNotice(changeFailureText(error));
      }
    });
    return set;
  };
  const addable = offered.filter(
    ({ provider }) => !providers.some((each) => each.provider === provider)
  );
  // On Grasp's AI, having no key of its own keeps nothing from answering.
  const unanswered = providers.length === 0 && listing.source !== "grasp";
  // Why the last change failed, or that a deleted key had been replaced.
  const said = failure ?? notice;
  const sourceCard = (
    <Source
      busy={busy}
      editable={editable}
      listing={listing}
      onSwitch={async (source) => {
        await changeOrThrow(async (session) => {
          await session.aiProviders.setSource(source);
        });
      }}
    />
  );
  if (!listing.access.organization) {
    return sourceCard;
  }
  return (
    <>
      {sourceCard}
      {unanswered && failure !== undefined ? (
        <Alert variant="destructive">{failure}</Alert>
      ) : null}
      {unanswered && editable ? (
        // Nothing answers yet: the card is where the first provider is
        // connected, for the organization's own admins.
        <FirstProvider connect={connect} offered={addable} />
      ) : null}
      {unanswered && !editable ? (
        <SettingsGroup title={t`AI providers`}>
          <Text color="muted" size="sm">
            {t`The organization's own admins connect its AI provider here.`}
          </Text>
        </SettingsGroup>
      ) : null}
      {unanswered ? null : (
        <SettingsGroup
          {...(editable
            ? {
                actions: (
                  <AddProviderSheet connect={connect} offered={addable} />
                ),
              }
            : {})}
          flush
          title={t`AI providers`}
        >
          {said === undefined ? null : (
            <RowAlert
              variant={failure === undefined ? "warning" : "destructive"}
            >
              {said}
            </RowAlert>
          )}
          {providers.length === 0 ? (
            // On Grasp's AI, which answers without one.
            <div {...stylex.props(styles.none)}>
              <Text color="muted" size="sm">
                {t`No providers connected yet.`}
              </Text>
            </div>
          ) : (
            <>
              <ItemGroup separated aria-label={t`Connected providers`}>
                {providers.map((provider) => (
                  // One row a provider: a key pasted in its dialog keeps the
                  // dialog open on the row while it is checked.
                  <ProviderRow
                    key={provider.provider}
                    editable={editable}
                    // Only the key the dialog shows: one another admin
                    // saved since stays, and the dialog says nothing was
                    // deleted.
                    onDelete={async () => {
                      await changeOrThrow(async (session) => {
                        await session.aiProviders.remove(
                          provider.provider,
                          provider.updatedAt
                        );
                        const now = await session.aiProviders.list();
                        if (
                          now.providers.some(
                            (each) => each.provider === provider.provider
                          )
                        ) {
                          const { label } = provider;
                          const why = t`Someone saved a new ${label} key since you opened it, so nothing was deleted.`;
                          throw new Error(why);
                        }
                      });
                    }}
                    onReplace={async (key, outputLimit) =>
                      await connect(
                        provider.provider,
                        key,
                        provider.baseUrl ?? "",
                        outputLimit
                      )
                    }
                    provider={provider}
                    testModel={testModelOf(provider.provider, choice)}
                  />
                ))}
              </ItemGroup>
              <Models
                choice={choice}
                editable={editable}
                onChoose={async (next) =>
                  await change(async (session) => {
                    await session.aiProviders.setModels(next);
                  })
                }
                onChooseSmall={async (model) =>
                  await change(async (session) => {
                    await session.aiProviders.setSmallModel(model);
                  })
                }
                offered={offered}
                onGrasp={
                  listing.source === "grasp"
                    ? listing.grasp.small.name
                    : undefined
                }
                providers={providers}
                small={listing.small}
              />
            </>
          )}
        </SettingsGroup>
      )}
    </>
  );
};
