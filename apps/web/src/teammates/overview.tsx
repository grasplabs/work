import type {
  Public as Teammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { WaitingDraft } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Unread } from "./pages.tsx";
import { Heroes, Section, TeammateRows } from "./parts.tsx";
import { RequestRows, WaitingRows } from "./work-rows.tsx";

// What Teammates opens on: with none yet, what one is and the three to
// begin with; with some, the work that waits first, then who does it.

const styles = stylex.create({
  // The button's words go before the page's name does.
  label: {
    display: {
      default: "inline",
      "@container agents (width < 44rem)": "none",
    },
  },
  first: {
    alignItems: "center",
    gap: space["6"],
    paddingBlockStart: { default: space["12"], [media.maxSm]: space["2"] },
  },
  make: { width: "100%" },
  lead: {
    margin: 0,
    textAlign: "center",
    textWrap: "balance",
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    color: colors.foreground,
  },
});

/** Makes a teammate, from the bar of any page about them. */
export const NewTeammate = () => {
  const { t } = useLingui();
  return (
    <Button asChild size="sm" variant="outline">
      <Link
        aria-label={t`New teammate`}
        search={{ view: "new" }}
        to="/teammates"
      >
        <Icon icon={PlusIcon} />
        <span {...stylex.props(styles.label)}>
          <Trans>New teammate</Trans>
        </span>
      </Link>
    </Button>
  );
};

/** What waits to be checked, as the frame last read it. */
export interface Waits {
  drafts: readonly WaitingDraft[];
  /** Core couldn't say it just now: none in the list doesn't mean none. */
  failed: boolean;
  /** More wait than are listed. */
  more: boolean;
}

const ToCheck = ({
  waiting: { drafts, failed, more },
  you,
}: {
  waiting: Waits;
  you: string;
}) => {
  if (failed && drafts.length === 0) {
    return (
      <Unread>
        <Trans>What waits couldn’t be read just now.</Trans>
      </Unread>
    );
  }
  return drafts.length === 0 ? (
    <Text as="p" color="muted" size="sm">
      <Trans>Nothing to check right now.</Trans>
    </Text>
  ) : (
    <>
      <WaitingRows drafts={drafts} you={you} />
      {failed ? (
        <Text as="p" color="muted" size="sm">
          <Trans>Some replies couldn’t be loaded.</Trans>
        </Text>
      ) : null}
      {more && !failed ? (
        <Text as="p" color="muted" size="sm">
          <Trans>More wait. They come up as you finish these.</Trans>
        </Text>
      ) : null}
    </>
  );
};

export const Overview = ({
  mine,
  moreMine,
  others,
  moreOthers,
  waiting,
  requests,
  moreRequests,
  you,
  canCreate,
  moodOf,
}: {
  mine: readonly Teammate[];
  /** The way to the rest of them; none where these are all. */
  moreMine: ReactNode;
  /** Colleagues' teammates, which can be given work too. */
  others: readonly Teammate[];
  /** In place of theirs, where they couldn't be read. */
  moreOthers: ReactNode;
  waiting: Waits;
  requests: readonly OwnRequest[];
  moreRequests: ReactNode;
  you: string;
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const none = mine.length === 0 && moreMine === null;
  const alone = others.length === 0 && moreOthers === null;
  return (
    <>
      <PageBar
        actions={canCreate && !none ? <NewTeammate /> : undefined}
        back={false}
        title={t`Teammates`}
      />
      <div {...stylex.props(pageStyles.scroll)}>
        <div {...stylex.props(look.stack, pageStyles.wide)}>
          {none ? (
            <div {...stylex.props(look.stack, styles.first)}>
              <p {...stylex.props(styles.lead)}>
                <Trans>
                  A teammate writes replies for you. You check and send them.
                </Trans>
              </p>
              {canCreate && alone ? <Heroes /> : null}
              {canCreate && !alone ? (
                <div {...stylex.props(styles.make)}>
                  <Section name={t`Make your own`}>
                    <Heroes fresh />
                  </Section>
                </div>
              ) : null}
              {!canCreate && alone ? (
                <Text as="p" color="muted" size="sm">
                  <Trans>Nobody here has a teammate yet.</Trans>
                </Text>
              ) : null}
            </div>
          ) : (
            <Section name={t`To check`}>
              <ToCheck waiting={waiting} you={you} />
            </Section>
          )}
          {none ? null : (
            <Section name={t`Your teammates`}>
              <TeammateRows moodOf={moodOf} teammates={mine} you={you} />
              {moreMine}
            </Section>
          )}
          {requests.length === 0 && moreRequests === null ? null : (
            <Section name={t`Your requests`}>
              <RequestRows requests={requests} />
              {moreRequests}
            </Section>
          )}
          {alone ? null : (
            <Section name={t`Colleagues’ teammates`}>
              <TeammateRows moodOf={moodOf} teammates={others} you={you} />
              {moreOthers}
            </Section>
          )}
        </div>
      </div>
    </>
  );
};
