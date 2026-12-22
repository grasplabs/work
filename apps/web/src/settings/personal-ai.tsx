import {
  aiProviders,
  compatibleModelNamePattern,
} from "@grasp-os/shared/ai-providers";
import type {
  PersonalAiApi,
  PersonalAiListing,
} from "@grasp-os/shared/personal-ai";
import { Alert } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { useCoreAction } from "../use-core-action.ts";
import {
  compatiblePrefix,
  isOutputLimit,
  KeyInput,
  ModelPicker,
  OutputLimitField,
  providerRequest,
} from "./ai-provider-fields.tsx";
import { SettingRow, SettingsGroup } from "./section.tsx";
import { controlStyles } from "./styles.ts";

type Change = (api: PersonalAiApi) => Promise<unknown>;

// A saved key can be reused only at the address it was saved for.
// Changing provider or address also clears any key that was just pasted.
const draftFor = (
  saved: PersonalAiListing["key"],
  provider: PersonalAiListing["available"][number]["provider"] | undefined
) => {
  const previous = saved?.provider === provider ? saved : null;
  return {
    provider,
    key: "",
    baseUrl: previous?.baseUrl ?? "",
    model: previous?.model ?? "",
    outputLimit: previous?.maxOutputTokens ?? null,
  };
};

const isSavedAt = (
  saved: PersonalAiListing["key"],
  {
    provider,
    baseUrl,
  }: Pick<ReturnType<typeof draftFor>, "provider" | "baseUrl">
): saved is NonNullable<PersonalAiListing["key"]> =>
  saved !== null &&
  saved.provider === provider &&
  (saved.baseUrl ?? "") === baseUrl.trim();

/** `draft` at another address: the saved endpoint's limit is that endpoint's alone, never another's. */
const movedTo = (
  saved: PersonalAiListing["key"],
  draft: ReturnType<typeof draftFor>,
  baseUrl: string
): ReturnType<typeof draftFor> => {
  const moved = { ...draft, baseUrl, key: "" };
  if (isSavedAt(saved, draft) === isSavedAt(saved, moved)) {
    return moved;
  }
  return {
    ...moved,
    outputLimit: isSavedAt(saved, moved)
      ? (saved.maxOutputTokens ?? null)
      : null,
  };
};

const saveFor = (
  selected: PersonalAiListing["available"][number] | undefined,
  saved: PersonalAiListing["key"],
  draft: ReturnType<typeof draftFor>
): Change | undefined => {
  const { model, key, baseUrl, outputLimit } = draft;
  if (selected === undefined) {
    return undefined;
  }
  const { provider, models } = selected;
  if (provider === "openai-compatible") {
    if (
      baseUrl.trim() === "" ||
      !isOutputLimit(outputLimit) ||
      !compatibleModelNamePattern.test(model.slice(compatiblePrefix.length))
    ) {
      return undefined;
    }
  } else if (!models.some((each) => each.model === model)) {
    return undefined;
  }
  if (isSavedAt(saved, draft) && key === "") {
    const sameLimit = outputLimit === (saved.maxOutputTokens ?? null);
    if (saved.enabled && saved.model === model && sameLimit) {
      return undefined;
    }
    return async (api) =>
      await api.update({
        revision: saved.revision,
        model,
        enabled: true,
        ...(sameLimit ? {} : { maxOutputTokens: outputLimit }),
      });
  }
  if (key.trim() === "") {
    return undefined;
  }
  const request = providerRequest(
    provider,
    key.trim(),
    baseUrl.trim(),
    outputLimit
  );
  return async (api) =>
    await api.save(
      { ...request, model, enabled: true },
      saved?.revision ?? null
    );
};

