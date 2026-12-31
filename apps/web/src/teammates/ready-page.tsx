import { designOf } from "@grasp-os/souls/design";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useLocation } from "@tanstack/react-router";

import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { Unread } from "./pages.tsx";
import { QuietSection, SeeAll } from "./quiet-rows.tsx";
import type { Ready } from "./ready.ts";
import { RoundSoul, RoundSouls } from "./round-souls.tsx";

// The ready-made Souls somebody can still take: a few of them on the company's
// page, by what each is for, and all of them on a page of their own, where each
// says what it does. A press on one opens its chat, where it can be added.

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The person came to the ready-made Souls from their own. */
    fromMine?: true;
  }
}

/** So many stand on the company's page: a row of them, or two on a phone. */
const SOME = 6;

const styles = stylex.create({
  all: { paddingBlock: { default: space["10"], [media.maxSm]: space["6"] } },
});

const leadsTo = ({ id }: Ready) =>
  ({ to: "/teammates", search: { view: "new", ready: id } }) as const;

/** The first of `ready`, and the way to the others; or, `whole`, all of them. */
export const ReadySection = ({
  ready,
  whole = false,
}: {
  /** Undefined where it isn't known which the person has. */
  ready: readonly Ready[] | undefined;
  whole?: boolean;
}) => {
  const { t } = useLingui();
  const name = t`Ready-made Souls`;
  if (ready === undefined) {
    return (
      <QuietSection name={name}>
        <Unread />
      </QuietSection>
    );
  }
  const shown = whole ? ready : ready.slice(0, SOME);
  return ready.length === 0 ? null : (
    <QuietSection
      count={ready.length}
      end={
        shown.length < ready.length ? (
          <SeeAll
            of={name}
            to={{ to: "/teammates", search: { view: "ready" } }}
          />
        ) : undefined
      }
      name={name}
    >
      <RoundSouls few label={name}>
        {shown.map((soul) => (
          <RoundSoul
            chosen="few"
            design={designOf(soul.look)}
            key={soul.id}
            line={soul.role}
            name={soul.name}
            to={leadsTo(soul)}
          />
        ))}
      </RoundSouls>
    </QuietSection>
  );
};

/** All of them. */
export const ReadyPage = ({
  ready,
}: {
  ready: readonly Ready[] | undefined;
}) => {
  const { t } = useLingui();
  const fromMine = useLocation({ select: ({ state }) => state.fromMine });
  return (
    <>
      <BackRow>
        <BackPill
          label={t`Souls`}
          render={(words) => (
            <Link
              aria-label={t`Back to Souls`}
              search={fromMine === true ? {} : { view: "company" }}
              to="/teammates"
            >
              {words}
            </Link>
          )}
          style={calmPageStyles.backPill}
        />
      </BackRow>
      <AppShellPage>
        <PageHeader title={t`Ready-made Souls`} />
        <div {...stylex.props(styles.all)}>
          {ready === undefined ? (
            <Unread />
          ) : (
            <RoundSouls label={t`Ready-made Souls`}>
              {ready.map((soul) => (
                <RoundSoul
                  chosen="wide"
                  design={designOf(soul.look)}
                  key={soul.id}
                  line={soul.about}
                  name={soul.name}
                  to={leadsTo(soul)}
                />
              ))}
            </RoundSouls>
          )}
        </div>
      </AppShellPage>
    </>
  );
};
