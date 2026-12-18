import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useMediaQuery } from "../use-media-query.ts";
import type { Anchor, Library, LibraryRef, Peak, Terrain } from "./contract.ts";
import { explore } from "./island-camera.ts";
import type { Projection } from "./island-engine.ts";
import { islandEngine } from "./island-engine.ts";
import { surface } from "./island-terrain.ts";
import type { Surface, Summit } from "./island-terrain.ts";

const styles = stylex.create({
  view: {
    position: "relative",
    width: "100%",
    height: "100%",
    minHeight: 280,
    overflow: "hidden",
    backgroundColor: colors.sidebarCard,
    touchAction: "none",
    userSelect: "none",
    cursor: { default: "grab", ":active": "grabbing" },
  },
  layer: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    color: colors.pine,
    maskImage: "linear-gradient(to bottom, transparent, black 5%)",
    pointerEvents: "none",
  },
  ghost: { opacity: 0 },
  label: {
    position: "absolute",
    top: 0,
    left: 0,
    maxWidth: "min(220px, 30%)",
    paddingInline: space[1],
    paddingBlock: space[1],
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    cursor: "pointer",
    borderRadius: radius.md,
    backgroundColor: `color-mix(in oklch, ${colors.sidebarCard} 86%, transparent)`,
    boxShadow: `0 0 9px 5px ${colors.sidebarCard}`,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  hover: { zIndex: 1, color: colors.pine },
  detail: { fontSize: font.textXs, fontWeight: font.weightNormal },
  list: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space[2],
    padding: space[4],
  },
  row: { padding: space[2], cursor: "pointer" },
});

type Engine = ReturnType<typeof islandEngine>;
interface IslandProps {
  library: Library;
  /** The folders zoomed into, outermost first: none shows the whole island. */
  path: readonly string[];
  /** A step in or out. The caller keeps `path`, so the address can. */
  onNavigate: (path: string[]) => void;
  onOpenRef: (ref: LibraryRef) => void;
}

interface Label {
  peak: Peak;
  point: Summit;
  parent?: string;
}

const labelsFor = async (library: Library, data: Terrain, mesh: Surface) => {
  const labels: Label[] = mesh.labels.flatMap((point, index) => {
    const peak = data.peaks[index];
    return peak ? [{ peak, point }] : [];
  });
  const next = data.lod + 1;
  if (next !== 1 && next !== 2) {
    return labels;
  }
  const groups = await Promise.all(
    labels.map(async ({ peak, point }) => {
      const children = await library.terrain(
        "company",
        peak.id,
        next,
        data.revision
      );
      return children.peaks.map((child) => {
        const x = point.x + (child.anchor.x - 0.5) * 0.32;
        const y = point.y + (child.anchor.y - 0.5) * 0.32;
        return {
          peak: child,
          point: { x, y, z: mesh.elevation(x, y) },
          parent: peak.id,
        };
      });
    })
  );
  return [...labels, ...groups.flat()];
};

// Measure on layout changes only. Project labels in the camera's frame,
// with first claim on space going to the main ridges.
const layout = (host: HTMLElement, labels: Label[]) => {
  const buttons = [...host.querySelectorAll("button")].map((button, i) => ({
    button,
    label: labels[i],
    width: button.offsetWidth,
    height: button.offsetHeight,
  }));
  return (view: Projection) => {
    const placed: DOMRect[] = [];
    for (const { button, label, width, height } of buttons) {
      if (!label) {
        continue;
      }
      const { x, y, z } = label.point;
      const p = view.project(x, y, z);
      const left = p.x - width / 2;
      const top = p.y - height - 9;
      const opacity =
        label.parent === undefined
          ? 1
          : Math.min(1, Math.max(0, (view.camera.zoom - 1.65) * 1.5));
      const fade = Math.min(
        1,
        Math.max(
          0,
          Math.min(
            left,
            top,
            view.width - left - width,
            view.height - top - height
          ) / 18
        )
      );
      let shown = false;
      if (opacity * fade > 0) {
        for (const offset of [0, -1, 1, -2, 2]) {
          const row = top + offset * (height + 14);
          if (
            row < 4 ||
            row + height > view.height - 4 ||
            placed.some(
              (other) =>
                other.right + 15 > left &&
                left + width + 15 > other.left &&
                other.bottom + 10 > row &&
                row + height + 10 > other.top
            )
          ) {
            continue;
          }
          placed.push(new DOMRect(left, row, width, height));
          button.style.transform = `translate(${left}px,${row}px)`;
          button.style.opacity = String(opacity * fade);
          shown = true;
          break;
        }
      }
      button.style.visibility = shown ? "visible" : "hidden";
    }
  };
};

