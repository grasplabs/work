import type { PersonalAiListing } from "@grasp-os/shared/personal-ai";
import { Alert } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ModelPicker } from "./ai-provider-fields.tsx";
import {
  addableProvidersOf,
  AddProviderSheet,
  FirstProvider,
  namedCustomModelsOf,
  NameModel,
  ProviderRow,
  testModelForListed,
} from "./ai-provider-list.tsx";
import {
  RowAlert,
  SettingRow,
  SettingsCard,
  SettingsGroup,
  useSaveWords,
} from "./section.tsx";
import type { SettingRowState } from "./section.tsx";
import { useProviderKeys } from "./use-provider-keys.ts";

// Settings › Personal AI: uses the exact same provider connection, testing,
// replacement, custom endpoint and removal components as Settings › AI
// providers (ai-provider-list.tsx), scoped to the signed-in member's own keys.

const styles = stylex.create({
  named: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  part: {
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
});

const PersonalAiStatusCard = ({
  access,
  enabled,
  defaultModel,
  busy,
  onToggle,
}: {
  access: boolean;
  enabled: boolean;
  defaultModel: string | null;
  busy: boolean;
  onToggle: (nextEnabled: boolean) => void;
}) => {
  const { t } = useLingui();
  const canEnable = !enabled && access && defaultModel !== null;
  return (
    <SettingsCard aria-label={t`My AI status`}>
      <Item size="xs">
        <ItemContent>
          <ItemTitle>
            <span {...stylex.props(styles.named)}>
              {t`My AI`}
              {enabled && access && defaultModel !== null ? (
                <Badge size="sm" variant="success">
                  {t({
                    message: "Active",
                    context: "My AI is in use",
                  })}
                </Badge>
              ) : null}
            </span>
          </ItemTitle>
          <ItemDescription>
            {enabled
              ? t`Your provider charges your own account for your chats. If My AI fails, your chats stop — Grasp won’t switch providers automatically.`
              : t`Your chats use your company’s AI. The Brain, apps, workflows, and background tasks always use it.`}
          </ItemDescription>
        </ItemContent>
        {enabled ? (
          <ItemActions>
            <Button
              disabled={busy}
              onClick={() => {
                onToggle(false);
              }}
              size="sm"
              variant="outline"
            >
              {t`Use your company’s AI`}
            </Button>
          </ItemActions>
        ) : null}
        {canEnable ? (
          <ItemActions>
            <Button
              disabled={busy}
              onClick={() => {
                onToggle(true);
              }}
              size="sm"
              variant="outline"
            >
              {t`Use My AI`}
            </Button>
          </ItemActions>
        ) : null}
      </Item>
    </SettingsCard>
  );
};

/** Settings › Personal AI: toggle Personal AI on/off, manage personal keys, choose default model. */
export const PersonalAiSettings = ({
  listing,
}: {
  listing: PersonalAiListing;
}) => {
  const { t } = useLingui();
  const words = useSaveWords();
  const { busy, failure, notice, change, connect, actionsOf } = useProviderKeys(
    {
      keysOf: (session) => session.personalAi,
      keptWords: (label) =>
        t`Your ${label} key changed since you opened it, so nothing was deleted.`,
    }
  );
  const [namedHere, setNamedHere] = useState<string[]>([]);
  const [modelStatus, setModelStatus] = useState<SettingRowState>("idle");
  const [lastModel, setLastModel] = useState<string>();

  const { access, enabled, defaultModel, providers, offered } = listing;
  const custom = providers.filter(
    (each) => each.provider === "openai-compatible"
  );
  const named = namedCustomModelsOf(
    defaultModel === null ? [] : [defaultModel],
    namedHere,
    custom
  );
  const knownModels = [
    ...(defaultModel === null ? [] : [defaultModel]),
    ...namedHere,
  ];
  const { offered: addable, hasCustomEndpoint } = addableProvidersOf(
    offered,
    providers
  );

  const saveDefaultModel = (model: string): void => {
    setLastModel(model);
    setModelStatus("saving");
    void (async () => {
      const ok = await change(async (session) => {
        await session.personalAi.setChoice({
          enabled: enabled || defaultModel === null,
          defaultModel: model,
        });
      });
      setModelStatus(ok ? "saved" : "failed");
    })();
  };

  const said = failure ?? notice;

  return (
    <>
      {access ? null : (
        <Alert variant="warning">
          {enabled
            ? t`My AI is disabled for your company, so your chats are paused. To continue, select “Use your company’s AI” or delete your keys.`
            : t`My AI is disabled for your company. Contact Grasp support to enable it.`}
        </Alert>
      )}

      {providers.length > 0 || enabled ? (
        <PersonalAiStatusCard
          access={access}
          busy={busy}
          defaultModel={defaultModel}
          enabled={enabled}
          onToggle={(nextEnabled) => {
            void change(async (session) => {
              await session.personalAi.setChoice({
                enabled: nextEnabled,
                defaultModel,
              });
            });
          }}
        />
      ) : null}

      {providers.length === 0 && access ? (
        <>
          {failure === undefined ? null : (
            <Alert variant="destructive">{failure}</Alert>
          )}
          <FirstProvider
            connect={connect}
            description={t`Your provider charges your own account for your chats. The Brain, apps, workflows, and background tasks still use your company’s AI.`}
            offered={addable}
            title={t`Providers`}
          />
        </>
      ) : null}

      {providers.length === 0 ? null : (
        <SettingsGroup
          {...(access
            ? {
                actions: (
                  <AddProviderSheet
                    connect={connect}
                    hasCustomEndpoint={hasCustomEndpoint}
                    offered={addable}
                  />
                ),
              }
            : {})}
          flush
          title={t`Providers`}
        >
          {said === undefined ? null : (
            <RowAlert
              variant={failure === undefined ? "warning" : "destructive"}
            >
              {said}
            </RowAlert>
          )}
          <ItemGroup separated aria-label={t`Connected providers`}>
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                allowEdit={access}
                editable
                {...actionsOf(provider)}
                provider={provider}
                showStatus={false}
                testModel={testModelForListed(provider, knownModels)}
              />
            ))}
          </ItemGroup>
          {access ? (
            <div {...stylex.props(styles.part)}>
              <FieldGroup>
                {custom.length > 0 ? (
                  <NameModel
                    endpoints={custom}
                    onName={(model) => {
                      setNamedHere((now) =>
                        now.includes(model) ? now : [...now, model]
                      );
                    }}
                  />
                ) : null}
                <SettingRow
                  help={t`Your default model when My AI is active. You can switch between My AI and your company’s AI in chat.`}
                  label={t`Default model`}
                  onRetry={() => {
                    if (lastModel !== undefined) {
                      saveDefaultModel(lastModel);
                    }
                  }}
                  status={modelStatus}
                  {...words}
                >
                  <ModelPicker
                    disabled={busy || modelStatus === "saving"}
                    named={named}
                    onChoose={saveDefaultModel}
                    providers={providers}
                    value={defaultModel}
                  />
                </SettingRow>
                {enabled && defaultModel === null ? (
                  <RowAlert variant="warning">
                    {t`Choose a default model to continue using My AI, or switch back to your company’s AI.`}
                  </RowAlert>
                ) : null}
              </FieldGroup>
            </div>
          ) : null}
        </SettingsGroup>
      )}
    </>
  );
};
