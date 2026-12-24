import type {
  AiModelChoice,
  AiModelChoiceNow,
  AiProviderListed,
  AiProvidersListing,
  AiSmallModelListed,
  AiSource,
  GraspAiListed,
} from "@grasp-os/shared/ai-providers";
import { errorCodeOf } from "@grasp-os/shared/errors";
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
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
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
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { formatDollars } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import {
  modelDisplayName,
  modelItems,
  ModelPicker,
  useOrganizationAiDisabled,
} from "./ai-provider-fields.tsx";
import {
  addableProvidersOf,
  AddProviderSheet,
  aiReasonOf,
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

// Settings › AI providers:
// 1. Source card: Grasp AI (managed, monthly limit) vs Organization AI (own keys).
// 2. AI providers card (using the shared components from ai-provider-list.tsx):
//    - First-party providers: at most 1 key per provider.
//    - OpenAI-compatible endpoints: multiple allowed, each with name, address,
//      optional output token limit, and independent health status.
// 3. Main model and Advanced routing (fallbacks + small-task model).

/** Automatic's value in the list of models for small tasks: never a model's, as each is `<provider>/<model>`. */
const automaticValue = "automatic";

/** The most fallbacks a choice may have, as core takes it. */
const fallbacksMax = 5;

/** The part of the month's limit on Grasp's AI from which its bar warns. */
const nearLimit = 0.8;

const styles = stylex.create({
  control: { width: "100%" },
  named: { display: "inline-flex", alignItems: "center", gap: space["2"] },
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
  part: {
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  usage: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
  },
  none: {
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
  },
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
    paddingInlineEnd: space["2"],
  },
});

type Change = (session: Session) => Promise<unknown>;

/** The models chosen, the default first while there is one. */
const chosenOf = (choice: AiModelChoiceNow | null): string[] => {
  if (choice === null) {
    return [];
  }
  return choice.defaultModel === null
    ? choice.fallbacks
    : [choice.defaultModel, ...choice.fallbacks];
};

const customEndpointsOf = (providers: readonly AiProviderListed[]) =>
  providers.filter((each) => each.provider === "openai-compatible");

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
  const custom = customEndpointsOf(providers);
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
          const name = modelDisplayName(model, providers, custom);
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

/** The model for small tasks, saved as it is chosen. */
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
  named: readonly string[];
  defaultModel: string | null;
  small: AiSmallModelListed;
  offered: AiProvidersListing["offered"];
  automatic: string | null;
  onGrasp: string | undefined;
  editable: boolean;
  onChoose: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const words = useSaveWords();
  const custom = customEndpointsOf(providers);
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
  const modelName = modelDisplayName(automatic, providers, custom);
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
                      label: modelDisplayName(unusable, offered, custom),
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
              : modelDisplayName(small.chosen, offered, custom)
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

const smallUnusable = (
  small: AiSmallModelListed,
  onGrasp: string | undefined
) =>
  onGrasp === undefined &&
  small.automatic !== null &&
  small.chosen !== null &&
  !small.usable;

