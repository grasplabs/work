import {
  aiProviders,
  compatibleModelNamePattern,
  featuredModels,
} from "@grasp-os/shared/ai-providers";
import type {
  AiModelChoice,
  AiModelChoiceNow,
  AiProviderListed,
  AiProvidersListing,
  AiProviderStatus,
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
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
import { useAction } from "@grasp-os/ui/hooks/use-action";
import {
  CableIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n as active } from "@lingui/core";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { failureMessage } from "../chat/failure.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { formatDollars } from "../format.ts";
import {
  BrandChatGpt,
  BrandClaude,
  BrandMistral,
  BrandOpenRouter,
} from "../frame/brands.ts";
import { EU, Flag, US } from "../frame/flag.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { AddConnection } from "./add-connection/add-connection.tsx";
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
// replaced or deleted in a small dialog. Another provider is added in the library's Add connection sheet, its key tested as it is
// added (an endpoint's once a model it serves is named). A key is pasted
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
// providers as tiles, an OpenAI-compatible endpoint on one quiet line under
// them, and the key in the same place, added and tested in one step (Ruben,
// 19 Nov 2026).

/** Automatic's value in the list of models for small tasks: never a model's, as each is `<provider>/<model>`. */
const automaticValue = "automatic";

/** The most fallbacks a choice may have, as core takes it. */
const fallbacksMax = 5;

/** The part of the month's limit on Grasp's AI from which its bar warns. */
const nearLimit = 0.8;

/** The prefix of an OpenAI-compatible endpoint's models, which the organization names. */
const compatiblePrefix = "openai-compatible/";

/**
 * How each provider's keys start, shown in the key field so a person can
 * see they pasted the right kind; none where its keys have no fixed start
 * (Mistral's, a custom endpoint's). Core takes any key: this is a hint.
 */
const keyStarts: Readonly<Record<OrganizationProviderId, string | undefined>> =
  {
    anthropic: "sk-ant-…",
    openai: "sk-proj-…",
    mistral: undefined,
    openrouter: "sk-or-v1-…",
    "openai-compatible": undefined,
  };

/** Where each provider makes its keys, linked from the key step; none for an endpoint of one's own. */
const keyPages: Readonly<Record<OrganizationProviderId, string | undefined>> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  mistral: "https://console.mistral.ai/api-keys",
  openrouter: "https://openrouter.ai/settings/keys",
  "openai-compatible": undefined,
};

