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
import type { ReactElement } from "react";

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

/** What renames or recolours an agent: whether core took it. */
export type SaveLook = (
  said: Pick<Partial<Typed>, "name" | "face">
) => Promise<boolean>;

/**
 * An agent's name and look as its card changes them: the colours to draw
 * its Orb in now (a chosen one before core answers), how often it was
 * changed, for the Orb to nod, and its card (`AgentLookCard`).
 */
export const useAgentLook = (
  agent: Pick<Agent, "name" | "face"> | undefined,
  can: boolean,
  save: SaveLook
) => {
  const [open, setOpen] = useState(false);
  const [pickedFace, setPickedFace] = useState<AgentFace>();
  const [nods, setNods] = useState(0);
  const requestRef = useRef(0);
  // The name being typed in the card; kept when Enter is pressed or it closes.
  const [typedName, setTypedName] = useState<string>();

  const rename = async () => {
    const name = typedName?.trim() ?? "";
    setTypedName(undefined);
    if (can && name !== "" && name !== agent?.name && (await save({ name }))) {
      setNods((count) => count + 1);
    }
  };

  const choose = async (face: AgentFace) => {
    if (!can || agent === undefined) {
      return;
    }
    setOpen(false);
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

  const shown = pickedFace ?? agent?.face;
  return {
    open,
    can,
    nods,
    palette: shown === undefined ? undefined : paletteOf({ face: shown }),
    name: typedName ?? agent?.name ?? "",
    handleName: setTypedName,
    handleOpen: (next: boolean) => {
      if (next && !can) {
        return;
      }
      if (!next) {
        void rename();
      }
      setOpen(next);
    },
    onRename: () => {
      setOpen(false);
      void rename();
    },
    onChoose: (face: AgentFace) => {
      void choose(face);
    },
  };
};

/** The card with an agent's name and colours, under `children`, the button that opens it. */
export const AgentLookCard = ({
  look,
  children,
}: {
  look: ReturnType<typeof useAgentLook>;
  children: ReactElement;
}) => {
  const { t } = useLingui();
  const paletteNames = usePaletteNames();
  const [hovered, setHovered] = useState<AgentPalette>();
  const leave = (palette: AgentPalette) => {
    setHovered((current) => (current === palette ? undefined : current));
  };
  return (
    <Popover open={look.open} onOpenChange={look.handleOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side="bottom" align="center">
        <PopoverHeader>
          <PopoverTitle>{t`Name and look`}</PopoverTitle>
        </PopoverHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            look.onRename();
          }}
        >
          <Input
            aria-label={t`Name`}
            maxLength={agentNameMax}
            onValueChange={look.handleName}
            value={look.name}
          />
        </form>
        <fieldset aria-label={t`Colours`} {...stylex.props(styles.grid)}>
          {pickablePalettes.map((palette) => {
            const selected = look.palette === palette;
            const label = paletteNames[palette];
            return (
              <button
                key={palette}
                type="button"
                aria-label={label}
                aria-pressed={selected}
                disabled={!look.can}
                onPointerEnter={() => {
                  setHovered(palette);
                }}
                onPointerLeave={() => {
                  leave(palette);
                }}
                onFocus={() => {
                  setHovered(palette);
                }}
                onBlur={() => {
                  leave(palette);
                }}
                onClick={() => {
                  setHovered(undefined);
                  look.onChoose(faceOf(palette));
                }}
                {...stylex.props(
                  styles.swatch,
                  selected && styles.swatchChosen,
                  focusRing
                )}
              >
                {look.open ? (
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
  save: SaveLook;
}) => {
  const { t } = useLingui();
  const look = useAgentLook(agent, can, save);
  const orb = (
    <AgentOrb
      palette={look.palette ?? paletteOf(agent)}
      size="card"
      live
      state={on ? "idle" : "sleep"}
      nodOn={look.nods > 0 ? String(look.nods) : undefined}
    />
  );
  return first ? (
    orb
  ) : (
    <AgentLookCard look={look}>
      <button
        type="button"
        data-slot="agent-orb-trigger"
        data-nods={String(look.nods)}
        aria-label={t`Change name and look`}
        disabled={!can}
        {...stylex.props(styles.trigger, focusRing)}
      >
        {orb}
      </button>
    </AgentLookCard>
  );
};