const useRoutingSummary = () => {
  const { t } = useLingui();
  return ({
    fallbacks,
    smallTasks,
    smallModel,
    unusable,
  }: {
    fallbacks: number;
    smallTasks: boolean;
    smallModel: string | undefined;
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
  onGrasp: string | undefined;
  choice: AiModelChoiceNow | null;
  named: readonly string[];
  small: AiSmallModelListed;
  frozen: boolean;
  editable: boolean;
  onChooseFallbacks: (next: string[]) => void;
  onChooseSmall: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const summaryOf = useRoutingSummary();
  const custom = customEndpointsOf(providers);
  const fallbacks = choice?.fallbacks ?? [];
  const addable =
    editable && choice !== null && fallbacks.length < fallbacksMax;
  if (!addable && fallbacks.length === 0 && small.automatic === null) {
    return null;
  }
  const unusable = smallUnusable(small, onGrasp);
  const chosenSmall =
    small.chosen === null
      ? undefined
      : modelDisplayName(small.chosen, offered, custom);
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

/** The main model, saved as it is chosen, over Advanced routing. */
const Models = ({
  providers,
  offered,
  onGrasp,
  choice,
  small,
  editable,
  namedHere,
  onNameModel,
  onChoose,
  onChooseSmall,
}: {
  providers: readonly AiProviderListed[];
  offered: AiProvidersListing["offered"];
  onGrasp: string | undefined;
  choice: AiModelChoiceNow | null;
  small: AiSmallModelListed;
  editable: boolean;
  namedHere: readonly string[];
  onNameModel: (model: string) => void;
  onChoose: (choice: AiModelChoice) => Promise<boolean>;
  onChooseSmall: (model: string | null) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const words = useSaveWords();
  const [status, setStatus] = useState<SettingRowState>("idle");
  const [last, setLast] = useState<AiModelChoice>();
  const defaultModel = choice?.defaultModel ?? null;
  const chosen = chosenOf(choice);
  const custom = customEndpointsOf(providers);
  const named = namedCustomModelsOf(
    small.chosen !== null && small.usable ? [...chosen, small.chosen] : chosen,
    namedHere,
    custom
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
    defaultName = modelDisplayName(defaultModel, providers, custom);
  }
  return (
    <>
      <div {...stylex.props(styles.part)}>
        <FieldGroup>
          {editable && custom.length > 0 ? (
            <NameModel endpoints={custom} onName={onNameModel} />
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
    const model = modelDisplayName(
      first,
      providers,
      customEndpointsOf(providers)
    );
    return t`Your organization pays its provider directly for requests using ${model}.`;
  };
};

const SwitchQuestion = ({
  to,
  listing,
  working,
  onConfirm,
}: {
  to: AiSource;
  listing: AiProvidersListing;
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
                setRefused(aiReasonOf(result.error));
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
  const [asked, setAsked] = useState({ to: other, listing });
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
  const [notice, setNotice] = useState<string>();
  const [namedHere, setNamedHere] = useState<string[]>([]);
  const { providers, offered, choice } = listing;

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
          async (req) => await session.aiProviders.add(req),
          input
        );
        set.model =
          listing.source === "grasp" ? null : (added.addedModel?.name ?? null);
        if (!added.checked) {
          set.caveat = true;
          setNotice(t`The key was saved without a check.`);
        }
      } catch (error) {
        if (errorCodeOf(error) !== "ai_provider.model_setup_failed") {
          throw error;
        }
        set.caveat = true;
        setNotice(changeFailureText(error));
      }
    });
    return set;
  };

  const { offered: addable, hasCustomEndpoint } = addableProvidersOf(
    offered,
    providers
  );
  const unanswered = providers.length === 0 && listing.source !== "grasp";
  const said = failure ?? notice;
  const knownModels = [...chosenOf(choice), ...namedHere];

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
                  <AddProviderSheet
                    connect={connect}
                    hasCustomEndpoint={hasCustomEndpoint}
                    offered={addable}
                  />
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
            <div {...stylex.props(styles.none)}>
              <Text color="muted" size="sm">
                {t`No providers connected yet.`}
              </Text>
            </div>
          ) : (
            <>
              <ItemGroup separated aria-label={t`Connected providers`}>
                {providers.map((provider) => (
                  <ProviderRow
                    key={provider.id}
                    editable={editable}
                    onDelete={async () => {
                      await changeOrThrow(async (session) => {
                        await session.aiProviders.remove(
                          provider.id,
                          provider.revision
                        );
                        const now = await session.aiProviders.list();
                        if (
                          now.providers.some((each) => each.id === provider.id)
                        ) {
                          const { label } = provider;
                          const why = t`Someone saved a new ${label} key since you opened it, so nothing was deleted.`;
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
                    onTest={async (model) => {
                      const outcome = await core.withSession(
                        async (session) =>
                          await session.aiProviders.test(provider.id, model)
                      );
                      void router.invalidate();
                      return outcome;
                    }}
                    onUpdate={async (update) => {
                      await changeOrThrow(async (session) => {
                        await session.aiProviders.update(update);
                      });
                    }}
                    provider={provider}
                    testModel={testModelForListed(provider, knownModels)}
                  />
                ))}
              </ItemGroup>
              <Models
                choice={choice}
                editable={editable}
                namedHere={namedHere}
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
                onGrasp={
                  listing.source === "grasp"
                    ? listing.grasp.small.name
                    : undefined
                }
                onNameModel={(model) => {
                  setNamedHere((now) =>
                    now.includes(model) ? now : [...now, model]
                  );
                }}
                offered={offered}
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
