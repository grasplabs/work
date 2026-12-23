import {
  aiEndpointLabelSchema,
  aiProviders,
  compatibleModelNamePattern,
  compatibleModelRef,
  parseCompatibleModelRef,
} from "@grasp-os/shared/ai-providers";
import type {
  AiProviderAdded,
  AiProviderListed,
  AiProvidersListing,
  AiProviderTest,
  AiProviderUpdate,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { ConnectApiKey } from "@grasp-os/ui/blocks/connect-api-key-01/connect-api-key-01";
import { Alert } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  CableIcon,
  GlobeIcon,
  Icon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { failureMessage } from "../chat/failure.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { failureText } from "../error-words.ts";
import {
  BrandChatGpt,
  BrandClaude,
  BrandGoogle,
  BrandMistral,
  BrandOpenRouter,
} from "../frame/brands.ts";
import { EU, Flag, US } from "../frame/flag.tsx";
import { AddConnection } from "./add-connection/add-connection.tsx";
import {
  isOutputLimit,
  keyStarts,
  OutputLimitField,
  providerRequest,
} from "./ai-provider-fields.tsx";
import { PasteKey, submitOnPaste } from "./paste-key.tsx";
import { SettingRow, SettingsGroup } from "./section.tsx";

// Shared AI provider management building blocks used by both Settings › AI
// providers (organization scope) and Settings › Personal AI (personal scope):
// adding first-party keys (1 per provider) and multiple OpenAI-compatible
// endpoints (each with its own label, address and output limit), testing keys,
// replacing keys, updating custom endpoint metadata, and removing keys.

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

/** Why a test failed, said on Settings pages, by core's code; else the chat's own words. */
const testFailures: Readonly<Record<string, MessageDescriptor>> = {
  "model.provider_key_failed": msg`It refused the key.`,
  "model.provider_unavailable": msg`It didn't answer.`,
  "model.rate_limited": msg`It was too busy and asked to wait.`,
};

const styles = stylex.create({
  ends: { display: "flex", alignItems: "center", gap: space["2"] },
  named: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  keyStatus: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minHeight: size.controlSm,
    [ghostVars.ink]: colors.mutedForeground,
  },
  dot: {
    flexShrink: 0,
    width: "0.5rem",
    height: "0.5rem",
    borderRadius: radius.full,
    backgroundColor: colors.mutedForeground,
  },
  keyWords: { display: "flex", alignItems: "center", gap: space["2"] },
  keyText: { whiteSpace: "nowrap" },
  keyBody: { marginBlockEnd: `calc(${space["6"]} - ${space["2"]})` },
  removeKey: {
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  dotWorking: { backgroundColor: colors.success },
  dotFailed: { backgroundColor: colors.destructive },
  contents: { display: "contents" },
  inline: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
  },
  grow: { flexGrow: 1, minWidth: 0 },
  endpointSelect: { width: "10rem", flexShrink: 0 },
  saveMeta: { justifySelf: "start" },
});

/** A provider's mark: its brand mark at 20px, or a plug for a custom endpoint. */
export const ProviderMarkIcon = ({
  provider,
}: {
  provider: OrganizationProviderId;
}) => {
  if (provider === "openai-compatible") {
    return <Icon icon={CableIcon} />;
  }
  const logo = marks[provider];
  return logo === undefined ? null : (
    <BrandIcon decorative logo={logo} name={provider} tile={false} />
  );
};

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

/** Why a change failed, in plain words. */
export const aiReasonOf = (error: unknown): string => changeFailureText(error);

/** `work`, refused with why in plain words. */
const withReason = async <T,>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw new Error(aiReasonOf(error), { cause: error });
  }
};

const testFailureText = (code: string, i18n: I18n): string => {
  const short = Object.hasOwn(testFailures, code)
    ? testFailures[code]
    : undefined;
  return short === undefined ? failureMessage(code) : i18n._(short);
};

/** Formats a test outcome into undefined (worked) or a plain failure reason. */
export const formatTestOutcome = (
  outcome: AiProviderTest,
  label: string,
  t: ReturnType<typeof useLingui>["t"],
  i18n: I18n
): string | undefined => {
  if (outcome.ok) {
    return undefined;
  }
  return outcome.code === "model.provider_key_failed"
    ? t`${label} refused this key`
    : testFailureText(outcome.code, i18n);
};

