import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { isAiVariant } from "../workflows/canvas/ai-step-lab.tsx";
import type { AiVariant } from "../workflows/canvas/ai-step-lab.tsx";
import { isToolbarVariant } from "../workflows/canvas/canvas-stage.tsx";
import type {
  Dock,
  ToolbarVariant,
} from "../workflows/canvas/canvas-stage.tsx";
import { CardLab } from "../workflows/canvas/card-lab.tsx";
import {
  isConnectorStyle,
  isSnapPhase,
} from "../workflows/canvas/connectors.tsx";
import type {
  ConnectorStyle,
  SnapPhase,
} from "../workflows/canvas/connectors.tsx";
import { PremiumLab } from "../workflows/canvas/premium-lab.tsx";
import { isPaletteVariant } from "../workflows/canvas/step-palettes.tsx";
import type { PaletteVariant } from "../workflows/canvas/step-palettes.tsx";

// The workflow card lab (concept/workflow-canvas only, never merged): a
// board of its own, where the concept's `?v=lab` leads. The chat has no
// place on it, nor its bar, so nothing floats over the cards.

const styles = stylex.create({
  // The board: the page's whole height, scrolling.
  board: { height: "100%", overflowY: "auto" },
});

const CardLabPage = () => {
  const { r, ai, cn, snap, ed, tb, st, pal, dock, chat } = Route.useSearch();
  return (
    <div {...stylex.props(styles.board)}>
      {/* `?r=3`: the premium board; `ai`, `cn` and `snap` choose what it draws. */}
      {r === 3 ? (
        <PremiumLab
          ai={ai}
          chat={chat}
          cn={cn}
          dock={dock}
          ed={ed}
          pal={pal}
          snap={snap}
          st={st}
          tb={tb}
        />
      ) : (
        <CardLab />
      )}
    </div>
  );
};

export const Route = createFileRoute("/_shell/workflows/card-lab")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (
    search: Record<string, unknown>
  ): {
    r?: number;
    ai?: AiVariant;
    cn?: ConnectorStyle;
    snap?: SnapPhase;
    ed?: string;
    tb?: ToolbarVariant;
    st?: "running" | "readonly";
    pal?: PaletteVariant;
    dock?: Dock;
    chat?: "open";
  } => ({
    ...(typeof search.r === "number" ? { r: search.r } : {}),
    ...(isAiVariant(search.ai) ? { ai: search.ai } : {}),
    ...(isConnectorStyle(search.cn) ? { cn: search.cn } : {}),
    ...(isSnapPhase(search.snap) ? { snap: search.snap } : {}),
    ...(typeof search.ed === "string" ? { ed: search.ed } : {}),
    ...(isToolbarVariant(search.tb) ? { tb: search.tb } : {}),
    ...(isPaletteVariant(search.pal) ? { pal: search.pal } : {}),
    ...(search.dock === "a" || search.dock === "b"
      ? { dock: search.dock }
      : {}),
    ...(search.chat === "open" ? { chat: "open" as const } : {}),
    ...(search.st === "running" || search.st === "readonly"
      ? { st: search.st }
      : {}),
  }),
  component: CardLabPage,
});
