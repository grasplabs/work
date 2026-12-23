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
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { codeOf } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { ModelPicker } from "./ai-provider-fields.tsx";
import {
  addableProvidersOf,
  AddProviderSheet,
  FirstProvider,
  namedCustomModelsOf,
  NameModel,
  ProviderRow,
  submitProviderAdd,
  testModelForListed,
} from "./ai-provider-list.tsx";
import type {
  ConnectProviderFn,
  SavedKeyOutcome,
} from "./ai-provider-list.tsx";
import {
  RowAlert,
  SettingRow,
  SettingsCard,
  SettingsGroup,
} from "./section.tsx";
import type { SettingRowState } from "./section.tsx";
import { useSaveWords } from "./workspace-name.tsx";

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

type Change = (session: Session) => Promise<unknown>;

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
    <SettingsCard aria-label={t`Personal AI status`}>
      <Item size="xs">
        <ItemContent>
          <ItemTitle>
            <span {...stylex.props(styles.named)}>
              {t`Personal AI`}
              {enabled && access && defaultModel !== null ? (
                <Badge size="sm" variant="success">
                  {t({
                    message: "Active",
                    context: "Personal AI is in use",
                  })}
                </Badge>
              ) : null}
            </span>
          </ItemTitle>
          <ItemDescription>
            {enabled
              ? t`Your provider charges your own account for your chats. If Personal AI fails, your chats stop — Grasp won’t switch providers automatically.`
              : t`Your chats use your organization’s default. The Brain, apps, workflows, and background tasks always use your organization’s AI.`}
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
              {t`Use organization default`}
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
              {t`Use Personal AI`}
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
  const router = useRouter();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const [notice, setNotice] = useState<string>();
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

  const connect: ConnectProviderFn = async (input) => {
    const set: SavedKeyOutcome = { model: null, caveat: false };
    await changeOrThrow(async (session) => {
      try {
        const added = await submitProviderAdd(
          async (req) => await session.personalAi.add(req),
          input
        );
        set.model = added.addedModel?.name ?? null;
        if (!added.checked) {
          set.caveat = true;
          setNotice(t`The key was saved without a check.`);
        }
      } catch (error) {
        if (codeOf(error) !== "ai_provider.model_setup_failed") {
          throw error;
        }
        set.caveat = true;
        setNotice(changeFailureText(error));
      }
    });
    return set;
  };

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
            ? t`Personal AI is disabled for your organization, so your chats are paused. To continue, select “Use organization default” or delete your keys.`
            : t`Personal AI is disabled for your organization. Contact Grasp support to enable it.`}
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
            description={t`Your provider charges your own account for your chats. The Brain, apps, workflows, and background tasks still use your organization’s AI.`}
            offered={addable}
            title={t`Personal AI providers`}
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
          title={t`Personal AI providers`}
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
                onDelete={async () => {
                  await changeOrThrow(async (session) => {
                    await session.personalAi.remove(
                      provider.id,
                      provider.revision
                    );
                    const now = await session.personalAi.list();
                    if (now.providers.some((each) => each.id === provider.id)) {
                      const { label } = provider;
                      const why = t`Your ${label} key changed since you opened it, so nothing was deleted.`;
                      throw new Error(why);
                    }
                  });
                }}
                onReplace={async (key, label, outputLimit) =>
                  await connect({
                    provider: provider.provider,
                    id: provider.id,
                    revision: provider.revision,
                    label,
                    key,
                    baseUrl: provider.baseUrl ?? "",
                    outputLimit,
                  })
                }
                onTest={async (model) =>
                  await core.withSession(
                    async (session) =>
                      await session.personalAi.test(provider.id, model)
                  )
                }
                onUpdate={async (update) => {
                  await changeOrThrow(async (session) => {
                    await session.personalAi.update(update);
                  });
                }}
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
                  help={t`Your default model when Personal AI is active. You can switch between any of your connected models in chat.`}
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
                    {t`Choose a default model to continue using Personal AI, or switch back to your organization’s default.`}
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
