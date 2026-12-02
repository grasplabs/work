// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { stillPictureOf } from "./shader.ts";

// A still picture, as an App card's ground asks for one (app-card/ground.tsx),
// drawn on a WebGL 2 context faked at the canvas: it has to be drawn with the
// look's own program, not one built from the look's name.

/** A WebGL 2 context that does what it is told, keeping each shader's source. */
const fakeGl = (sources: string[]): object => {
  const answers: Record<string, unknown> = {
    getExtension: () => null,
    isContextLost: () => false,
    getProgramParameter: () => true,
    getSyncParameter: () => "SIGNALED",
    getAttribLocation: () => 0,
    shaderSource: (_shader: unknown, source: string) => {
      sources.push(source);
    },
  };
  return new Proxy(answers, {
    get: (_, name) => {
      const key = String(name);
      // Its constants, each its own name.
      if (/^[A-Z\d_]+$/u.test(key)) {
        return key;
      }
      return answers[key] ?? (() => ({}));
    },
  });
};

/** The canvas's own methods, put back after each test; one it only inherited is taken off again. */
const canvasOwn = ["getContext", "toDataURL"].map(
  (name) =>
    [
      name,
      Reflect.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, name),
    ] as const
);

describe(stillPictureOf, () => {
  afterEach(() => {
    for (const [name, own] of canvasOwn) {
      if (own === undefined) {
        Reflect.deleteProperty(HTMLCanvasElement.prototype, name);
      } else {
        Reflect.defineProperty(HTMLCanvasElement.prototype, name, own);
      }
    }
  });

  it("draws a look with its own program", async () => {
    const sources: string[] = [];
    Reflect.set(HTMLCanvasElement.prototype, "getContext", (kind: string) =>
      kind === "webgl2" ? fakeGl(sources) : null
    );
    Reflect.set(
      HTMLCanvasElement.prototype,
      "toDataURL",
      () => "data:image/png;base64,"
    );
    const { promise, resolve } = Promise.withResolvers<string | null>();
    stillPictureOf(
      "dusk",
      { pattern: "bayer", tone: "light" },
      {
        scenes: "/backdrops/",
        small: true,
        width: 40,
        height: 30,
        palette: [],
        flat: "black",
      },
      resolve
    );
    await expect(promise).resolves.toBe("data:image/png;base64,");
    // The vertex shader's and the fragment's: each has its main.
    expect(sources).toHaveLength(2);
    for (const source of sources) {
      expect(source).toMatch(/void main\(\)/u);
    }
  });
});
