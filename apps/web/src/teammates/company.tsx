import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { folded } from "../folded.ts";
import { GetSoul } from "./get-soul.tsx";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { NotAll } from "./parts.tsx";
import { QuietRow, QuietRows, QuietSection } from "./quiet-rows.tsx";
import { CARDS, SoulCards, toMeet } from "./soul-cards.tsx";

// The company's Souls: a few to meet, then every one, or those a search
// finds. Each leads to its page, and one its owner shared can be got.

const styles = stylex.create({
  parts: { gap: "2.75rem" },
});

/** Why there is nobody in the list. */
const NoneFound = ({ sought, whole }: { sought: boolean; whole: boolean }) => {
  if (!sought) {
    return <Trans>Nobody here has a Soul yet.</Trans>;
  }
  return whole ? (
    <Trans>No Soul fits. Try other words.</Trans>
  ) : (
    <Trans>None of these fits. Show more to look further.</Trans>
  );
};

/** What it does, in its owner's words where it is shared. */
const aboutOf = ({ shared, role }: Teammate): string =>
  shared?.description ?? role;

/** One of them: it leads to its page, and can be got where it is shared. */
export const CompanySoul = ({
  teammate,
  meta,
  mood,
  canGet,
}: {
  teammate: Teammate;
  meta?: string;
  mood: Mood;
  canGet: boolean;
}) => {
  const { teammateId, name, shared } = teammate;
  return (
    <QuietRow
      action={
        canGet && shared !== null ? (
          <GetSoul blueprint={shared.id} name={name} place="row" />
        ) : undefined
      }
      meta={meta}
      mood={mood}
      name={name}
      roomy
      soul={teammate}
      to={{ to: "/teammates", search: { item: teammateId } }}
      words={aboutOf(teammate)}
    />
  );
};

export const Company = ({
  teammates,
  whole,
  more,
  canGet,
  sought,
  you,
  moodOf,
}: {
  teammates: readonly Teammate[];
  /** They are all of them: only then are they counted, and does finding none mean there is none. */
  whole: boolean;
  /** The way to the next page of them. */
  more: ReactNode;
  /** The person may have Souls of their own. */
  canGet: boolean;
  sought: string;
  you: string;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const words = folded(sought.trim());
  const whose = ({ ownerName }: Teammate) => ownerName ?? t`No owner`;
  const found = teammates.filter((teammate) =>
    folded(
      [teammate.name, teammate.role, aboutOf(teammate), whose(teammate)].join(
        " "
      )
    ).includes(words)
  );
  const rows = (
    <QuietRows>
      {found.map((teammate) => (
        <CompanySoul
          canGet={canGet && teammate.ownerId !== you}
          key={teammate.teammateId}
          // One with no owner is paused until it has one: that is what to know.
          meta={
            teammate.state === "paused" && teammate.ownerId !== null
              ? t`Paused`
              : whose(teammate)
          }
          mood={moodOf(teammate)}
          teammate={teammate}
        />
      ))}
    </QuietRows>
  );
  if (found.length === 0) {
    return (
      <>
        {whole || teammates.length > 0 ? (
          <Text as="p" color="muted" size="sm">
            <NoneFound sought={words !== ""} whole={whole} />
          </Text>
        ) : null}
        {more}
      </>
    );
  }
  if (words !== "") {
    return (
      <>
        {rows}
        {whole ? null : <NotAll count={teammates.length} />}
        {more}
      </>
    );
  }
  const met = toMeet(teammates, you);
  return (
    <div {...stylex.props(look.stack, styles.parts)}>
      {met.length === CARDS && teammates.length > CARDS ? (
        <SoulCards canGet={canGet} teammates={met} />
      ) : null}
      <QuietSection
        count={whole ? teammates.length : undefined}
        name={t`All Souls`}
      >
        {rows}
        {more}
      </QuietSection>
    </div>
  );
};

/** What else a Soul's owner shares, under it while there is nothing of the person's own there. */
export const MoreFrom = ({
  owner,
  souls,
  canGet,
}: {
  owner: string;
  souls: readonly Teammate[];
  canGet: boolean;
}) => {
  const { t } = useLingui();
  return (
    <QuietSection name={t`More from ${owner}`}>
      <QuietRows>
        {souls.map((teammate) => (
          <CompanySoul
            canGet={canGet}
            key={teammate.teammateId}
            mood="watching"
            teammate={teammate}
          />
        ))}
      </QuietRows>
    </QuietSection>
  );
};
