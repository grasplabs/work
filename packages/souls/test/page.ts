import { vi } from "vite-plus/test";

// A page Souls can be painted on, with the test as its clock: a graphics card
// that takes everything and draws nothing, and a window nothing on the page is
// in before the test says so.

const FRAME = 1000 / 60;
/** How large everything on the page is. */
export const SIDE = 240;

/** What everything on the page is painted on, once anything was. */
let sheet: HTMLCanvasElement | undefined;
export const paintedOn = (): HTMLCanvasElement | undefined => sheet;

/** What most browsers say they draw with, and who asks more of them. */
const RENDERER = 7937;
const UNMASKED = 37_446;
export const CARD = "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)";
let card = CARD;
let masked = true;
/** What the browser draws with from now on; `openly`, it says so to whoever asks. */
export const drawWith = (name: string, openly = false): void => {
  card = name;
  masked = !openly;
};
const answers: Record<number, () => string> = {
  [RENDERER]: () => (masked ? "WebKit WebGL" : card),
  [UNMASKED]: () => card,
};
const extensionOf = (name: string) =>
  masked && name === "WEBGL_debug_renderer_info"
    ? { UNMASKED_RENDERER_WEBGL: UNMASKED }
    : null;

const cardOf = (canvas: HTMLCanvasElement): unknown => {
  sheet = canvas;
  return new Proxy(
    {},
    {
      get: (_, name) => {
        if (name === "canvas") {
          return canvas;
        }
        // Its constants are numbers.
        if (name === "RENDERER") {
          return RENDERER;
        }
        if (typeof name === "string" && /^[A-Z\d_]+$/u.test(name)) {
          return 1;
        }
        if (name === "isContextLost") {
          return () => false;
        }
        return name === "getExtension"
          ? extensionOf
          : (asked: number) => answers[asked]?.() ?? 4;
      },
    }
  );
};
const gradient = { addColorStop: vi.fn<() => void>() };
/** Takes every line and every fill, and shows none. */
const paper = new Proxy(
  {
    setTransform: vi.fn<() => void>(),
    drawImage: vi.fn<() => void>(),
    miterLimit: 10,
  },
  {
    get: (has, name): unknown => Reflect.get(has, name) ?? (() => gradient),
  }
);

const contextOf = function contextOf(this: HTMLCanvasElement, kind: string) {
  return kind === "webgl2" ? cardOf(this) : paper;
};

/** Who waits to hear that something is in the window. */
let waiting: (() => void)[] = [];
class Watch {
  readonly tell: (seen: object[]) => void;
  constructor(tell: (seen: object[]) => void) {
    this.tell = tell;
  }
  observe(target: Element) {
    waiting.push(() => {
      this.tell([
        {
          target,
          isIntersecting: true,
          contentRect: { width: SIDE, height: SIDE },
        },
      ]);
    });
  }
  unobserve() {
    return this;
  }
  disconnect() {
    return this;
  }
}
/** All there is on the page comes into the window. */
export const comeIntoView = (): void => {
  for (const tell of waiting.splice(0)) {
    tell();
  }
};

/** So many frames of the page, or fewer, each after its `step`. */
export const pass = async (
  frames: number,
  { step, until }: { step?: () => void; until?: () => boolean } = {}
): Promise<void> => {
  if (frames === 0 || until?.() === true) {
    return;
  }
  step?.();
  await vi.advanceTimersByTimeAsync(FRAME);
  await pass(frames - 1, {
    ...(step === undefined ? {} : { step }),
    ...(until === undefined ? {} : { until }),
  });
};

export const openPage = (): void => {
  waiting = [];
  drawWith(CARD);
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "setTimeout",
      "clearTimeout",
    ],
  });
  vi.stubGlobal("IntersectionObserver", Watch);
  vi.stubGlobal("ResizeObserver", Watch);
  vi.spyOn(HTMLElement.prototype, "animate").mockReturnValue(
    // SAFETY: nothing here waits for it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    new EventTarget() as Animation
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    // SAFETY: the painter asks no more of either than what is there.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    contextOf as never
  );
};
export const closePage = (): void => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
};
