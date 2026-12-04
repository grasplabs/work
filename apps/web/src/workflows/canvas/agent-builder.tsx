import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  FileIcon,
  Icon,
  ListIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { AgentCard } from "./agent-card.tsx";
import type { AgentSpec } from "./agent-card.tsx";
import { AppMark } from "./app-mark.tsx";
import { Orb, orbHues, orbs } from "./orbs.tsx";
import type { OrbHue } from "./orbs.tsx";
import { ModelPicker, providerLogo, useModels } from "./step-editor.tsx";

// The agent builder (concept/workflow-canvas only): making an agent starts
// with its face. A carousel of Damsko's lights as large orbs, the chosen one
// in the middle with a play control that sets its light moving, its
// neighbours smaller and fading; arrows and the arrow keys turn it. Under
// it the light's name and what it is like, then the colours. Beside it, a
// calm form (name, what it does, model, sources, tools, fields) and the
// agent card it makes, live, in Referentie or Inkt.

// The chosen orb's size, Orb's "huge" (orbs.tsx: 176px). Damsko has no size
// token this large (its largest, avatarXl, is 64px).
const ORB = "176px";
// The carousel: the orb, its inset above and the room below for the arrows.
const CAROUSEL = `calc(${ORB} + ${space["4"]} + ${space["10"]})`;
// The light's line under it, a short measure. Damsko has no measure token this wide.
const CAPTION_MEASURE = "26rem";
// Where the orb's centre stands: its inset above plus half the orb.
const ORB_CENTRE = `calc(${space["4"]} + ${ORB} / 2)`;

