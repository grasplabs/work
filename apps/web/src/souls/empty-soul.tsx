import { stephen } from "@grasp-os/souls/design";
import { EmptyMedia } from "@grasp-os/ui/components/empty";
import type { EmptyIllustration } from "@grasp-os/ui/components/empty";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { useMediaQuery } from "../hooks/use-media-query.ts";
import { loadDrawing, usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";

// What stands over the words of a page that has nothing to show: one of the
// Souls plays in a few seconds why that is, and then rests there. It is
// loaded with the first such page; where it can't be drawn, a plain head
// stands in for it. The words under it say the same.

const load = async () => {
  const [drawing, { mountEmpty }] = await Promise.all([
    loadDrawing(),
    import("@grasp-os/souls/empty"),
  ]);
  return drawing === null ? null : mountEmpty;
};

const styles = stylex.create({
  // As wide as it is pressed: what it does goes on past this.
  scene: { width: "100%", height: "100%" },
  plain: { width: 64, height: 64 },
});

const sizes = stylex.create({
  /** In a small box. */
  sm: { width: 120, height: 96 },
  md: { width: 180, height: 144 },
  /** For a whole page. */
  lg: { width: 224, height: 180 },
});

const Scene = ({
  mood,
  onMissing,
}: {
  mood: EmptyIllustration;
  /** It didn't load. */
  onMissing: () => void;
}) => {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    const start = async () => {
      try {
        const mountEmpty = await load();
        if (!gone && mountEmpty !== null && host.current !== null) {
          ({ stop } = mountEmpty(host.current, { mood }));
        }
      } catch {
        if (!gone) {
          onMissing();
        }
      }
    };
    void start();
    return () => {
      gone = true;
      stop?.();
    };
  }, [mood, onMissing]);
  return <span ref={host} {...stylex.props(styles.scene)} />;
};

export const EmptySoul = ({
  mood,
  size = "md",
}: {
  mood: EmptyIllustration;
  size?: keyof typeof sizes;
}) => {
  const contrast = useMediaQuery("(forced-colors: active)");
  const plain = usePlain();
  const [missing, setMissing] = useState(false);
  return (
    <EmptyMedia style={sizes[size]}>
      {contrast || plain || missing ? (
        <span aria-hidden="true" {...stylex.props(styles.plain)}>
          <PlainHead colours={stephen.colours} />
        </span>
      ) : (
        <Scene
          mood={mood}
          onMissing={() => {
            setMissing(true);
          }}
        />
      )}
    </EmptyMedia>
  );
};
