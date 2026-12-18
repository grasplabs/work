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
import type { Surface } from "./island-engine.ts";
import { islandEngine, surface } from "./island-engine.ts";

const styles = stylex.create({
  view: {
    position: "relative",
    width: "100%",
    height: "100%",
    minHeight: 280,
    overflow: "hidden",
    backgroundColor: colors.background,
    touchAction: "none",
  },
  layer: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    color: colors.pine,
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
    backgroundColor: `color-mix(in oklch, ${colors.background} 86%, transparent)`,
    boxShadow: `0 0 9px 5px ${colors.background}`,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  hover: { zIndex: 1, color: colors.pine, maxWidth: "95%" },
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
  onOpenRef: (ref: LibraryRef) => void;
}

const place = (host: HTMLElement, engine: Engine) => {
  const placed: DOMRect[] = [];
  const positions = engine.labels();
  for (const [i, button] of host.querySelectorAll("button").entries()) {
    const point = positions[i];
    if (!point) {
      continue;
    }
    const width = button.offsetWidth;
    const height = button.offsetHeight;
    const x = Math.max(
      8,
      Math.min(host.clientWidth - width - 8, point.x - width / 2)
    );
    const top = Math.max(
      8,
      Math.min(host.clientHeight - height - 8, point.y - height - 8)
    );
    let y = top;
    for (let n = 1; n < 40; n += 1) {
      const candidate = y;
      if (
        y >= 6 &&
        y + height < host.clientHeight - 5 &&
        placed.every(
          (other) =>
            other.right + 10 < x ||
            x + width + 10 < other.left ||
            other.bottom + 8 < candidate ||
            candidate + height + 8 < other.top
        )
      ) {
        break;
      }
      y = top + Math.ceil(n / 2) * (height + 9) * (n % 2 === 0 ? 1 : -1);
    }
    placed.push(new DOMRect(x, y, width, height));
    button.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
  }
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

const pathFrom = (state: unknown): string[] => {
  if (typeof state !== "object" || !state || !("brainIsland" in state)) {
    return [];
  }
  const path = state.brainIsland;
  return Array.isArray(path) &&
    path.length <= 2 &&
    path.every((id) => typeof id === "string")
    ? path
    : [];
};

export const IslandView = ({ library, onOpenRef }: IslandProps) => {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<HTMLCanvasElement>(null);
  const previous = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [path, setPath] = useState(() => pathFrom(window.history.state));
  const [terrain, setTerrain] = useState<
    Terrain & { region: string | null; mesh?: Surface }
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
  const selected = useRef(0);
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
        const compact =
          navigator.hardwareConcurrency <= 4 ||
          (host.current?.clientWidth ?? 0) < 800;
        const mesh = forced
          ? undefined
          : await surface(data.peaks, compact, signal);
        if (!signal.aborted) {
          revision.current = data.revision;
          setHover(-1);
          setTerrain({ ...data, region, mesh });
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
    selected.current = 0;
    setPath(path.slice(0, -1));
    window.history.back();
  };
  const open = (index: number) => {
    const peak = terrain?.peaks[index];
    if (!peak || terrain?.lod !== lod || terrain.region !== region) {
      return;
    }
    if (peak.ref) {
      onOpenRef(peak.ref);
      return;
    }
    const next = [...path, peak.id];
    selected.current = index;
    window.history.pushState(
      { ...window.history.state, brainIsland: next },
      ""
    );
    setPath(next);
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
    const pop = (event: PopStateEvent) => {
      setPath(pathFrom(event.state));
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("keydown", key);
    };
  }, []);

  useLayoutEffect(() => {
    const box = host.current;
    if (!ready || forced || !box || !canvas.current || !fallback.current) {
      return nothing;
    }
    const painter = islandEngine(canvas.current, fallback.current);
    engine.current = painter;
    const resize = () => {
      painter.resize();
      place(box, painter);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    const themes = new MutationObserver(painter.draw);
    for (let node: HTMLElement | null = box; node; node = node.parentElement) {
      themes.observe(node, {
        attributes: true,
        attributeFilter: ["data-theme", "data-mode"],
      });
    }
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", painter.draw);
    window.addEventListener("resize", resize);
    return () => {
      dark.removeEventListener("change", painter.draw);
      window.removeEventListener("resize", resize);
      observer.disconnect();
      themes.disconnect();
      painter.dispose();
      engine.current = null;
    };
  }, [forced, ready]);

  useLayoutEffect(() => {
    const box = host.current;
    if (!terrain || !box) {
      return nothing;
    }
    const last = drawn.current;
    const inward = (last?.lod ?? 0) < terrain.lod;
    const focus = inward
      ? 0
      : terrain.peaks.findIndex((p) => p.id === drawnRegion.current);
    const painter = engine.current;
    const ghost = previous.current;
    const animations: Animation[] = [];
    const changed = last !== undefined && last.lod !== terrain.lod;
    if (terrain.mesh && painter && ghost) {
      const { target } = painter;
      const animate = changed && !reduced;
      const from = painter.labels()[selected.current];
      if (animate) {
        ghost.width = target.width;
        ghost.height = target.height;
        ghost.getContext("2d")?.drawImage(target, 0, 0);
      }
      painter.show(terrain.mesh);
      place(box, painter);
      const center = inward ? from : painter.labels()[Math.max(0, focus)];
      if (animate && center) {
        animations.push(...zoom(target, ghost, center, inward));
      }
    }
    if (changed) {
      const buttons = box.querySelectorAll("button");
      buttons[Math.max(0, focus)]?.focus({ preventScroll: true });
    }
    drawnRegion.current = terrain.region;
    drawn.current = terrain;
    return () => {
      for (const animation of animations) {
        animation.cancel();
      }
    };
  }, [terrain, reduced]);

  useLayoutEffect(() => {
    engine.current?.focus(hover);
    if (engine.current && host.current) {
      place(host.current, engine.current);
    }
  }, [hover]);

  const hit = (event: {
    clientX: number;
    clientY: number;
    target: EventTarget | null;
  }) => {
    if (event.target instanceof HTMLButtonElement) {
      return Number(event.target.value);
    }
    const rect = host.current?.getBoundingClientRect();
    return rect
      ? (engine.current?.hit(
          event.clientX - rect.left,
          event.clientY - rect.top
        ) ?? -1)
      : -1;
  };
  const stepClick = useEffectEvent((event: MouseEvent) => {
    open(hit(event));
  });
  const step = useEffectEvent(
    (
      event: { clientX: number; clientY: number; target: EventTarget | null },
      inward: boolean
    ) => {
      if (inward) {
        if (lod < 2) {
          open(hit(event));
        }
      } else {
        back();
      }
    }
  );
  useEffect(() => {
    const box = host.current;
    if (!box || forced) {
      return nothing;
    }
    let last = -Infinity;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const quiet = event.timeStamp - last > 220;
      last = event.timeStamp;
      if (quiet && event.deltaY !== 0) {
        step(event, event.deltaY < 0);
      }
    };
    let start = 0;
    const pinch = (event: TouchEvent) => {
      const [a, b] = event.touches;
      if (!a || !b) {
        return;
      }
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (event.type === "touchstart") {
        start = distance;
      } else if (start && Math.abs(distance - start) > 26) {
        step(
          {
            clientX: (a.clientX + b.clientX) / 2,
            clientY: (a.clientY + b.clientY) / 2,
            target: box,
          },
          distance > start
        );
        start = 0;
      }
    };
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLButtonElement)) {
        stepClick(event);
      }
    };
    box.addEventListener("wheel", wheel, { passive: false });
    box.addEventListener("touchstart", pinch);
    box.addEventListener("touchmove", pinch);
    box.addEventListener("click", click);
    return () => {
      box.removeEventListener("wheel", wheel);
      box.removeEventListener("touchstart", pinch);
      box.removeEventListener("touchmove", pinch);
      box.removeEventListener("click", click);
    };
  }, [forced]);
  if (error) {
    throw error;
  }
  return (
    <div
      ref={host}
      {...stylex.props(forced ? styles.list : styles.view)}
      onPointerMove={(event) => {
        setHover(hit(event));
      }}
      onPointerLeave={() => {
        setHover(-1);
      }}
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
      {terrain?.peaks.map((peak: Peak, i) => (
        <button
          type="button"
          key={peak.id}
          value={i}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) {
              setHover(i);
            }
          }}
          onBlur={() => {
            setHover(-1);
          }}
          onClick={() => {
            open(i);
          }}
          {...stylex.props(
            focusRing,
            forced ? styles.row : styles.label,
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