const styles = stylex.create({
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "minmax(0, 1.2fr) minmax(0, 1fr)",
    },
    gap: space["8"],
    padding: { default: space["6"], [media.md]: space["10"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    minWidth: 0,
  },
  // The carousel: the orbs in a row, the chosen one in the middle.
  carousel: { position: "relative", height: CAROUSEL },
  // The orbs' track: they fade towards its ends; the controls stand over it, unfaded.
  track: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    maskImage:
      "linear-gradient(90deg, transparent, black 18%, black 82%, transparent)",
  },
  slide: {
    position: "absolute",
    insetBlockStart: space["4"],
    insetInlineStart: "50%",
    marginInlineStart: `calc(${ORB} / -2)`,
    width: ORB,
    height: ORB,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: "transparent",
    cursor: "pointer",
    transitionProperty: "transform, opacity, filter",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  play: {
    position: "absolute",
    insetBlockStart: ORB_CENTRE,
    insetInlineStart: "50%",
    translate: "-50% -50%",
    zIndex: 5,
  },
  arrows: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: ORB_CENTRE,
    display: "flex",
    justifyContent: "space-between",
    translate: "0 -50%",
    pointerEvents: "none",
  },
  arrow: { pointerEvents: "auto" },
  caption: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
    textAlign: "center",
  },
  lightName: {
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
  },
  lightLine: {
    maxWidth: CAPTION_MEASURE,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "balance",
  },
  swatches: { display: "flex", justifyContent: "center" },
  form: {
    padding: space["5"],
    borderRadius: `calc(${radius.lg} + ${space["5"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
  preview: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    alignSelf: "start",
    position: { default: "static", [media.lg]: "sticky" },
    insetBlockStart: space["6"],
  },
  ink: {
    padding: space["6"],
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.background,
  },
});

const slideAt = stylex.create({
  offset: (offset: number) => ({
    transform: `translateX(${String(offset * 150)}px) scale(${String(
      [1, 0.6, 0.36][Math.min(Math.abs(offset), 2)] ?? 0.36
    )})`,
    opacity: [1, 0.55, 0.25][Math.min(Math.abs(offset), 2)] ?? 0,
    filter: offset === 0 ? "none" : `blur(${String(Math.abs(offset))}px)`,
    zIndex: 3 - Math.abs(offset),
  }),
});

/** What each light is like, in the page's language. */
const useLines = (): Record<string, string> => {
  const { t } = useLingui();
  return {
    door: t`Warm light with a bright core, falling through a door.`,
    glass: t`The light seen through upright reeds of glass.`,
    bloom: t`A soft bloom over deep colour, like a switch turned on.`,
    approve: t`Deep and calm, with a sheen that passes over it.`,
    working: t`Beams of light that circle while it works.`,
    texture: t`Light from one corner, seen through fine pixels.`,
    silk: t`Soft folds of colour in a grid of dots.`,
    embers: t`Light rising from a dark foot, in small squares.`,
  };
};

/** A count to add to: its icon, its name, how many, and a press for one more. */
const Count = ({
  icon,
  title,
  description,
  onAdd,
}: {
  icon: typeof FileIcon;
  title: string;
  description: string;
  onAdd: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Item size="xs">
      <ItemMedia variant="icon">
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{description}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button onClick={onAdd} size="xs" variant="ghost">
          <Icon icon={PlusIcon} />
          {t`Add`}
        </Button>
      </ItemActions>
    </Item>
  );
};

/** The builder. */
export const AgentBuilder = () => {
  const { t, i18n } = useLingui();
  const lines = useLines();
  const models = useModels();
  const [at, setAt] = useState(0);
  const [hue, setHue] = useState<OrbHue>("mint");
  const [playing, setPlaying] = useState(false);
  const [name, setName] = useState(t`Invoice reader`);
  const [purpose, setPurpose] = useState(
    t`Reads the invoice and pulls out the supplier, amounts and VAT.`
  );
  const [model, setModel] = useState("mistral-small");
  const [picking, setPicking] = useState(false);
  const [sources, setSources] = useState(1);
  const [tools, setTools] = useState(0);
  const [fields, setFields] = useState(3);
  const [ink, setInk] = useState(false);
  const light = orbs[at] ?? orbs[0];
  const chosen = models.find((each) => each.id === model) ?? models[0];
  const turn = (by: number) => {
    setAt((now) => (now + by + orbs.length) % orbs.length);
  };
  const keys = (event: ReactKeyboardEvent) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      turn(event.key === "ArrowLeft" ? -1 : 1);
    }
  };
  if (light === undefined || chosen === undefined) {
    return null;
  }
  const spec: AgentSpec = {
    id: "new",
    kind: tools > 0 ? "agent" : "ai",
    orb: light.id,
    hue,
    name: name === "" ? t`New agent` : name,
    subtitle: tools > 0 ? t`Agent` : t`AI step`,
    purpose,
    state: "active",
    model: { name: chosen.name, app: providerLogo[chosen.provider] },
    sources,
    outputs: tools > 0 ? tools : fields,
  };
  return (
    <div data-builder="" {...stylex.props(styles.board)}>
      <div {...stylex.props(styles.column)}>
        <div {...stylex.props(styles.carousel)}>
          <div {...stylex.props(styles.track)}>
            {orbs.map((each, index) => {
              let offset = index - at;
              if (offset > orbs.length / 2) {
                offset -= orbs.length;
              }
              if (offset < -orbs.length / 2) {
                offset += orbs.length;
              }
              return (
                <button
                  aria-label={i18n._(each.name)}
                  aria-pressed={offset === 0}
                  key={each.id}
                  onClick={() => {
                    setAt(index);
                  }}
                  onKeyDown={keys}
                  tabIndex={offset === 0 ? 0 : -1}
                  type="button"
                  {...stylex.props(styles.slide, slideAt.offset(offset))}
                >
                  <Orb
                    hue={hue}
                    orb={each.id}
                    running={playing && offset === 0}
                    size="huge"
                  />
                </button>
              );
            })}
          </div>
          <span {...stylex.props(styles.play)}>
            <Button
              aria-label={
                playing ? t`Hold the light still` : t`Let the light move`
              }
              aria-pressed={playing}
              onClick={() => {
                setPlaying((now) => !now);
              }}
              onKeyDown={keys}
              size="icon"
              variant="outline"
            >
              <Icon icon={playing ? PauseIcon : PlayIcon} />
            </Button>
          </span>
          <div {...stylex.props(styles.arrows)}>
            <span {...stylex.props(styles.arrow)}>
              <Button
                aria-label={t`Previous light`}
                onClick={() => {
                  turn(-1);
                }}
                size="icon-sm"
                variant="outline"
              >
                <Icon icon={ArrowLeftIcon} />
              </Button>
            </span>
            <span {...stylex.props(styles.arrow)}>
              <Button
                aria-label={t`Next light`}
                onClick={() => {
                  turn(1);
                }}
                size="icon-sm"
                variant="outline"
              >
                <Icon icon={ArrowRightIcon} />
              </Button>
            </span>
          </div>
        </div>
        <div aria-live="polite" {...stylex.props(styles.caption)}>
          <span {...stylex.props(styles.lightName)}>{i18n._(light.name)}</span>
          <span {...stylex.props(styles.lightLine)}>{lines[light.id]}</span>
        </div>
        <div {...stylex.props(styles.swatches)}>
          <ToggleGroup
            aria-label={t`Colour`}
            onValueChange={(next) => {
              const found = orbHues.find((each) => each.id === next[0]);
              if (found !== undefined) {
                setHue(found.id);
              }
            }}
            size="sm"
            value={[hue]}
          >
            {orbHues.map((each) => (
              <ToggleGroupItem
                aria-label={i18n._(each.name)}
                key={each.id}
                value={each.id}
              >
                <Orb hue={each.id} orb={light.id} size="sm" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div {...stylex.props(styles.form)}>
          <FieldGroup>
            <Field name="name">
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input onValueChange={setName} value={name} />
            </Field>
            <Field name="purpose">
              <FieldLabel>{t`What it does`}</FieldLabel>
              <Textarea
                autoResize
                onValueChange={setPurpose}
                rows={2}
                value={purpose}
              />
            </Field>
            <ItemGroup aria-label={t`What it uses`}>
              <Item size="xs">
                <ItemMedia variant="icon">
                  <AppMark app={providerLogo[chosen.provider]} size="xs" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{chosen.name}</ItemTitle>
                  <ItemDescription>{chosen.hint}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    onClick={() => {
                      setPicking(true);
                    }}
                    size="xs"
                    variant="ghost"
                  >
                    {t`Change model`}
                  </Button>
                </ItemActions>
              </Item>
              <Count
                description={plural(sources, {
                  one: "# source",
                  other: "# sources",
                })}
                icon={FileIcon}
                onAdd={() => {
                  setSources((now) => now + 1);
                }}
                title={t`Sources`}
              />
              <Count
                description={plural(tools, { one: "# tool", other: "# tools" })}
                icon={WrenchIcon}
                onAdd={() => {
                  setTools((now) => now + 1);
                }}
                title={t`Tools`}
              />
              <Count
                description={plural(fields, {
                  one: "# field",
                  other: "# fields",
                })}
                icon={ListIcon}
                onAdd={() => {
                  setFields((now) => now + 1);
                }}
                title={t`Fields it returns`}
              />
            </ItemGroup>
          </FieldGroup>
        </div>
      </div>
      <div {...stylex.props(styles.preview)}>
        <ToggleGroup
          aria-label={t`The card's look`}
          onValueChange={(next) => {
            setInk(next[0] === "ink");
          }}
          size="sm"
          value={[ink ? "ink" : "light"]}
        >
          <ToggleGroupItem value="light">{t`Reference`}</ToggleGroupItem>
          <ToggleGroupItem value="ink">{t`Ink`}</ToggleGroupItem>
        </ToggleGroup>
        <div {...stylex.props(ink && styles.ink)}>
          <AgentCard dark={ink} running={playing} spec={spec} />
        </div>
      </div>
      <ModelPicker
        model={model}
        onOpenChange={setPicking}
        onPick={(next) => {
          setModel(next);
        }}
        open={picking}
      />
    </div>
  );
};
