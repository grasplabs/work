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

import type { WaitingDraft } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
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

export const Overview = ({
  mine,
  others,
  waiting,
  requests,
  you,
  canCreate,
  moodOf,
}: {
  mine: readonly Teammate[];
  /** Colleagues' teammates, which can be given work too. */
  others: readonly Teammate[];
  waiting: readonly WaitingDraft[];
  requests: readonly OwnRequest[];
  you: string;
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const none = mine.length === 0;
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
              {canCreate ? <Heroes /> : null}
              {!canCreate && others.length === 0 ? (
                <Text as="p" color="muted" size="sm">
                  <Trans>Nobody here has a teammate yet.</Trans>
                </Text>
              ) : null}
            </div>
          ) : (
            <Section name={t`To check`}>
              {waiting.length === 0 ? (
                <Text as="p" color="muted" size="sm">
                  <Trans>Nothing to check right now.</Trans>
                </Text>
              ) : (
                <WaitingRows you={you} drafts={waiting} />
              )}
            </Section>
          )}
          {none ? null : (
            <Section name={t`Your teammates`}>
              <TeammateRows moodOf={moodOf} teammates={mine} you={you} />
            </Section>
          )}
          {requests.length === 0 ? null : (
            <Section name={t`Your requests`}>
              <RequestRows requests={requests} />
            </Section>
          )}
          {others.length === 0 ? null : (
            <Section name={t`Colleagues’ teammates`}>
              <TeammateRows moodOf={moodOf} teammates={others} you={you} />
            </Section>
          )}
        </div>
      </div>
    </>
  );
};
