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
    bufferData: vi.fn<() => void>(),
    viewport: nothing,
    clear: nothing,
    uniform1f: nothing,
    uniform2f: nothing,
    uniform3f: nothing,
    depthMask: nothing,
    colorMask: nothing,
    uniform1i: nothing,
    drawElements: nothing,
    drawElementsInstanced:
      vi.fn<
        (
          mode: number,
          count: number,
          type: number,
          offset: number,
          instances: number
        ) => void
      >(),
    deleteBuffer: vi.fn<() => void>(),
    deleteProgram: vi.fn<() => void>(),
    getExtension: () => ({ loseContext }),
  };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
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

  it("draws a single static island with reduced motion", async () => {
    const { gl } = renderer();
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await show("(prefers-reduced-motion: reduce)");
    expect(gl.drawElementsInstanced).toHaveBeenCalledOnce();
    const count = gl.drawElementsInstanced.mock.calls[0]?.[1];
    expect(count).toBeGreaterThanOrEqual(160_000);
    expect(count).toBeLessThanOrEqual(220_000);
    expect(frames).not.toHaveBeenCalled();
  });

  it("focuses a ridge before opening its folder and reveals nearby collections", async () => {
    const { gl } = renderer();
    await show("(prefers-reduced-motion: reduce)");
    gl.bufferData.mockClear();
    const customers = button("Customers");
    act(() => {
      customers.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1 })
      );
    });
    const map = customers.parentElement;
    act(() => {
      map?.focus();
      map?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    });
    expect(document.activeElement).toBe(customers);
    expect(button("Brightwater").style.visibility).toBe("visible");
    expect(gl.drawElementsInstanced.mock.calls.at(-1)?.[4]).toBe(4);
    expect(gl.bufferData).not.toHaveBeenCalled();
    await activate("Customers");
    expect(document.activeElement).toBe(button("Brightwater"));
  });

  it("orbits and zooms within the same level and resets to the overview", async () => {
    renderer();
    await show("(prefers-reduced-motion: reduce)");
    const company = button("Company");
    const start = company.style.transform;
    const press = (key: string) => {
      company.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true })
      );
    };
    press("ArrowRight");
    expect(company.style.transform).not.toBe(start);
    company.dispatchEvent(
      // happy-dom's WheelEvent omits the inherited mouse coordinates.
      Object.assign(new WheelEvent("wheel", { deltaY: -720, bubbles: true }), {
        clientX: 600,
        clientY: 400,
      })
    );
    expect(button("Handbook").style.visibility).toBe("visible");
    press("0");
    expect(company.style.transform).toBe(start);
    expect(button("Handbook").style.visibility).toBe("hidden");
  });

  it("pans with parallel fingers and zooms when they spread", async () => {
    const { gl } = renderer();
    await show("(prefers-reduced-motion: reduce)");
    const company = button("Company");
    const start = company.style.transform;
    const touch = (type: string, pointerId: number, clientX: number) => {
      company.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: "touch",
          pointerId,
          clientX,
          clientY: 400,
        })
      );
    };
    touch("pointerdown", 1, 500);
    touch("pointerdown", 2, 700);
    touch("pointermove", 2, 750);
    touch("pointermove", 1, 550);
    expect(company.style.transform).not.toBe(start);
    expect(gl.drawElementsInstanced.mock.calls.at(-1)?.[4]).toBe(1);
    touch("pointermove", 1, 320);
    touch("pointermove", 2, 900);
    touch("pointerup", 1, 320);
    touch("pointerup", 2, 900);
    expect(gl.drawElementsInstanced.mock.calls.at(-1)?.[4]).toBe(4);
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
    ]).toStrictEqual([3, 1]);
    expect(loseContext).toHaveBeenCalledOnce();
    expect(frames).toHaveBeenCalledWith(expect.any(Function));
  });
});