const zoom = (
  target: HTMLCanvasElement,
  previous: HTMLCanvasElement,
  center: Anchor,
  inward: boolean
) => {
  const x = center.x - target.clientWidth / 2;
  const y = center.y - target.clientHeight / 2;
  const full = { opacity: 1, transform: "none" };
  const close = {
    opacity: 0,
    transform: `translate(${-x * 0.65}px,${-y * 0.65}px) scale(1.55)`,
  };
  const far = {
    opacity: 0,
    transform: `translate(${x * 0.65}px,${y * 0.65}px) scale(.62)`,
  };
  const timing = {
    duration: 280,
    easing:
      getComputedStyle(target).getPropertyValue("--damsko-ease").trim() ||
      "ease-out",
  };
  return [
    previous.animate([full, inward ? close : far], timing),
    target.animate([inward ? far : close, full], timing),
  ];
};

export const IslandView = ({
  library,
  path,
  onNavigate,
  onOpenRef,
}: IslandProps) => {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<HTMLCanvasElement>(null);
  const previous = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [terrain, setTerrain] = useState<
    Terrain & { region: string | null; mesh?: Surface; labels: Label[] }
  >();
  const [error, setError] = useState<Error>();
  const [hover, setHover] = useState(-1);
  const forced = useMediaQuery("(forced-colors: active)");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const region = path.at(-1) ?? null;
  const lod = path.length;
  if (lod !== 0 && lod !== 1 && lod !== 2) {
    throw new Error("Invalid depth");
  }
  const ready = terrain?.mesh !== undefined;
  const drawnRegion = useRef<string | null>(null);
  const drawn = useRef<Terrain | undefined>(undefined);
  const center = useRef<Anchor | undefined>(undefined);
  const revision = useRef<string | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const data = await library.terrain(
          "company",
          region,
          lod,
          lod === 0 ? undefined : revision.current
        );
        if (signal.aborted) {
          return;
        }
        const mesh = forced ? undefined : await surface(data.peaks, signal);
        const labels = mesh ? await labelsFor(library, data, mesh) : [];
        if (!signal.aborted) {
          revision.current = data.revision;
          setHover(-1);
          setTerrain({ ...data, region, mesh, labels });
        }
      } catch (error_) {
        if (!signal.aborted) {
          setError(
            error_ instanceof Error ? error_ : new Error(String(error_))
          );
        }
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [library, lod, region, forced]);

  const back = () => {
    if (path.length === 0) {
      return;
    }
    onNavigate(path.slice(0, -1));
  };
  const open = (index: number) => {
    const label = terrain?.labels[index];
    const peak = label?.peak ?? terrain?.peaks[index];
    if (!peak || terrain?.lod !== lod || terrain.region !== region) {
      return;
    }
    if (peak.ref) {
      onOpenRef(peak.ref);
      return;
    }
    onNavigate(
      label?.parent === undefined
        ? [...path, peak.id]
        : [...path, label.parent, peak.id]
    );
  };
  const key = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.target instanceof Element &&
      event.target !== document.body &&
      host.current?.contains(event.target) !== true
    ) {
      return;
    }
    if (
      !event.defaultPrevented &&
      path.length &&
      (event.key === "Escape" || event.key === "Backspace") &&
      !(
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      )
    ) {
      event.preventDefault();
      back();
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
    };
  }, []);

  const activate = useEffectEvent(open);
  const highlight = useRef(-1);
  const repaint = useRef<(() => void) | undefined>(undefined);

  useLayoutEffect(() => {
    if (!ready || forced || !canvas.current || !fallback.current) {
      return nothing;
    }
    const painter = islandEngine(canvas.current, fallback.current);
    engine.current = painter;
    return () => {
      painter.dispose();
      engine.current = null;
    };
  }, [forced, ready]);

  useLayoutEffect(() => {
    const box = host.current;
    if (!box || !terrain) {
      return nothing;
    }
    const last = drawn.current;
    const inward = (last?.lod ?? 0) < terrain.lod;
    const focus = inward
      ? 0
      : Math.max(
          0,
          terrain.peaks.findIndex((p) => p.id === drawnRegion.current)
        );
    const changed = last !== undefined && last.lod !== terrain.lod;
    drawnRegion.current = terrain.region;
    drawn.current = terrain;
    const painter = engine.current;
    const ghost = previous.current;
    const { mesh, labels } = terrain;
    const restoreFocus = () => {
      if (changed) {
        box.querySelectorAll("button")[focus]?.focus({ preventScroll: true });
      }
    };
    if (!mesh || !painter || !ghost) {
      restoreFocus();
      return nothing;
    }
    const { target } = painter;
    const animate = changed && !reduced;
    if (animate) {
      ghost.width = target.width;
      ghost.height = target.height;
      ghost.getContext("2d")?.drawImage(target, 0, 0);
    }
    painter.upload(mesh);
    let place = layout(box, labels);
    let initial: Anchor | undefined;
    const controls = explore(
      box,
      mesh,
      labels.map((label) => label.point),
      !reduced && painter.animated,
      (view, seconds) => {
        if (!view.scale) {
          return;
        }
        painter.draw(mesh, view, highlight.current, seconds);
        place(view);
        const point = mesh.labels[focus];
        if (!initial && point) {
          initial = view.project(point.x, point.y, point.z);
        }
      },
      (index) => {
        const button = box.querySelectorAll("button")[index];
        if (button) {
          center.current = {
            x:
              button.getBoundingClientRect().left -
              box.getBoundingClientRect().left +
              button.offsetWidth / 2,
            y:
              button.getBoundingClientRect().top -
              box.getBoundingClientRect().top,
          };
        }
        activate(index);
      }
    );
    const origin = inward ? center.current : initial;
    center.current = undefined;
    const animations =
      animate && origin ? zoom(target, ghost, origin, inward) : [];
    restoreFocus();
    const resize = () => {
      place = layout(box, labels);
      controls.draw();
    };
    repaint.current = resize;
    let width = box.clientWidth;
    let height = box.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width !== box.clientWidth || height !== box.clientHeight) {
        width = box.clientWidth;
        height = box.clientHeight;
        resize();
      }
    });
    observer.observe(box);
    document.fonts?.addEventListener("loadingdone", resize);
    const theme = () => {
      painter.theme();
      controls.draw();
    };
    const themes = new MutationObserver(theme);
    for (let node: HTMLElement | null = box; node; node = node.parentElement) {
      themes.observe(node, {
        attributes: true,
        attributeFilter: ["data-theme", "data-mode"],
      });
    }
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", theme);
    window.addEventListener("resize", resize);
    return () => {
      for (const animation of animations) {
        animation.cancel();
      }
      dark.removeEventListener("change", theme);
      window.removeEventListener("resize", resize);
      document.fonts?.removeEventListener("loadingdone", resize);
      observer.disconnect();
      themes.disconnect();
      controls.dispose();
      repaint.current = undefined;
    };
  }, [terrain, reduced]);

  useLayoutEffect(() => {
    highlight.current = hover;
    repaint.current?.();
  }, [hover]);

  if (error) {
    throw error;
  }
  return (
    <div
      ref={host}
      tabIndex={forced ? undefined : -1}
      {...stylex.props(forced ? styles.list : styles.view)}
    >
      {!forced && (
        <>
          <canvas
            aria-hidden="true"
            ref={canvas}
            {...stylex.props(styles.layer)}
          />
          <canvas
            aria-hidden="true"
            ref={fallback}
            {...stylex.props(styles.layer)}
          />
          <canvas
            aria-hidden="true"
            ref={previous}
            {...stylex.props(styles.layer, styles.ghost)}
          />
        </>
      )}
      {(forced
        ? terrain?.peaks
        : terrain?.labels.map((label) => label.peak)
      )?.map((peak: Peak, i) => (
        <button
          type="button"
          key={peak.id}
          onPointerEnter={() => {
            setHover(i);
          }}
          onPointerLeave={() => {
            setHover(-1);
          }}
          value={i}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) {
              setHover(i);
            }
          }}
          onBlur={() => {
            setHover(-1);
          }}
          onClick={
            forced
              ? () => {
                  open(i);
                }
              : undefined
          }
          {...stylex.props(
            focusRing,
            forced ? styles.row : styles.label,
            terrain?.labels[i]?.parent !== undefined && styles.detail,
            !forced && hover === i && styles.hover
          )}
        >
          {peak.title}
          {(forced || hover === i) &&
            !peak.ref &&
            ` · ${peak.count.toLocaleString()}`}
        </button>
      ))}
    </div>
  );
};
