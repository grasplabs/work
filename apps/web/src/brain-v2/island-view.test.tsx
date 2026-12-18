// @vitest-environment happy-dom
import { nothing } from "@grasp-os/ui/lib/utils";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { IslandView } from "./island-view.tsx";
import { synthetic500k } from "./synthetic-500k.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const host = document.createElement("div");
document.body.append(host);
let root: Root | undefined;
const context: unknown = Reflect.get(HTMLCanvasElement.prototype, "getContext");
const animate: unknown = Reflect.get(HTMLCanvasElement.prototype, "animate");

/** The island under a caller that keeps its path, as the address does. */
const Island = ({ open }: { open: () => void }) => {
  const [path, setPath] = useState<string[]>([]);
  return (
    <IslandView
      library={synthetic500k}
      onNavigate={setPath}
      onOpenRef={open}
      path={path}
    />
  );
};

const show = async (query = "") => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === query,
    addEventListener: nothing,
    removeEventListener: nothing,
  }));
  const open = vi.fn<() => void>();
  const cancel = vi.fn<() => void>();
  const motion = vi.fn<() => { cancel: () => void }>(() => ({ cancel }));
  Reflect.set(HTMLCanvasElement.prototype, "animate", motion);
  await act(async () => {
    root = createRoot(host);
    root.render(<Island open={open} />);
    await Promise.resolve();
  });
  return { open, motion, cancel };
};

const button = (name: string) => {
  const found = [...host.querySelectorAll("button")].find((b) =>
    b.textContent.startsWith(name)
  );
  if (!found) {
    throw new Error(`Missing ${name}`);
  }
  return found;
};
const activate = async (name: string) => {
  await act(async () => {
    const target = button(name);
    target.focus();
    target.click();
    await Promise.resolve();
  });
};

const renderer = () => {
  const loseContext = vi.fn<() => void>();
  const gl = {
    createProgram: () => ({}),
    createBuffer: () => ({}),
    createShader: () => ({}),
    shaderSource: nothing,
    compileShader: nothing,
    attachShader: nothing,
    deleteShader: vi.fn<() => void>(),
    linkProgram: nothing,
    getProgramParameter: () => true,
    useProgram: nothing,
    bindBuffer: nothing,
    enableVertexAttribArray: nothing,
    vertexAttribPointer: nothing,
    enable: nothing,
    blendFunc: nothing,
    getUniformLocation: nothing,
    bufferData: nothing,
    viewport: nothing,
    clear: nothing,
    uniform1f: nothing,
    uniform2f: nothing,
    uniform3f: nothing,
    drawArrays: vi.fn<(mode: number, first: number, count: number) => void>(),
    deleteBuffer: vi.fn<() => void>(),
    deleteProgram: vi.fn<() => void>(),
    getExtension: () => ({ loseContext }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(
    1200
  );
  vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(
    800
  );
  Reflect.set(HTMLCanvasElement.prototype, "getContext", (kind: string) =>
    kind === "webgl2" ? gl : null
  );
  return { gl, loseContext };
};

describe("Island navigation", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    Reflect.set(HTMLCanvasElement.prototype, "getContext", context);
    Reflect.set(HTMLCanvasElement.prototype, "animate", animate);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps keyboard focus across both levels, opens typed peaks and steps back without motion", async () => {
    const { open, motion } = await show("(prefers-reduced-motion: reduce)");
    await activate("Customers");
    expect(document.activeElement).toBe(button("Brightwater"));
    await activate("Brightwater");
    expect(document.activeElement).toBe(button("Brightwater"));
    await activate("Brightwater");
    expect(open).toHaveBeenCalledWith({
      kind: "entity",
      store: "shared",
      id: "brightwater/0",
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await Promise.resolve();
    });
    expect(button("Noordkade Customs")).toBeTruthy();
    expect(motion).not.toHaveBeenCalled();
  });

  it("provides the same drilldown as a forced-colors list without starting a renderer", async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    const { open } = await show("(forced-colors: active)");
    expect(button("Customers").textContent).toContain(
      (48_200).toLocaleString()
    );
    await activate("Playbooks");
    await activate("Quoting");
    await activate("Quote Follow-Up");
    expect(open).toHaveBeenCalledWith({
      kind: "skill",
      scope: "company",
      name: "quotes",
    });
    expect(getContext).not.toHaveBeenCalled();
  });

  it("draws one bounded cloud at rest", async () => {
    const { gl } = renderer();
    await show();
    expect(gl.drawArrays).toHaveBeenCalledOnce();
    const count = gl.drawArrays.mock.calls[0]?.[2];
    expect(count).toBeGreaterThanOrEqual(100_000);
    expect(count).toBeLessThanOrEqual(180_000);
  });

  it("releases the active transition and GPU resources", async () => {
    const { gl, loseContext } = renderer();
    const frames = vi.spyOn(window, "requestAnimationFrame");
    const { motion, cancel } = await show();
    await activate("Teams");
    expect(motion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ duration: 280 })
    );
    act(() => {
      root?.unmount();
    });
    root = undefined;
    expect(cancel).toHaveBeenCalledTimes(2);
    expect([
      gl.deleteBuffer.mock.calls.length,
      gl.deleteProgram.mock.calls.length,
    ]).toStrictEqual([1, 1]);
    expect(loseContext).toHaveBeenCalledOnce();
    expect(frames).not.toHaveBeenCalled();
  });
});
