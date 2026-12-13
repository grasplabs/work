import {
  homePreferencesLimits,
  noHomePreferences,
} from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomePreferences,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Switch } from "@grasp-os/ui/components/switch";
import { TagsInput } from "@grasp-os/ui/components/tags-input";
import { Text } from "@grasp-os/ui/components/text";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { ErrorText } from "../error-text.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { NotLoaded, Part, Waiting } from "./home-setup-parts.tsx";
import { setupStyles } from "./home-setup-styles.ts";

// The Preferences part of Home's setup (home-setup.tsx): which apps the
// person's brief reads, as core offers them (`home.choosable`), and the
// topics it shows first and leaves out, in their own words. Each change
// is saved as it is made, naming the version it replaces, so a window
// that read them before another saved changes nothing and reads again.
// A topic's label takes its own line and its field the next, whatever the
// dialog's width.

/** What the part read: the choices kept and the apps to choose from. */
interface Read {
  view: HomePreferencesView;
  choosable: ChoosableConnection[];
}

/** A topic Home keeps: on one line, short enough. */
const fits = (topic: string): boolean =>
  topic.trim().length > 0 &&
  topic.length <= homePreferencesLimits.maxRuleLength &&
  !/[\n\r]/u.test(topic);

/** The choices kept and the apps to choose from, or that they didn't load. */
const readPreferences = async (
  core: CoreConnection
): Promise<Read | "failed"> => {
  const [view, choosable] = await Promise.all([
    loadFromCore(core, async (session) => await session.home.preferences()),
    loadFromCore(core, async (session) => await session.home.choosable()),
  ]);
  return view.state === "ready" && choosable.state === "ready"
    ? { view: view.data, choosable: choosable.data }
    : "failed";
};

/** What a read shows: what came, or what came last when it failed. */
const keptOver = (
  last: Read | "failed" | undefined,
  next: Read | "failed"
): Read | "failed" => (next === "failed" && last !== undefined ? last : next);

/**
 * What the Preferences part shows, read each time the setup opens, and
 * kept while it is closed (the dialog's parts are drawn afresh): a read
 * that fails leaves what came last.
 */
export const usePreferencesRead = (open: boolean) => {
  const core = useCore();
  const [read, setRead] = useState<Read | "failed">();
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!open) {
      return nothing;
    }
    let left = false;
    const load = async () => {
      setReading(true);
      const next = await readPreferences(core);
      if (!left) {
        setReading(false);
        setRead((last) => keptOver(last, next));
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [open, core]);
  return {
    read,
    reading,
    readAgain: async () => {
      setReading(true);
      const next = await readPreferences(core);
      setRead((last) => keptOver(last, next));
      setReading(false);
    },
    /** Keeps what a save answered. */
    saved: (view: HomePreferencesView) => {
      setRead((last) =>
        last === undefined || last === "failed" ? last : { ...last, view }
      );
    },
  };
};

export const HomePreferencesPart = ({
  read,
  reading,
  readAgain,
  saved: keep,
}: ReturnType<typeof usePreferencesRead>) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const title = t`Preferences`;
  const shown = read === "failed" ? undefined : read;
  const preferences = shown?.view.preferences ?? noHomePreferences;
  const save = async (next: HomePreferences) => {
    if (shown === undefined) {
      return;
    }
    const saved = await run(
      async (session) =>
        await session.home.setPreferences(next, shown.view.version)
    );
    if (saved === undefined) {
      // Changed in another window, or refused: what is kept now is shown.
      await readAgain();
      return;
    }
    keep(saved);
  };
  const apps = t`Apps your brief reads`;
  return (
    <Part
      busy={reading}
      line={t`What your brief reads and shows first.`}
      title={title}
    >
      {read === undefined ? <Waiting title={title} /> : null}
      {read === "failed" ? (
        <NotLoaded
          again={() => {
            void readAgain();
          }}
          busy={reading}
          title={title}
        />
      ) : null}
      {shown === undefined ? null : (
        <>
          <ItemGroup aria-label={apps} separated>
            {shown.choosable.length === 0 ? (
              <Item size="xs">
                <ItemContent style={setupStyles.words}>
                  <Text
                    color="muted"
                    size="sm"
                    style={setupStyles.line}
                    truncate
                  >
                    {t`Connect an app to choose it here.`}
                  </Text>
                </ItemContent>
              </Item>
            ) : null}
            {shown.choosable.map(({ id, name, account }) => {
              const on = preferences.enabledConnectionIds.includes(id);
              return (
                <Item key={id} size="xs">
                  <ItemContent style={setupStyles.words}>
                    <ItemTitle>
                      <Text
                        as="span"
                        color="default"
                        size="sm"
                        style={setupStyles.line}
                        truncate
                        weight="medium"
                      >
                        {account === null ? name : `${name} · ${account}`}
                      </Text>
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-label={t`Read ${name}`}
                      checked={on}
                      disabled={busy}
                      onCheckedChange={(checked) => {
                        void save({
                          ...preferences,
                          enabledConnectionIds: checked
                            ? [...preferences.enabledConnectionIds, id]
                            : preferences.enabledConnectionIds.filter(
                                (chosen) => chosen !== id
                              ),
                        });
                      }}
                    />
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
          <Field disabled={busy}>
            <FieldLabel>{t`Show me first`}</FieldLabel>
            <TagsInput
              max={homePreferencesLimits.maxRulesPerList}
              onValueChange={(focusRules) => {
                void save({ ...preferences, focusRules });
              }}
              placeholder={t`Add a topic`}
              size="sm"
              validate={fits}
              value={[...preferences.focusRules]}
            />
          </Field>
          <Field disabled={busy}>
            <FieldLabel>{t`Leave out`}</FieldLabel>
            <TagsInput
              max={homePreferencesLimits.maxRulesPerList}
              onValueChange={(muteRules) => {
                void save({ ...preferences, muteRules });
              }}
              placeholder={t`Add a topic`}
              size="sm"
              validate={fits}
              value={[...preferences.muteRules]}
            />
          </Field>
        </>
      )}
      <ErrorText>{failure}</ErrorText>
    </Part>
  );
};
