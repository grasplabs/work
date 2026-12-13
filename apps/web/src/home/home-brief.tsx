import type {
  HomeBrief,
  HomeBriefView,
} from "@grasp-os/shared/home-preferences";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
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
// One line says when it was made and what it is drawn from; a chosen app
// with nothing in it says so in a line of its own. Its words are the
// model's, shown as text only: never Markdown, never a link. Without an
// AI provider the button stays, can't be pressed, and says why on hover
// and focus; an admin gets the way to fix it beside it.

const styles = stylex.create({
  brief: { display: "grid", rowGap: space["2"] },
  head: {
    display: "flex",
    alignItems: "center",
    columnGap: space["2"],
    minWidth: 0,
  },
  title: { flexGrow: 1, minWidth: 0 },
  points: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    paddingInlineStart: space["4"],
  },
});

/** The lines that say what a brief couldn't read, one per app. */
const useGaps = () => {
  const { t } = useLingui();
  const unreachableLine = (unreachable: number): string[] =>
    unreachable > 0
      ? [
          t`${plural(unreachable, {
            one: "# app you chose can't be read now.",
            other: "# apps you chose can't be read now.",
          })}`,
        ]
      : [];
  return (brief: HomeBrief): string[] => [
    ...brief.sources.flatMap(({ name, items, synced, more }) => {
      if (!synced) {
        return [t`Grasp hasn't synced anything from ${name} yet.`];
      }
      if (items === 0) {
        return [t`Nothing new from ${name} this week.`];
      }
      return more ? [t`Only the newest from ${name} fit in this brief.`] : [];
    }),
    ...unreachableLine(brief.unreachable),
    ...(brief.sources.length === 0 && brief.unreachable === 0
      ? [t`Choose the apps your brief reads in Home's setup.`]
      : []),
  ];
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
  const gapsOf = useGaps();
  const why = useId();
  const [view, setView] = useState<HomeBriefView>();
  const { busy, failure, run } = useCoreAction();
  useEffect(() => {
    let left = false;
    const load = async () => {
      const read = await loadFromCore(
        core,
        async (session) => await session.home.brief()
      );
      if (!left && read.state === "ready") {
        setView(read.data);
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [core]);
  if (view === undefined) {
    return null;
  }
  const { brief } = view;
  const make = async () => {
    const made = await run(async (session) => await session.home.makeBrief());
    if (made !== undefined) {
      setView(made);
    }
  };
  const label = brief === null ? t`Make a brief` : t`Make a new brief`;
  let cannot: string | undefined;
  if (!view.canMake) {
    cannot = admin
      ? t`Your company has no AI provider yet.`
      : t`Your company has no AI provider yet. Ask an admin to connect one.`;
  }
  const making = busy || view.making;
  const when = brief === null ? "" : formatSince(brief.madeAt);
  const sources = new Map(
    brief?.sources.map(({ connectionId, name }) => [connectionId, name])
  );
  return (
    <section aria-labelledby={`${why}-title`} {...stylex.props(styles.brief)}>
      <div {...stylex.props(styles.head)}>
        <Heading id={`${why}-title`} level={2} size="2xs" style={styles.title}>
          {t`Your brief`}
        </Heading>
        {cannot === undefined ? (
          <Button
            onClick={() => {
              void make();
            }}
            size="sm"
            status={making ? "loading" : "idle"}
            variant="outline"
          >
            {label}
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                aria-describedby={why}
                disabled
                focusableWhenDisabled
                size="sm"
                variant="outline"
              >
                {label}
              </Button>
            </TooltipTrigger>
            <TooltipContent id={why}>{cannot}</TooltipContent>
          </Tooltip>
        )}
        <SetUpHome
          identity={identity}
          label={t`Choose apps`}
          size="sm"
          suites={suites}
          variant="ghost"
        />
      </div>
      {cannot !== undefined && admin ? (
        <TextLink asChild variant="plain">
          <Link to="/settings/ai-providers">{t`Connect an AI provider`}</Link>
        </TextLink>
      ) : null}
      {brief === null ? (
        <Text color="muted" size="sm">
          {t`A short brief of what came in this week, from the apps you choose.`}
        </Text>
      ) : (
        <>
          <Text color="muted" size="sm" truncate>
            {t`Made ${when}, from what Grasp synced from the apps you chose.`}
          </Text>
          {brief.summary.length === 0 && brief.points.length === 0 ? (
            <Text size="sm">{t`This brief has nothing to show you.`}</Text>
          ) : null}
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
          {gapsOf(brief).map((gap) => (
            <Text color="muted" key={gap} size="sm" truncate>
              {gap}
            </Text>
          ))}
        </>
      )}
      <ErrorText>{failure}</ErrorText>
    </section>
  );
};
