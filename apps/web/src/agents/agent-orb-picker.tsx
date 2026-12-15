import { agentNameMax } from "@grasp-os/shared/agents";
import type { Agent, AgentFace } from "@grasp-os/shared/agents";
import { Input } from "@grasp-os/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import type { Typed } from "./agent-form.tsx";
import { usePaletteNames } from "./agent-look.tsx";
import { AgentOrb } from "./orb/agent-orb.tsx";
import { agentPalettes, faceOf, paletteOf } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";

// The agent's living Orb at the head of its page. For every agent but the
// company's first (whose evergreen look is fixed), pressing the Orb opens a
// floating card right beneath it with its name and its colours, so a person
// can rename it or change its look directly on the page.

/** The palettes any agent but the first may wear: evergreen stays Stephen's. */
const pickablePalettes = agentPalettes.filter(
  (palette) => palette !== "evergreen"
);

const HOVER = media.hover;
const REDUCED = media.reducedMotion;

const styles = stylex.create({
  trigger: {
    display: "inline-grid",
    placeItems: "center",
    padding: space["1"],
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": { default: null, [HOVER]: colors.muted },
      ":is([data-open])": colors.muted,
    },
    cursor: { default: "pointer", ":disabled": "default" },
    transform: {
      default: "none",
      ":hover:not(:disabled)": {
        default: null,
        [HOVER]: { default: "scale(1.04)", [REDUCED]: "none" },
      },
      ":active:not(:disabled)": {
        default: `scale(${size.buttonPressScale})`,
        [REDUCED]: "none",
      },
    },
    transitionProperty: "background-color, transform",
    transitionDuration: `${motionVars.hover}, ${motionVars.press}`,
    transitionTimingFunction: duration.ease,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: space["2"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  swatch: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
    margin: 0,
    paddingBlock: space["1"],
    paddingInline: space["1"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": { default: null, [HOVER]: colors.accent },
    },
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    opacity: { default: 1, ":disabled": size.opacityDisabled },
    transitionProperty: "background-color, border-color, color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  swatchChosen: {
    backgroundColor: colors.muted,
    borderColor: {
      default: colors.borderStrongColor,
      [media.forcedColors]: "Highlight",
    },
    color: colors.foreground,
    fontWeight: font.weightMedium,
  },
  swatchName: {
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export const AgentOrbPicker = ({
  agent,
  first,
  can,
  on,
  save,
}: {
  agent: Agent;
  /** The company's first agent, whose evergreen look is fixed. */
  first: boolean;
  /** Whether the agent may be changed now. */
  can: boolean;
  /** Whether the agent is on (idle) or paused (sleeping). */
  on: boolean;
  save: (said: Partial<Typed>) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const paletteNames = usePaletteNames();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<AgentPalette | null>(null);
  const [pickedFace, setPickedFace] = useState<AgentFace>();
  const [nods, setNods] = useState(0);
  const requestRef = useRef(0);
  // The name being typed in the card; kept when Enter is pressed or it closes.
  const [typedName, setTypedName] = useState<string>();

  if (first) {
    return (
      <AgentOrb
        palette={paletteOf(agent)}
        size="card"
        live
        state={on ? "idle" : "sleep"}
      />
    );
  }

  const displayedFace = pickedFace ?? agent.face;
  const displayedPalette = paletteOf({ face: displayedFace });

  const rename = async () => {
    const name = typedName?.trim() ?? "";
    setTypedName(undefined);
    if (can && name !== "" && name !== agent.name && (await save({ name }))) {
      setNods((count) => count + 1);
    }
  };

  const choose = async (face: AgentFace) => {
    if (!can) {
      return;
    }
    setOpen(false);
    setHovered(null);
    const typed = typedName?.trim() ?? "";
    const name = typed === "" ? agent.name : typed;
    setTypedName(undefined);
    if (face === agent.face && name === agent.name) {
      return;
    }
    const id = requestRef.current + 1;
    requestRef.current = id;
    setPickedFace(face);
    let ok = false;
    try {
      ok = await save({ face, name });
    } catch {
      ok = false;
    }
    if (requestRef.current === id) {
      setPickedFace(undefined);
      if (ok) {
        setNods((count) => count + 1);
      }
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && !can) {
          return;
        }
        if (!next) {
          setHovered(null);
          void rename();
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="agent-orb-trigger"
          data-nods={String(nods)}
          aria-label={t`Change name and look`}
          disabled={!can}
          {...stylex.props(styles.trigger, focusRing)}
        >
          <AgentOrb
            palette={displayedPalette}
            size="card"
            live
            state={on ? "idle" : "sleep"}
            nodOn={nods > 0 ? String(nods) : undefined}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="center">
        <PopoverHeader>
          <PopoverTitle>{t`Name and look`}</PopoverTitle>
        </PopoverHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setOpen(false);
            void rename();
          }}
        >
          <Input
            aria-label={t`Name`}
            maxLength={agentNameMax}
            onValueChange={setTypedName}
            value={typedName ?? agent.name}
          />
        </form>
        <fieldset aria-label={t`Colours`} {...stylex.props(styles.grid)}>
          {pickablePalettes.map((palette) => {
            const face = faceOf(palette);
            const selected = displayedPalette === palette;
            const label = paletteNames[palette];
            return (
              <button
                key={palette}
                type="button"
                aria-label={label}
                aria-pressed={selected}
                disabled={!can}
                onPointerEnter={() => {
                  setHovered(palette);
                }}
                onPointerLeave={() => {
                  setHovered((current) =>
                    current === palette ? null : current
                  );
                }}
                onFocus={() => {
                  setHovered(palette);
                }}
                onBlur={() => {
                  setHovered((current) =>
                    current === palette ? null : current
                  );
                }}
                onClick={() => {
                  void choose(face);
                }}
                {...stylex.props(
                  styles.swatch,
                  selected && styles.swatchChosen,
                  focusRing
                )}
              >
                {open ? (
                  <AgentOrb
                    palette={palette}
                    size="sm"
                    live={hovered === palette}
                  />
                ) : null}
                <span {...stylex.props(styles.swatchName)}>{label}</span>
              </button>
            );
          })}
        </fieldset>
      </PopoverContent>
    </Popover>
  );
};
