import type {
  HomeBrief,
  HomeBriefView,
} from "@grasp-os/shared/home-preferences";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";

import type { Integration } from "../connections/integrations.ts";
import { ErrorText } from "../error-text.tsx";
import { formatList, formatSince } from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useAdmin } from "../use-admin.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { SetUpHome } from "./first-account.tsx";

// The person's brief on Home (core's home-brief.ts): made when they press
// for it, from what Grasp synced from the apps they chose in Home's setup.
// Its heading keeps one line; its two buttons, making it and Preferences
// (the setup, always there), sit beside it, or together on the next line
// where they don't fit. Under it, one quiet line says where the brief
// stands, whole, never cut: it failed; no app is chosen (Make says why
// it can't be pressed, Preferences beside it is the fix); there's no AI
// provider (an admin gets the way to connect one); none was made yet; or
// when it was made, and that it had nothing to show. Then the brief
// itself, the model's words shown as text only: never Markdown, never a
// link. What was chosen is read again each time the setup closes.

const styles = stylex.create({
  brief: { display: "grid", rowGap: space["2"] },
  // The heading never wraps or shrinks; the buttons go to the next line,
  // together, where they don't fit beside it.
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  title: { flexGrow: 1, flexShrink: 0 },
  actions: { display: "flex", alignItems: "center", gap: space["2"] },
  points: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    paddingInlineStart: space["4"],
  },
});

/** What the section read: the brief, and whether an app is chosen (undefined: unread). */
interface Read {
  view: HomeBriefView;
  chosen: boolean | undefined;
}

/** Whether one of the apps the person can choose is chosen. */
const readChosen = async (
  core: ReturnType<typeof useCore>
): Promise<boolean | undefined> => {
  const [preferences, choosable] = await Promise.all([
    loadFromCore(core, async (session) => await session.home.preferences()),
    loadFromCore(core, async (session) => await session.home.choosable()),
  ]);
  if (preferences.state !== "ready" || choosable.state !== "ready") {
    return undefined;
  }
  const on = new Set(preferences.data.preferences.enabledConnectionIds);
  return choosable.data.some(({ id }) => on.has(id));
};

/** A quiet line of the brief's. */
const quiet = (words: string) => (
  <Text color="muted" size="sm">
    {words}
  </Text>
);

/** The one line under the heading: where the brief stands, whole. */
const BriefStanding = ({
  view,
  none,
  admin,
  failure,
}: {
  view: HomeBriefView;
  /** No app is chosen for it to read. */
  none: boolean;
  admin: boolean;
  failure: string | undefined;
}) => {
  const { t } = useLingui();
  if (failure !== undefined) {
    return <ErrorText>{failure}</ErrorText>;
  }
  if (none) {
    return quiet(t`No apps chosen yet.`);
  }
  if (!view.canMake) {
    return admin ? (
      <TextLink asChild variant="plain">
        <Link to="/settings/ai-providers">{t`Connect an AI provider`}</Link>
      </TextLink>
    ) : (
      quiet(t`Your company has no AI provider yet.`)
    );
  }
  const { brief } = view;
  if (brief === null) {
    return quiet(t`No brief made yet.`);
  }
  const when = formatSince(brief.madeAt);
  return quiet(
    brief.summary.length === 0 && brief.points.length === 0
      ? t`Made ${when}, with nothing new to show.`
      : t`Made ${when} from your apps.`
  );
};

/** The brief's words, as text only, each point with the apps it came from. */
const BriefText = ({ brief }: { brief: HomeBrief }) => {
  const { t } = useLingui();
  const sources = new Map(
    brief.sources.map(({ connectionId, name }) => [connectionId, name])
  );
  return (
    <>
      {brief.summary.length === 0 ? null : (
        <Text size="sm">{brief.summary}</Text>
      )}
      {brief.points.length === 0 ? null : (
        <ul {...stylex.props(styles.points)}>
          {brief.points.map(({ text, cites }, index) => {
            const from = formatList([
              ...new Set(
                cites.flatMap(({ connectionId }) => {
                  const name = sources.get(connectionId);
                  return name === undefined ? [] : [name];
                })
              ),
            ]);
            return (
              <li key={index}>
                <Text as="span" size="sm">
                  {text}
                </Text>{" "}
                {from.length === 0 ? null : (
                  <Text as="span" color="muted" size="sm">
                    {t`From ${from}`}
                  </Text>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
};

export const HomeBriefSection = ({
  identity,
  suites,
}: {
  identity: Identity;
  suites: readonly Integration[];
}) => {
  const { t } = useLingui();
  const core = useCore();
  const admin = useAdmin();
  const why = useId();
  const [read, setRead] = useState<Read>();
  const { busy, failure, run } = useCoreAction();
  useEffect(() => {
    let left = false;
    const load = async () => {
      const [view, chosen] = await Promise.all([
        loadFromCore(core, async (session) => await session.home.brief()),
        readChosen(core),
      ]);
      if (!left && view.state === "ready") {
        setRead({ view: view.data, chosen });
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [core]);
  const preferences = (
    <SetUpHome
      identity={identity}
      label={t`Preferences`}
      onClosed={() => {
        void (async () => {
          const chosen = await readChosen(core);
          setRead((last) => (last === undefined ? last : { ...last, chosen }));
        })();
      }}
      size="sm"
      suites={suites}
      variant="ghost"
    />
  );
  const heading = (
    <Heading id={`${why}-title`} level={2} size="2xs" style={styles.title}>
      {t`Your brief`}
    </Heading>
  );
  if (read === undefined) {
    return (
      <section aria-labelledby={`${why}-title`} {...stylex.props(styles.brief)}>
        <div {...stylex.props(styles.head)}>
          {heading}
          <div {...stylex.props(styles.actions)}>{preferences}</div>
        </div>
      </section>
    );
  }
  const { view, chosen } = read;
  const make = async () => {
    const made = await run(async (session) => await session.home.makeBrief());
    if (made !== undefined) {
      setRead({ view: made, chosen });
    }
  };
  const none = chosen === false;
  const brief = none ? null : view.brief;
  let cannot: string | undefined;
  if (none) {
    cannot = t`Choose an app in Preferences first.`;
  } else if (!view.canMake) {
    cannot = admin
      ? t`Your company has no AI provider yet.`
      : t`Your company has no AI provider yet. Ask an admin to connect one.`;
  }
  return (
    <section aria-labelledby={`${why}-title`} {...stylex.props(styles.brief)}>
      <div {...stylex.props(styles.head)}>
        {heading}
        <div {...stylex.props(styles.actions)}>
          <Button
            aria-describedby={cannot === undefined ? undefined : why}
            disabled={cannot !== undefined}
            focusableWhenDisabled={cannot !== undefined}
            onClick={() => {
              void make();
            }}
            size="sm"
            status={busy || view.making ? "loading" : "idle"}
            tooltip={cannot}
            variant="outline"
          >
            {view.brief === null ? t`Make a brief` : t`Make a new brief`}
          </Button>
          {preferences}
        </div>
      </div>
      <BriefStanding admin={admin} failure={failure} none={none} view={view} />
      {cannot === undefined ? null : (
        <span hidden id={why}>
          {cannot}
        </span>
      )}
      {brief === null ? null : <BriefText brief={brief} />}
    </section>
  );
};
