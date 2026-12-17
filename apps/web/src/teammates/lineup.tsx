import type { TeammatePage } from "@grasp-os/shared/teammate-actions";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { orbState } from "./orb-state.ts";
import { styles } from "./styles.ts";
import type { Roster } from "./team.ts";

export const Lineup = ({
  roster,
  selected,
  page,
  admin,
}: {
  roster: Roster;
  selected: string;
  page: TeammatePage;
  admin: boolean;
}) => {
  const [over, setOver] = useState<string>();
  const [glance, setGlance] = useState<{ x: number; y: number }>();
  const wake = (id: string, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    setOver(id);
    setGlance({
      x: rect.left + rect.width / 2,
      y: rect.bottom - rect.width / 2,
    });
  };
  useEffect(() => {
    if (!glance) {
      return nothing;
    }
    const timer = setTimeout(() => {
      setGlance(undefined);
    }, durations.ui);
    return () => {
      clearTimeout(timer);
    };
  }, [glance]);
  const { state } = orbState(page.status === "paused", page.items);
  const sent = page.items.find((item) => item.status === "sent")?.id;
  return (
    <div {...stylex.props(styles.lineup)}>
      {roster.map(({ id, name, palette }) => {
        const hired = id === "nova" && page.hired;
        const awake = id === "greppy" || hired;
        const pointed = over === id;
        const pose = awake || pointed ? "idle" : "sleep";
        const picked = selected === id;
        return (
          <Link
            key={id}
            {...(id === "nova" && !hired && admin
              ? {
                  to: "/teammates/hire/$role" as const,
                  params: { role: "sdr" },
                }
              : { to: "/teammates" as const, search: { who: id } })}
            activeOptions={{ exact: true }}
            aria-current={picked ? "page" : undefined}
            onFocus={(event) => {
              wake(id, event.currentTarget);
            }}
            onPointerEnter={(event) => {
              wake(id, event.currentTarget);
            }}
            onPointerLeave={() => {
              setOver(undefined);
            }}
            onBlur={() => {
              setOver(undefined);
            }}
            {...stylex.props(
              styles.link,
              picked && styles.picked,
              id === "greppy" && styles.separate
            )}
          >
            <span {...stylex.props(styles.name)}>{name}</span>
            <span data-slot={hired ? "teammate-badge" : undefined}>
              <AgentOrb
                size="lg"
                style={styles.orb}
                palette={palette}
                state={hired ? state : pose}
                live={pointed || picked}
                {...(awake && !pointed && glance ? { lookAt: glance } : {})}
                {...(hired ? { nodOn: sent ?? "" } : {})}
              />
            </span>
          </Link>
        );
      })}
    </div>
  );
};
