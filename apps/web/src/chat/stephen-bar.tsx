import { canBuild } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import {
  ArrowLeftIcon,
  BrainIcon,
  Icon,
  CableIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch } from "@tanstack/react-router";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { useReadAgain } from "../teammates/sync.ts";
import { ChatBar } from "./chat-bar.tsx";
import { PillPanel, ReadSources, rows } from "./pill-panel.tsx";

// The bar over a chat with Stephen, as over one with any Soul (soul-bar.tsx):
// the way back to the Souls, and in the middle his head and his name. He is
// Grasp's own, not somebody's Soul: he has no page, no owner and no routines,
// so behind his name is what he does and where he looks things up.

/** The way back from a chat to all Souls. */
export const BackToSouls = () => {
  const { t } = useLingui();
  const label = t`Back to Souls`;
  return (
    <Button aria-label={label} asChild size="icon" variant="ghost">
      <Link aria-label={label} to="/teammates">
        <Icon icon={ArrowLeftIcon} />
      </Link>
    </Button>
  );
};

/** Where he looks things up, each a page of its own. */
const LooksIn = () => {
  const { t } = useLingui();
  const places = [
    {
      to: "/brain",
      icon: BrainIcon,
      name: t`Brain`,
      holds: t`What your company knows`,
    },
    {
      to: "/connectors",
      icon: CableIcon,
      name: t`Connectors`,
      holds: t`Your mail and other apps`,
    },
  ] as const;
  return (
    <SidePanelSection title={t`Where Stephen looks`}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(rows.list)}
      >
        {places.map(({ to, icon, name, holds }) => (
          <li key={to}>
            <Link to={to} {...stylex.props(rows.row, rows.leads, focusRing)}>
              <Icon icon={icon} />
              <span {...stylex.props(rows.name, rows.what, rows.whole)}>
                {name}
              </span>
              <span {...stylex.props(rows.holds)}>{holds}</span>
            </Link>
          </li>
        ))}
      </ul>
    </SidePanelSection>
  );
};

/** Whether the person may make a Soul, as core says it for the page that leads to; not until it has. */
const useMakesSouls = (): boolean => {
  const core = useCore();
  const [makes, setMakes] = useState(false);
  useReadAgain(
    async (signal) => {
      const answer = await loadFromCore(
        core,
        async (session) => await session.teammates.capabilities(),
        signal
      );
      // Where core couldn't say, what it said before stays.
      if (!signal.aborted && answer.state === "ready") {
        setMakes(answer.data.canCreate);
      }
    },
    { onReturn: true },
    "capabilities"
  );
  return makes;
};

export const StephenBar = ({
  menu,
  read,
}: {
  menu?: ReactNode;
  /** What the chat read; nothing before it began. */
  read?: ComponentProps<typeof ReadSources>;
}) => {
  const { t } = useLingui();
  const role = useMatch({ from: "/_shell", shouldThrow: false })?.context
    .identity.role;
  const makes = useMakesSouls();
  const builds = role !== undefined && canBuild(role);
  return (
    <ChatBar back={<BackToSouls />} menu={menu}>
      <PillPanel
        action={
          makes ? (
            <Link search={{ view: "new" }} to="/teammates">
              <Icon icon={PlusIcon} />
              <Trans>New Soul</Trans>
            </Link>
          ) : undefined
        }
        does={
          builds
            ? t`Ask Stephen anything. He looks it up, helps you write, and builds Apps and workflows with you.`
            : t`Ask Stephen anything. He looks it up and helps you write.`
        }
        look="stephen"
        mood="watching"
        name="Stephen"
        role={t`Your Chief of Staff`}
      >
        <LooksIn />
        {read === undefined ? null : <ReadSources {...read} />}
      </PillPanel>
    </ChatBar>
  );
};