const PersonalProvider = ({
  listing: { available, key: saved },
  busy,
  change,
}: {
  listing: PersonalAiListing;
  busy: boolean;
  change: (action: Change) => Promise<void>;
}) => {
  const { t } = useLingui();
  const form = useId();
  const [draft, setDraft] = useState(() => draftFor(saved, saved?.provider));
  const { provider, key, baseUrl, model, outputLimit } = draft;
  const selected = available.find((each) => each.provider === provider);
  const custom = provider === "openai-compatible";
  const sameProvider = isSavedAt(saved, draft);
  const save = saveFor(selected, saved, draft);
  return (
    <SettingsGroup
      title={t`Chat provider`}
      description={t`Your provider charges your own account for your chats. The Brain can process your questions with your organization’s default AI. Apps, workflows, and background tasks use it too.`}
      footer={
        <Button
          disabled={busy || save === undefined}
          form={form}
          size="sm"
          type="submit"
        >
          {saved?.enabled === true ? t`Save changes` : t`Use Personal AI`}
        </Button>
      }
    >
      <Form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && save !== undefined) {
            void change(save);
          }
        }}
      >
        <FieldGroup>
          <SettingRow label={t`Provider`}>
            <Combobox
              items={available.map((each) => ({
                value: each.provider,
                label: aiProviders[each.provider].label,
              }))}
              style={controlStyles.fill}
              size="sm"
              disabled={busy}
              value={provider ?? null}
              placeholder={t`Choose a provider`}
              onValueChange={(value) => {
                const next = available.find(
                  (each) => each.provider === value
                )?.provider;
                if (next === provider) {
                  return;
                }
                setDraft(draftFor(saved, next));
              }}
            />
          </SettingRow>
          {selected === undefined ? null : (
            <>
              {custom ? (
                <SettingRow
                  label={t`Address`}
                  help={t`This endpoint receives your key and chat data. Grasp can’t estimate its cost, so check with your provider.`}
                >
                  <Input
                    type="url"
                    required
                    disabled={busy}
                    value={baseUrl}
                    onValueChange={(value) => {
                      setDraft(movedTo(saved, draft, value));
                    }}
                    placeholder="https://example.com/v1"
                    size="sm"
                  />
                </SettingRow>
              ) : null}
              <SettingRow
                label={t`Key`}
                help={
                  sameProvider
                    ? t`Leave blank to keep your saved key.`
                    : t`Only its last four characters are shown again.`
                }
              >
                <KeyInput
                  provider={selected.provider}
                  value={key}
                  mask={sameProvider ? saved?.mask : undefined}
                  disabled={busy}
                  onValueChange={(value) => {
                    setDraft({ ...draft, key: value });
                  }}
                />
              </SettingRow>
              {custom ? (
                <>
                  <SettingRow
                    label={t`Your endpoint's model`}
                    help={t`As your endpoint names it, such as llama-3.3-70b`}
                  >
                    <Input
                      size="sm"
                      required
                      disabled={busy}
                      value={model.slice(compatiblePrefix.length)}
                      onValueChange={(value) => {
                        setDraft({ ...draft, model: compatiblePrefix + value });
                      }}
                    />
                  </SettingRow>
                  <OutputLimitField
                    disabled={busy}
                    onValueChange={(value) => {
                      setDraft({ ...draft, outputLimit: value });
                    }}
                    row
                    value={outputLimit}
                  />
                </>
              ) : (
                <SettingRow label={t`Model`}>
                  <ModelPicker
                    providers={[selected]}
                    disabled={busy}
                    value={model || null}
                    onChoose={(value) => {
                      setDraft({ ...draft, model: value });
                    }}
                  />
                </SettingRow>
              )}
            </>
          )}
        </FieldGroup>
      </Form>
    </SettingsGroup>
  );
};

export const PersonalAiSettings = ({
  listing,
}: {
  listing: PersonalAiListing;
}) => {
  const { t } = useLingui();
  const { key: saved, access } = listing;
  const { busy, run, failure } = useCoreAction();
  const router = useRouter();
  const change = async (action: Change) => {
    await run(async (session) => {
      await changeThenRefresh(
        async () => await action(session.personalAi),
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  const active = saved?.enabled === true;
  return (
    <>
      {failure === undefined ? null : (
        <Alert variant="destructive">{failure}</Alert>
      )}
      {access ? (
        <PersonalProvider
          key={saved?.revision ?? "new"}
          listing={listing}
          busy={busy}
          change={change}
        />
      ) : (
        <Alert variant="warning">
          {active
            ? t`Personal AI is disabled for your organization, so your chats are paused. To continue, select “Use organization default” or delete your key.`
            : t`Personal AI is disabled for your organization. Contact Grasp support to enable it.`}
        </Alert>
      )}
      {saved === null ? null : (
        <SettingsGroup
          title={t`Saved key`}
          footer={
            <>
              {active ? (
                <Button
                  disabled={busy}
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void change(
                      async (api) =>
                        await api.update({
                          revision: saved.revision,
                          model: saved.model,
                          enabled: false,
                        })
                    );
                  }}
                >{t`Use organization default`}</Button>
              ) : null}
              <HoldButton
                size="sm"
                disabled={busy}
                variant="destructive"
                onConfirm={async () => {
                  await change(async (api) => {
                    await api.remove(saved.revision);
                  });
                }}
                labels={{
                  holdTo: () => t`Hold to delete the key`,
                  ask: () => t`Delete your Personal AI key?`,
                  confirm: t`Delete`,
                  cancel: t`Cancel`,
                }}
              >{t`Delete key`}</HoldButton>
            </>
          }
        >
          <Text size="sm">
            {aiProviders[saved.provider].label} {saved.mask}
          </Text>
          <Text color="muted" size="sm">
            {active
              ? t`If Personal AI fails, your chats stop. Grasp won’t switch providers automatically.`
              : t`Your chats use your organization’s default.`}
          </Text>
        </SettingsGroup>
      )}
    </>
  );
};
