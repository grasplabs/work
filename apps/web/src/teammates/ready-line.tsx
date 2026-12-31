import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import { useReady } from "./ready.ts";
import { RoundSoul, RoundSouls } from "./round-souls.tsx";

// The ready-made Souls somebody can still take: under their own only a quiet
// line with a few heads, which leads to the page they all stand on.

type ReadySouls = ReturnType<typeof useReady>;

/** So many heads stand before the line. */
const HEADS = 5;

const styles = stylex.create({
  // The head comes out of it, as those of the larger ones do.
  head: {
    position: "relative",
    display: "grid",
    placeItems: "end center",
    flexShrink: 0,
    width: { default: "2.5rem", [media.maxSm]: "2rem" },
    height: { default: "2.5rem", [media.maxSm]: "2rem" },
    borderRadius: "50%",
    backgroundColor: colors.accent,
  },
  over: {
    width: "96%",
    height: "96%",
    marginBlockEnd: "14%",
  },
  line: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: { default: space["4"], [media.maxSm]: space["3"] },
    width: "fit-content",
    maxWidth: "100%",
    minHeight: size.tapTarget,
    marginInline: "auto",
    borderRadius: radius.full,
    color: colors.foreground,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    textDecorationLine: "none",
  },
  // Up to four of them on a phone, yielding room to longer labels.
  heads: {
    display: "flex",
    minWidth: 0,
    gap: space["2"],
    maxWidth: { default: null, [media.maxSm]: "9.5rem" },
    overflowX: "clip",
  },
  words: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  all: { paddingBlock: { default: space["10"], [media.maxSm]: space["6"] } },
});

/** The head of a Soul coming out of a small circle. */
const RoundHead = ({ look: looks }: { look: Look }) => (
  <span {...stylex.props(styles.head)}>
    <span {...stylex.props(styles.over)}>
      <SoulHead look={looks} size="fill" />
    </span>
  </span>
);

export const ReadyLine = ({ ready }: { ready: ReadySouls }) => {
  const count = ready.length;
  return count === 0 ? null : (
    <Link
      search={{ view: "ready" }}
      to="/teammates"
      {...stylex.props(styles.line, focusRing)}
    >
      <span {...stylex.props(styles.heads)}>
        {ready.slice(0, HEADS).map((soul) => (
          <RoundHead key={soul.id} look={soul.look} />
        ))}
      </span>
      <span {...stylex.props(styles.words)}>
        {plural(count, {
          one: "# ready-made Soul",
          other: "# ready-made Souls",
        })}
        <Icon icon={ArrowRightIcon} />
      </span>
    </Link>
  );
};

/** All of them. A press on one opens its chat, where it can be added. */
export const ReadyPage = ({ mine }: { mine: readonly Teammate[] }) => {
  const { t } = useLingui();
  const ready = useReady(mine);
  return (
    <>
      <BackRow>
        <BackPill
          label={t`Souls`}
          render={(words) => (
            <Link aria-label={t`Back to Souls`} to="/teammates">
              {words}
            </Link>
          )}
          style={calmPageStyles.backPill}
        />
      </BackRow>
      <AppShellPage>
        <PageHeader title={t`Ready-made Souls`} />
        <div {...stylex.props(styles.all)}>
          <RoundSouls label={t`Ready-made Souls`}>
            {ready.map(({ id, name, about, look: looks }) => (
              <RoundSoul
                design={designOf(looks)}
                key={id}
                line={about}
                name={name}
                to={{ to: "/teammates", search: { view: "new", ready: id } }}
                wide
              />
            ))}
          </RoundSouls>
        </div>
      </AppShellPage>
    </>
  );
};