type KeyState =
  | { is: "working" }
  | { is: "failed"; reason?: string | undefined }
  | { is: "checking" }
  | { is: "unused" };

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

const useKeyWords = () => {
  const { t } = useLingui();
  return (state: KeyState, last: string): string => {
    if (state.is === "checking") {
      return t`Checking…`;
    }
    if (state.is === "working") {
      return t`Working · key ends in ${last}`;
    }
    if (state.is === "unused") {
      return t`Key ends in ${last}`;
    }
    const { reason } = state;
    return reason === undefined ? t`Not working` : t`Not working · ${reason}`;
  };
};

const KeyStatus = ({
  state,
  last,
  showCheck,
  canCheck,
  onCheck,
  children,
}: {
  state: KeyState;
  last: string;
  showCheck: boolean;
  canCheck: boolean;
  onCheck: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const wordsOf = useKeyWords();
  const cannot = t`Name a model this endpoint serves first to check it.`;
  const needsModel = showCheck && !canCheck;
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
        <output {...stylex.props(!needsModel && styles.keyText)}>
          <Text as="span" color="muted" size="sm">
            {needsModel ? cannot : wordsOf(state, last)}
          </Text>
        </output>
        {showCheck ? (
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
            <TooltipContent>
              {canCheck ? t`Check again` : cannot}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </span>
      {children}
    </div>
  );
};

/** A saved key: the chat model it set, and whether the page has more to say of it. */
export interface SavedKeyOutcome {
  model: string | null;
  caveat: boolean;
}

/** Checks and saves a key, or throws with why not. */
export type ConnectProviderFn = (request: {
  provider: OrganizationProviderId;
  id?: string;
  revision?: string;
  label?: string;
  key: string;
  baseUrl: string;
  outputLimit: number | null;
}) => Promise<SavedKeyOutcome>;

/** Saves a replacement key for an existing provider or custom endpoint. */
type ReplaceKeyFn = (
  key: string,
  label: string,
  outputLimit: number | null
) => Promise<SavedKeyOutcome>;

const EndpointSettingsFields = ({
  endpointLabel,
  labelValid,
  outputLimit,
  savingMeta,
  metaDirty,
  metaSaved,
  metaError,
  canSave,
  onLabelChange,
  onLimitChange,
  onSave,
}: {
  endpointLabel: string;
  labelValid: boolean;
  outputLimit: number | null;
  savingMeta: boolean;
  metaDirty: boolean;
  metaSaved: boolean;
  metaError: string | undefined;
  canSave: boolean;
  onLabelChange: (value: string) => void;
  onLimitChange: (value: number | null) => void;
  onSave: () => void;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Field {...(labelValid ? {} : { "data-invalid": true })}>
        <FieldLabel>{t`Name`}</FieldLabel>
        <Input
          autoComplete="off"
          disabled={savingMeta}
          onValueChange={onLabelChange}
          required
          value={endpointLabel}
        />
        {labelValid ? null : (
          <FieldError match>{t`Enter a name for this endpoint.`}</FieldError>
        )}
      </Field>
      <OutputLimitField
        disabled={savingMeta}
        onValueChange={onLimitChange}
        value={outputLimit}
      />
      {canSave && metaDirty ? (
        <Button
          disabled={savingMeta || !labelValid || !isOutputLimit(outputLimit)}
          onClick={onSave}
          size="sm"
          style={styles.saveMeta}
          variant="outline"
        >
          {savingMeta ? t`Saving…` : t`Save settings`}
        </Button>
      ) : null}
      {metaSaved ? (
        <Text color="muted" size="sm">
          {t`Settings saved.`}
        </Text>
      ) : null}
      {metaError === undefined ? null : (
        <Alert variant="destructive">{metaError}</Alert>
      )}
    </>
  );
};

/**
 * Managing one connected provider or custom endpoint in a dialog:
 * - Check again (live test call)
 * - Remove key (HoldButton)
 * - For custom endpoints: edit name and output token limit without re-pasting the key
 * - Replace key (PasteKey)
 */
const ManageKey = ({
  provider,
  onDone,
  onReplace,
  onUpdate,
  onDelete,
  testModel,
  onTest,
  allowEdit = true,
}: {
  provider: AiProviderListed;
  onDone: () => void;
  onReplace: ReplaceKeyFn;
  onUpdate?: (update: AiProviderUpdate) => Promise<void>;
  onDelete: () => Promise<void>;
  /** The model a check asks; null when there is none to ask yet. */
  testModel: string | undefined | null;
  /** Runs one tiny test call through core and returns the test outcome. */
  onTest: (model: string | undefined) => Promise<AiProviderTest>;
  /** False when staff revoked access: only removal stays available. */
  allowEdit?: boolean;
}) => {
  const { t, i18n } = useLingui();
  const statusOf = useStatus();
  const [checked, setChecked] = useState<KeyState>();
  const { label } = provider;
  const last = provider.mask.replace("…", "");
  const state = checked ?? keyStateOf(statusOf(provider));
  const endpoint = provider.provider === "openai-compatible";
  const [syncedRevision, setSyncedRevision] = useState(provider.revision);
  const [endpointLabel, setEndpointLabel] = useState(label);
  const [outputLimit, setOutputLimit] = useState(
    provider.maxOutputTokens ?? null
  );
  if (syncedRevision !== provider.revision) {
    setSyncedRevision(provider.revision);
    setEndpointLabel(label);
    setOutputLimit(provider.maxOutputTokens ?? null);
  }
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string>();
  const [metaSaved, setMetaSaved] = useState(false);
  const labelValid = aiEndpointLabelSchema.safeParse(endpointLabel).success;
  const metaDirty =
    endpoint &&
    (endpointLabel.trim() !== label ||
      outputLimit !== (provider.maxOutputTokens ?? null));

  const recheck = async (): Promise<void> => {
    setChecked({ is: "checking" });
    try {
      const outcome = await onTest(testModel ?? undefined).catch(
        (error: unknown) => {
          throw new Error(failureText(error), { cause: error });
        }
      );
      const reason = formatTestOutcome(outcome, label, t, i18n);
      setChecked(
        reason === undefined ? { is: "working" } : { is: "failed", reason }
      );
    } catch (error) {
      setChecked({ is: "failed", reason: aiReasonOf(error) });
    }
  };

  const saveMeta = async (): Promise<void> => {
    if (onUpdate === undefined || !labelValid || !isOutputLimit(outputLimit)) {
      return;
    }
    setMetaError(undefined);
    setMetaSaved(false);
    setSavingMeta(true);
    try {
      await onUpdate({
        id: provider.id,
        revision: provider.revision,
        label: endpointLabel.trim(),
        maxOutputTokens: outputLimit,
      });
      setMetaSaved(true);
    } catch (error) {
      setMetaError(aiReasonOf(error));
    }
    setSavingMeta(false);
  };

  const check = async (key: string): Promise<string> => {
    if (endpoint && !labelValid) {
      throw new Error(
        t`Enter a name for this endpoint first, then paste the key again.`
      );
    }
    if (!isOutputLimit(outputLimit)) {
      throw new Error(
        t`Fix the output token limit first, then paste the key again.`
      );
    }
    try {
      const { model, caveat } = await onReplace(
        key,
        endpointLabel.trim(),
        outputLimit
      );
      if (caveat) {
        return "";
      }
      setChecked({ is: "unused" });
      return model === null
        ? t`Key accepted and saved.`
        : t`Key accepted and saved. ${model} is now in your chats.`;
    } catch (error) {
      throw new Error(aiReasonOf(error), { cause: error });
    }
  };

  const [kept, setKept] = useState<string>();
  const remove = async (): Promise<void> => {
    setKept(undefined);
    try {
      await onDelete();
    } catch (error) {
      setKept(aiReasonOf(error));
      throw error;
    }
    onDone();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span {...stylex.props(styles.named)}>
            <ProviderMarkIcon provider={provider.provider} />
            {label}
          </span>
        </DialogTitle>
        <KeyStatus
          canCheck={testModel !== null}
          last={last}
          onCheck={() => {
            void recheck();
          }}
          showCheck={allowEdit}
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
        {allowEdit && endpoint ? (
          <EndpointSettingsFields
            canSave={onUpdate !== undefined}
            endpointLabel={endpointLabel}
            labelValid={labelValid}
            metaDirty={metaDirty}
            metaError={metaError}
            metaSaved={metaSaved}
            onLabelChange={(value) => {
              setEndpointLabel(value);
              setMetaSaved(false);
            }}
            onLimitChange={(value) => {
              setOutputLimit(value);
              setMetaSaved(false);
            }}
            onSave={() => {
              void saveMeta();
            }}
            outputLimit={outputLimit}
            savingMeta={savingMeta}
          />
        ) : null}
        {allowEdit ? (
          <PasteKey
            check={check}
            label={t`New key`}
            onWorked={onDone}
            placeholder={keyStarts[provider.provider]}
          />
        ) : null}
        {kept === undefined ? null : (
          <Alert variant="destructive">{kept}</Alert>
        )}
      </DialogBody>
    </>
  );
};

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

/** One connected provider or custom endpoint row: mark, name, masked key, status badge, and Manage. */
export const ProviderRow = ({
  provider,
  testModel,
  editable,
  allowEdit = true,
  showStatus = true,
  onReplace,
  onUpdate,
  onDelete,
  onTest,
}: {
  provider: AiProviderListed;
  testModel: string | undefined | null;
  editable: boolean;
  allowEdit?: boolean;
  showStatus?: boolean;
  onReplace: ReplaceKeyFn;
  onUpdate?: (update: AiProviderUpdate) => Promise<void>;
  onDelete: () => Promise<void>;
  onTest: (model: string | undefined) => Promise<AiProviderTest>;
}) => {
  const { t } = useLingui();
  const statusOf = useStatus();
  const [managing, setManaging] = useState(false);
  const { label, baseUrl } = provider;
  const last = provider.mask.replace("…", "");
  const status = statusOf(provider);
  const trouble = status.why;
  const host = baseUrl === null ? undefined : new URL(baseUrl).hostname;
  return (
    <Item size="xs">
      {hasMark(provider.provider) ? (
        <ItemMedia align="center">
          <ProviderMarkIcon provider={provider.provider} />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>
          {host === undefined ? `•••• ${last}` : `${host} · •••• ${last}`}
        </ItemDescription>
        {showStatus && trouble !== undefined ? (
          <ItemDescription>{trouble}</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        <span {...stylex.props(styles.ends)}>
          {showStatus ? (
            <Badge size="sm" variant={status.tone}>
              {status.word}
            </Badge>
          ) : null}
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
                allowEdit={allowEdit}
                onDelete={onDelete}
                onOpenChange={setManaging}
                onReplace={onReplace}
                onTest={onTest}
                onUpdate={onUpdate}
                open={managing}
                provider={provider}
                testModel={testModel}
              />
            </>
          ) : null}
        </span>
      </ItemActions>
    </Item>
  );
};

/**
 * Providers still addable in the Add a provider sheet: every first-party
 * provider not yet connected, plus OpenAI Compatible (always addable, marked
 * `connected` once at least one custom endpoint exists).
 */
export const addableProvidersOf = (
  offered: AiProvidersListing["offered"],
  connected: readonly AiProviderListed[]
): {
  offered: AiProvidersListing["offered"];
  hasCustomEndpoint: boolean;
} => {
  const hasCustomEndpoint = connected.some(
    (each) => each.provider === "openai-compatible"
  );
  return {
    hasCustomEndpoint,
    offered: offered.filter(
      ({ provider }) =>
        provider === "openai-compatible" ||
        !connected.some((each) => each.provider === provider)
    ),
  };
};

/**
 * Adding a provider once one is connected (or adding a custom endpoint):
 * first-party providers are 1 per scope/owner; OpenAI-compatible endpoints
 * can be added as many times as needed, each with a name and address.
 */
export const AddProviderSheet = ({
  offered,
  hasCustomEndpoint = false,
  connect,
  trigger,
}: {
  offered: AiProvidersListing["offered"];
  hasCustomEndpoint?: boolean;
  connect: ConnectProviderFn;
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
            ...(provider === "openai-compatible"
              ? { address: true, connected: hasCustomEndpoint }
              : {}),
          };
        }),
    }))
    .filter(({ providers }) => providers.length > 0);
  return (
    <AddConnection
      groups={groups}
      onConnect={async ({ provider, key, name, address, outputLimit }) => {
        const addable = offered.find((each) => each.provider === provider);
        if (addable === undefined) {
          const tile = shown.find((each) => each.provider === provider);
          const providerName = tile === undefined ? provider : tile.label;
          throw new Error(t`${providerName} is connected already.`);
        }
        const { caveat } = await withReason(
          connect({
            provider: addable.provider,
            label: name,
            key,
            baseUrl: address ?? "",
            outputLimit,
          })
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

/**
 * Connecting the first provider in a scope (organization or personal):
 * Damsko's Connect API key block for first-party providers, plus the sheet
 * trigger below for OpenAI-compatible endpoints.
 */
export const FirstProvider = ({
  offered,
  connect,
  title,
  description,
}: {
  offered: AiProvidersListing["offered"];
  connect: ConnectProviderFn;
  title?: string;
  description?: string;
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
      {...(description === undefined ? {} : { description })}
      footer={
        <AddProviderSheet
          connect={connect}
          offered={offered.filter(
            ({ provider }) => provider === "openai-compatible"
          )}
          trigger={t`Use an OpenAI-compatible endpoint`}
        />
      }
      title={title ?? t`AI providers`}
    >
      <div onPaste={submitOnPaste} {...stylex.props(styles.contents)}>
        <ConnectApiKey
          aria-label={t`Providers`}
          onConnect={async ({ provider, key }) => {
            const chosen = offered.find((each) => each.provider === provider);
            if (chosen !== undefined) {
              await withReason(
                connect({
                  provider: chosen.provider,
                  key,
                  baseUrl: "",
                  outputLimit: null,
                })
              );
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

/** Custom endpoint models: those chosen plus those named on this page, filtered to connected endpoints. */
export const namedCustomModelsOf = (
  chosen: readonly string[],
  namedHere: readonly string[],
  customEndpoints: readonly Pick<AiProviderListed, "id">[]
): string[] => {
  const ids = new Set(customEndpoints.map((each) => each.id));
  return [
    ...new Set(
      [...chosen, ...namedHere].filter((model) => {
        const parsed = parseCompatibleModelRef(model);
        return parsed !== undefined && ids.has(parsed.endpointId);
      })
    ),
  ];
};

/**
 * Naming a model served by one of the connected OpenAI-compatible endpoints.
 * When multiple custom endpoints are connected, lets the user pick which
 * endpoint the model belongs to.
 */
export const NameModel = ({
  endpoints,
  onName,
}: {
  endpoints: readonly Pick<AiProviderListed, "id" | "label">[];
  onName: (model: string) => void;
}) => {
  const { t } = useLingui();
  const [selectedId, setSelectedId] = useState(endpoints[0]?.id ?? "");
  const activeId = endpoints.some((each) => each.id === selectedId)
    ? selectedId
    : (endpoints[0]?.id ?? "");
  const [name, setName] = useState("");
  const valid = activeId !== "" && compatibleModelNamePattern.test(name.trim());
  const add = (): void => {
    if (valid) {
      onName(compatibleModelRef(activeId, name.trim()));
      setName("");
    }
  };
  return (
    <SettingRow
      help={t`As your endpoint names it, such as llama-3.3-70b`}
      label={t`Your endpoint's model`}
    >
      <div {...stylex.props(styles.inline)}>
        {endpoints.length > 1 ? (
          <Combobox
            items={endpoints.map((each) => ({
              value: each.id,
              label: each.label,
            }))}
            onValueChange={(value) => {
              if (value !== null && value !== "") {
                setSelectedId(value);
              }
            }}
            placeholder={t`Endpoint`}
            size="sm"
            style={styles.endpointSelect}
            value={activeId}
          />
        ) : null}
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

/** Helper to submit a provider add request to either organization or personal API. */
export const submitProviderAdd = async (
  add: (
    request: ReturnType<typeof providerRequest>
  ) => Promise<AiProviderAdded>,
  input: Parameters<ConnectProviderFn>[0]
): Promise<AiProviderAdded> =>
  await add(
    providerRequest(
      input.provider,
      input.key,
      input.baseUrl,
      input.outputLimit,
      input.provider === "openai-compatible"
        ? {
            ...(input.id === undefined ? {} : { id: input.id }),
            ...(input.revision === undefined
              ? {}
              : { revision: input.revision }),
            label: input.label ?? "",
          }
        : undefined
    )
  );

/** The model a test of `key` asks: undefined for first-party (uses small model), or the first chosen/named model for this custom endpoint. */
export const testModelForListed = (
  key: Pick<AiProviderListed, "id" | "provider">,
  models: readonly string[]
): string | undefined | null => {
  if (key.provider !== "openai-compatible") {
    return undefined;
  }
  return (
    models.find(
      (model) => parseCompatibleModelRef(model)?.endpointId === key.id
    ) ?? null
  );
};
