import { aiProviders, featuredModels } from "@grasp-os/shared/ai-providers";
import type {
  OrganizationProviderId,
  AiProviderListed,
  AiProviderAdd,
} from "@grasp-os/shared/ai-providers";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import { Input } from "@grasp-os/ui/components/input";
import { useLingui } from "@lingui/react/macro";

import { controlStyles } from "./styles.ts";

type ProviderModels = Pick<AiProviderListed, "provider" | "models">;

export const providerRequest = (
  provider: OrganizationProviderId,
  key: string,
  baseUrl: string
): AiProviderAdd =>
  provider === "openai-compatible"
    ? { provider, key, baseUrl }
    : { provider, key };

/** Staff turned Organization AI off: what an admin can do now, switching only where Grasp AI is there to switch to. */
export const useOrganizationAiDisabled = (graspAvailable: boolean): string => {
  const { t } = useLingui();
  return graspAvailable
    ? t`Organization AI is disabled. Switch to Grasp AI, or contact Grasp support to restore it.`
    : t`Organization AI is disabled. Contact Grasp support to restore it.`;
};

/** The prefix of an OpenAI-compatible endpoint's models, which the organization names. */
export const compatiblePrefix = "openai-compatible/";

/**
 * How each provider's keys start, shown in the key field so a person can
 * see they pasted the right kind; none where its keys have no fixed start
 * (Mistral's, a custom endpoint's). Core takes any key: this is a hint.
 */
export const keyStarts: Readonly<
  Record<OrganizationProviderId, string | undefined>
> = {
  gemini: undefined,
  anthropic: "sk-ant-…",
  openai: "sk-proj-…",
  mistral: undefined,
  openrouter: "sk-or-v1-…",
  "openai-compatible": undefined,
};

/** A key field: a password field, never shown, nor offered by the browser later; its placeholder how the provider's keys start. */
export const KeyInput = ({
  provider,
  value,
  onValueChange,
  mask,
  disabled,
}: {
  provider: OrganizationProviderId;
  value: string;
  mask?: string | undefined;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}) => (
  <Input
    autoComplete="off"
    onValueChange={onValueChange}
    placeholder={mask ?? keyStarts[provider]}
    disabled={disabled}
    required={mask === undefined}
    secret
    spellCheck={false}
    type="password"
    value={value}
  />
);

/**
 * The models to choose from: the connected providers' main ones first
 * (`featuredModels`, core's own list of what most organizations choose),
 * then every other, by provider. `except` are left out.
 */
export const modelItems = (
  providers: readonly ProviderModels[],
  named: readonly string[],
  except: readonly string[],
  recommendedLabel: string
): ComboboxItems => {
  const modelsOf = (provider: ProviderModels) =>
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
            label: aiProviders[provider.provider].label,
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

export const ModelPicker = ({
  providers,
  named,
  value,
  disabled,
  onChoose,
}: {
  providers: readonly ProviderModels[];
  named?: readonly string[];
  value: string | null;
  disabled: boolean;
  onChoose: (model: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <Combobox
      disabled={disabled}
      items={modelItems(providers, named ?? [], [], t`Recommended`)}
      style={controlStyles.fill}
      onValueChange={(model) => {
        if (model !== null && model !== "") {
          onChoose(model);
        }
      }}
      placeholder={t`Search models`}
      size="sm"
      value={value}
    >
      <ComboboxEmpty>{t`No model has that name`}</ComboboxEmpty>
    </Combobox>
  );
};