/** Each provider's mark, where there is one. */
const marks: Readonly<Record<OrganizationProviderId, IconData | undefined>> = {
  anthropic: BrandClaude,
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
  return (
    status: AiProviderStatus | null
  ): {
    word: string;
    tone: "success" | "destructive" | "default";
    why?: string;
  } => {
    const unused = { word: t`Not used yet`, tone: "default" as const };
    if (status === null) {
      return unused;
    }
    const { lastOkAt, lastFailedAt, lastFailure } = status;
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

// A custom endpoint has no name of its own: core's label for it is English
// words, so the page says them in its own language.
const customEndpoint = msg`OpenAI-compatible endpoint`;

/** A provider's name, in the page's language for a custom endpoint. */
const providerName = (
  provider: OrganizationProviderId,
  label: string
): string =>
  provider === "openai-compatible" ? active._(customEndpoint) : label;

/** A key field: a password field, never shown, nor offered by the browser later; its placeholder how the provider's keys start. */
const KeyInput = ({
  provider,
  value,
  onValueChange,
}: {
  provider: OrganizationProviderId;
  value: string;
  onValueChange: (value: string) => void;
}) => (
  <Input
    autoComplete="off"
    onValueChange={onValueChange}
    placeholder={keyStarts[provider]}
    required
    secret
    spellCheck={false}
    type="password"
    value={value}
  />
);

/** Why a change failed, in the person's words. */
const reasonOf = (error: unknown): string => changeFailureText(error);

/** `work`, refused with why in the person's words: core's refusal, or the provider's. */
const withReason = async (work: Promise<void>): Promise<void> => {
  try {
    await work;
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

/** Test: one tiny call; working, then Works, or Failed and why under the name. */
const useTest = (
  provider: OrganizationProviderId,
  model: string | undefined
) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const router = useRouter();
  return useAction(
    async () => {
      // Core's refusal of the test itself, or no answer, said with its
      // reference as any other failure is: never core's English as is.
      const outcome = await core
        .withSession(
          async (session) => await session.aiProviders.test(provider, model)
        )
        .catch((error: unknown) => {
          throw new Error(failureText(error), { cause: error });
        });
      // How its calls go is read again: the test was one.
      void router.invalidate();
      if (!outcome.ok) {
        throw new Error(testFailureText(outcome.code, i18n));
      }
    },
    { loadingText: t`Testing`, successText: t`Works`, errorText: t`Failed` }
  );
};

/** Managing a provider: test it, replace its key, or delete it with a hold. */
const KeyDialog = ({
  provider,
  open,
  onOpenChange,
  onReplace,
  onDelete,
  test,
  testModel,
  testFailure,
}: {
  provider: AiProviderListed;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReplace: (key: string) => Promise<void>;
  onDelete: () => Promise<void>;
  /** Test, one tiny call: its button's state lives with the row, so the row says how it went. */
  test: ReturnType<typeof useTest>;
  testModel: string | undefined | null;
  testFailure: string | undefined;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const [key, setKey] = useState("");
  const label = providerName(provider.provider, provider.label);
  const save = useAction(
    async () => {
      await onReplace(key);
      setKey("");
      onOpenChange(false);
    },
    { loadingText: t`Saving`, successText: t`Saved`, errorText: t`Not saved` }
  );
  const remove = useAction(
    async () => {
      await onDelete();
      onOpenChange(false);
    },
    {
      loadingText: t`Deleting`,
      successText: t`Deleted`,
      errorText: t`Not deleted`,
    }
  );
  const failed = save.error ?? remove.error;
  // Why it can't be tested, or why its test failed: nothing while all is well.
  const testHelp =
    testModel === null
      ? t`Name a model it serves, under AI providers, to test it.`
      : testFailure;
  return (
    <Dialog
      onOpenChange={(next) => {
        setKey("");
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <span {...stylex.props(styles.named)}>
              <Mark provider={provider.provider} />
              {label}
            </span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          {/* Whether the key works, then a new one: a dialog's fields, not a card's rows. */}
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>{t`Connection`}</FieldLabel>
              {testHelp === undefined ? null : (
                <FieldDescription>{testHelp}</FieldDescription>
              )}
            </FieldContent>
            <Button
              disabled={testModel === null}
              onClick={() => {
                void test.run();
              }}
              size="sm"
              status={test.status}
              variant="outline"
              errorText={test.labels.error}
              loadingText={test.labels.loading}
              successText={test.labels.success}
            >
              {t`Test`}
            </Button>
          </Field>
          <Form
            aria-label={t`Replace the key for ${label}`}
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void save.run();
            }}
          >
            <Field>
              <FieldLabel>{t`New key`}</FieldLabel>
              <KeyInput
                onValueChange={setKey}
                provider={provider.provider}
                value={key}
              />
              <FieldError match="valueMissing">{t`Paste the new key.`}</FieldError>
            </Field>
            {failed === null || failed === undefined ? null : (
              <Alert variant="destructive">{reasonOf(failed)}</Alert>
            )}
          </Form>
        </DialogBody>
        <DialogFooter>
          <HoldButton
            errorText={t`Not deleted`}
            labels={{
              holdTo: () => t`Hold to delete the key`,
              ask: () => t`Delete the ${label} key?`,
              confirm: t`Delete`,
              cancel: t`Cancel`,
            }}
            loadingText={t`Deleting`}
            onConfirm={async () => {
              await remove.run();
            }}
            successText={t`Deleted`}
            variant="destructive"
          >
            {t`Delete key`}
          </HoldButton>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            form={formId}
            status={save.status}
            type="submit"
            errorText={save.labels.error}
            loadingText={save.labels.loading}
            successText={save.labels.success}
          >
            {t`Replace key`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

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
  onReplace: (key: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const statusOf = useStatus();
  const [managing, setManaging] = useState(false);
  const test = useTest(provider.provider, testModel ?? undefined);
  const label = providerName(provider.provider, provider.label);
  const last = provider.mask.replace("…", "");
  const status = statusOf(provider.status);
  const testFailure =
    test.error instanceof Error ? test.error.message : undefined;
  // A line of its own only where something is wrong.
  const trouble =
    testFailure === undefined ? status.why : t`Test failed: ${testFailure}`;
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
                test={test}
                testModel={testModel}
                testFailure={testFailure}
              />
            </>
          ) : null}
        </span>
      </ItemActions>
    </Item>
  );
};

/** Adds a provider's key, with a custom endpoint's address; throws, with why, where it failed. */
type Connect = (
  provider: OrganizationProviderId,
  key: string,
  baseUrl: string
) => Promise<void>;

/**
 * Adding a provider once one is connected: the library's Add connection
 * sheet, the providers not connected yet as tiles, grouped by where they
 * run, then the chosen one's key, with the link to where its keys are made.
 * `connect` adds and tests it, and throws with the provider's reason, which
 * the sheet says under the key. The tiles stay as they were when the sheet
 * opened, so the provider just connected keeps its sheet open on its
 * connected step while the page reads again.
 */
const AddProviderSheet = ({
  offered,
  connect,
}: {
  offered: AiProvidersListing["offered"];
  connect: Connect;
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
            name: providerName(provider, name),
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
      onConnect={async ({ provider, key, address }) => {
        // Connected since the sheet opened (its tile stays for the connected
        // step): adding it again would replace its working key, and remove
        // it when the new one is refused. Its key is replaced from its row.
        const addable = offered.find((each) => each.provider === provider);
        if (addable === undefined) {
          const tile = shown.find((each) => each.provider === provider);
          const name =
            tile === undefined
              ? provider
              : providerName(tile.provider, tile.label);
          throw new Error(t`${name} is connected already.`);
        }
        await withReason(connect(addable.provider, key, address ?? ""));
      }}
      onOpenChange={(next) => {
        if (next) {
          setShown(offered);
        }
        setOpen(next);
      }}
      open={open}
      words={{
        trigger: t`Add a provider`,
        title: t`Add a provider`,
      }}
    />
  );
};

/**
 * The model a provider's key starts on while nothing is chosen: the first
 * of its main ones (`featuredModels`) it serves. None for an endpoint of
 * one's own, whose models the organization names.
 */
const startingModel = (
  listed: AiProviderListed | undefined
): string | undefined =>
  listed === undefined
    ? undefined
    : featuredModels[listed.provider].find((model) =>
        listed.models.some((each) => each.model === model)
      );

/** A custom endpoint's models: those chosen, and those named here. */
const namedOf = (chosen: readonly string[], namedHere: readonly string[]) => [
  ...new Set(
    [...chosen, ...namedHere].filter((model) =>
      model.startsWith(compatiblePrefix)
    )
  ),
];

/**
 * The models to choose from: the connected providers' main ones first
 * (`featuredModels`, core's own list of what most organizations choose),
 * then every other, by provider. `except` are left out.
 */
const modelItems = (
  providers: readonly AiProviderListed[],
  named: readonly string[],
  except: readonly string[],
  recommendedLabel: string
): ComboboxItems => {
  const modelsOf = (provider: AiProviderListed) =>
    provider.provider === "openai-compatible"
      ? named.map((model) => ({
          model,
          name: model.slice(compatiblePrefix.length),
        }))
      : provider.models;
  const recommended = providers.flatMap((provider) =>
    featuredModels[provider.provider].flatMap((model) => {
      const found = provider.models.find((each) => each.model === model);
      return found === undefined || except.includes(model) ? [] : [found];
    })
  );
  const shown = new Set(recommended.map(({ model }) => model));
  const groups = providers.flatMap((provider) => {
    const left = modelsOf(provider).filter(
      ({ model }) => !except.includes(model) && !shown.has(model)
    );
    return left.length === 0
      ? []
      : [
          {
            type: "group" as const,
            label: providerName(provider.provider, provider.label),
            items: left.map(({ model, name }) => ({
              value: model,
              label: name,
            })),
          },
        ];
  });
  return recommended.length === 0
    ? groups
    : [
        {
          type: "group" as const,
          label: recommendedLabel,
          items: recommended.map(({ model, name }) => ({
            value: model,
            label: name,
          })),
        },
        ...groups,
      ];
};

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
        help={t`Your AI runs on Grasp’s AI`}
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
    return t`Used once you switch to your own keys.`;
  }
  const onItsOwn =
    (small.chosen === null || !small.usable) &&
    small.automatic !== null &&
    small.automatic !== defaultModel;
  return onItsOwn
    ? t`Used for chats, apps, and workflows. Small background tasks automatically use a low-cost model.`
    : t`Used for chats, apps, and workflows.`;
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
              <Combobox
                disabled={status === "saving"}
                items={modelItems(providers, named, [], t`Recommended`)}
                style={styles.control}
                onValueChange={(model) => {
                  if (model !== null && model !== "") {
                    save({
                      defaultModel: model,
                      fallbacks: fallbacks.filter((each) => each !== model),
                    });
                  }
                }}
                placeholder={t`Search models`}
                size="sm"
                value={defaultModel}
              >
                <ComboboxEmpty>{t`No model has that name`}</ComboboxEmpty>
              </Combobox>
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

/** What switching to `to` does, for everyone, said before it happens. */
const useSwitchConsequence = () => {
  const { t } = useLingui();
  const graspModelsOf = useGraspModels();
  return (to: AiSource, listing: AiProvidersListing): string => {
    const { grasp: graspAi, providers, choice } = listing;
    if (to === "grasp") {
      const model = graspModelsOf(graspAi);
      const limit = formatDollars(graspAi.month.limitUsd);
      const runs = graspAi.month.reached
        ? t`This month’s limit of ${limit} on Grasp’s AI is already reached, so AI stops for every chat, app, and workflow in your company until next month, or until you switch back.`
        : t`Every chat, app, and workflow in your company runs on Grasp’s AI right away, using ${model}, up to ${limit} a month.`;
      return providers.length === 0
        ? runs
        : `${runs} ${t`Your provider keys stay saved, so you can switch back at any time.`}`;
    }
    if (providers.length === 0) {
      return t`You have no provider connected, so AI stops for every chat, app, and workflow in your company until you add one.`;
    }
    const [first] = chosenOf(choice);
    if (first === undefined) {
      return t`You haven’t chosen a main model, so AI stops for every chat, app, and workflow in your company until you choose one.`;
    }
    const model = nameOf(first, providers);
    return t`Every chat, app, and workflow in your company runs on your own provider keys right away, using ${model}.`;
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
          {toGrasp ? t`Switch to Grasp’s AI?` : t`Switch to your own keys?`}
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
          {toGrasp ? t`Switch to Grasp’s AI` : t`Switch to your own keys`}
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
          ? t`Switch to Grasp’s AI`
          : t`Switch to your own keys`}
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
  if (!graspAi.available && source !== "grasp") {
    return null;
  }
  const limit = formatDollars(graspAi.month.limitUsd);
  const onGrasp = source === "grasp";
  const answers = graspAi.available && !graspAi.month.reached;
  return (
    <SettingsCard aria-label={t`Grasp’s AI or your own keys`}>
      <Item size="xs">
        <ItemContent>
          <ItemTitle>
            {onGrasp ? (
              <span {...stylex.props(styles.named)}>
                {t`Grasp’s AI`}
                {answers ? (
                  <Badge size="sm" variant="success">
                    {t({ message: "Active", context: "Grasp's AI is in use" })}
                  </Badge>
                ) : null}
              </span>
            ) : (
              t`Your AI runs on your own keys`
            )}
          </ItemTitle>
          {onGrasp ? (
            <ItemDescription>
              {t`Managed by Grasp. No provider keys needed.`}
            </ItemDescription>
          ) : null}
        </ItemContent>
        {editable ? (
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
                  {t`Used for chats, apps, and workflows.`}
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
      {onGrasp && !graspAi.available ? (
        <RowAlert variant="warning">
          {t`Grasp’s AI isn’t available here any more: AI is off until you switch to your own keys.`}
        </RowAlert>
      ) : null}
      {onGrasp && graspAi.available && graspAi.month.reached ? (
        <RowAlert variant="warning">
          {t`This month’s limit of ${limit} is reached: AI is stopped until next month, or until you switch to your own keys.`}
        </RowAlert>
      ) : null}
    </SettingsCard>
  );
};

/** Adds `provider`'s key, with a custom endpoint's address. */
const addProvider = async (
  session: Session,
  provider: OrganizationProviderId,
  key: string,
  baseUrl: string
): Promise<AiProviderListed> =>
  await (provider === "openai-compatible"
    ? session.aiProviders.add({ provider, key, baseUrl })
    : session.aiProviders.add({ provider, key }));

/**
 * A working key and no default model yet: its provider's main model
 * becomes the default, so chat answers straight away rather than waiting
 * on a choice the admin may not know is theirs to make. Core writes it
 * only while none is chosen, so a default another admin chose meanwhile
 * stays.
 */
const startOnMainModel = async (
  session: Session,
  provider: OrganizationProviderId
): Promise<void> => {
  const now = await session.aiProviders.list();
  const first = startingModel(
    now.providers.find((each) => each.provider === provider)
  );
  if (first === undefined || (now.choice?.defaultModel ?? null) !== null) {
    return;
  }
  const fallbacks = (now.choice?.fallbacks ?? []).filter(
    (each) => each !== first
  );
  await session.aiProviders.setModels({ defaultModel: first, fallbacks }, true);
};

/**
 * Connecting the first provider, in the card its row will stand in:
 * Damsko's Connect API key block, the named providers as tiles, an
 * OpenAI-compatible endpoint on one quiet line under them, and the chosen
 * one's key. `connect` adds and tests it, and throws with the provider's
 * reason, which the block says under the key.
 */
const FirstProvider = ({
  offered,
  connect,
}: {
  offered: AiProvidersListing["offered"];
  connect: Connect;
}) => {
  const { t } = useLingui();
  const providers = offered.map(({ provider, label }) => {
    const logo = marks[provider];
    const placeholder = keyStarts[provider];
    const { region } = aiProviders[provider];
    if (region === "custom") {
      return {
        id: provider,
        name: providerName(provider, label),
        address: true,
        addressLabel: t`Use an OpenAI-compatible endpoint`,
      };
    }
    return {
      id: provider,
      name: providerName(provider, label),
      ...(logo === undefined ? {} : { logo }),
      ...(placeholder === undefined ? {} : { placeholder }),
      region:
        region === "eu"
          ? { icon: <Flag flag={EU} />, label: t`European Union` }
          : { icon: <Flag flag={US} />, label: t`United States` },
    };
  });
  return (
    <SettingsGroup title={t`AI providers`}>
      <ConnectApiKey
        aria-label={t`Providers`}
        onConnect={async ({ provider, key, address }) => {
          const chosen =
            offered.find((each) => each.provider === provider)?.provider ??
            "openai-compatible";
          await withReason(connect(chosen, key, address ?? ""));
        }}
        labels={{
          address: t`Address`,
          addressMissing: t`Enter your endpoint's address.`,
          addressWrong: t`Enter an address that starts with https://.`,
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
  const { t, i18n } = useLingui();
  const router = useRouter();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  // A key deleted in its dialog that someone replaced first, or a default
  // that couldn't be set as a key was connected: kept, and said here, since
  // the dialog or sheet it came from goes.
  const [replaced, setReplaced] = useState<string>();
  const { providers, offered, choice } = listing;
  /** A change, then the page read again; false where it failed, which the page says. */
  const change = async (action: Change): Promise<boolean> => {
    setReplaced(undefined);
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
    setReplaced(undefined);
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
  const addKey: Connect = async (provider, key, baseUrl) => {
    await changeOrThrow(async (session) => {
      await addProvider(session, provider, key, baseUrl);
    });
  };
  // The first provider, in one step: its key added, then tested with one
  // tiny call, and the page read again only after, so the card turns into
  // the connected row only once the key works. A key its provider refuses
  // is removed again: kept, it would stand as the organization's provider,
  // close this card on a key that doesn't work, and leave every chat, agent
  // and workflow failing on it, while the admin, told why under the field,
  // pastes the right one here. Only the key this attempt saved is
  // removed: one another admin saved meanwhile stays. A custom endpoint is
  // kept untested: it is tested once a model it serves is named
  // (testModelOf).
  const connect: Connect = async (provider, key, baseUrl) => {
    await changeOrThrow(async (session) => {
      const saved = await addProvider(session, provider, key, baseUrl);
      if (provider === "openai-compatible") {
        return;
      }
      const outcome = await session.aiProviders.test(provider);
      if (!outcome.ok) {
        await session.aiProviders.remove(provider, saved.updatedAt);
        throw new Error(testFailureText(outcome.code, i18n));
      }
      // The key is connected either way: where starting on a model fails,
      // the page says so and the card still offers the choice.
      try {
        await startOnMainModel(session, provider);
      } catch (error) {
        setReplaced(changeFailureText(error));
      }
    });
  };
  const addable = offered.filter(
    ({ provider }) => !providers.some((each) => each.provider === provider)
  );
  // On Grasp's AI, having no key of its own keeps nothing from answering.
  const unanswered = providers.length === 0 && listing.source !== "grasp";
  // Why the last change failed, or that a deleted key had been replaced.
  const said = failure ?? replaced;
  return (
    <>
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
            <RowAlert variant="destructive">{said}</RowAlert>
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
                  // A new key is a new row: no test of the key it replaced stays.
                  <ProviderRow
                    key={`${provider.provider}:${provider.mask}:${String(provider.updatedAt)}`}
                    editable={editable}
                    // Only the key the dialog shows: one another admin
                    // saved since stays, and the page says nothing was
                    // deleted, as the dialog goes with the row it was on.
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
                          const label = providerName(
                            provider.provider,
                            provider.label
                          );
                          const why = t`Someone saved a new ${label} key since you opened it, so nothing was deleted.`;
                          setReplaced(why);
                          throw new Error(why);
                        }
                      });
                    }}
                    onReplace={async (key) => {
                      await addKey(
                        provider.provider,
                        key,
                        provider.baseUrl ?? ""
                      );
                    }}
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
