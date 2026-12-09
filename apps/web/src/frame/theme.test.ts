import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  chooseTheme,
  onResolvedThemeChange,
  readTheme,
  resolvedTheme,
} from "./theme.ts";

// The theme a person chooses, kept in this browser, and theme.js, which
// paints it before the app runs. Tests run in Node: a browser here is its
// storage, its document's root class and the system's colour scheme.

const themeScript = readFileSync(
  new URL("../theme.js", import.meta.url),
  "utf-8"
);

/** What blocked storage does on every read and write. */
const refuse = (): never => {
  throw new DOMException("Blocked", "SecurityError");
};

/** A browser's localStorage, or one that refuses every call (blocked). */
const storage = (blocked = false): Storage => {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    clear: () => {
      kept.clear();
    },
    key: (index) => [...kept.keys()][index] ?? null,
    getItem: (key) => (blocked ? refuse() : (kept.get(key) ?? null)),
    setItem: (key, value) => {
      if (blocked) {
        refuse();
      }
      kept.set(key, value);
    },
    removeItem: (key) => {
      kept.delete(key);
    },
  };
};

/** A browser tab: its storage, its document, and whether the system is dark. */
const browser = ({
  systemDark = false,
  blocked = false,
  localStorage = storage(blocked),
} = {}) => {
  const classes = new Set<string>();
  const dataset: { mode?: string; night?: string } = {};
  const document = Object.assign(new EventTarget(), {
    documentElement: {
      dataset,
      classList: {
        toggle: (name: string, on: boolean) => {
          if (on) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
      },
    },
  });
  const window = new EventTarget();
  const media = Object.assign(new EventTarget(), { matches: systemDark });
  const matchMedia = () => media;
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("matchMedia", matchMedia);
  return {
    localStorage,
    setSystemDark: (next: boolean) => {
      media.matches = next;
      media.dispatchEvent(new Event("change"));
    },
    isDark: () => classes.has("dark"),
    /** What Damsko's components read the choice from: the root's `data-mode`. */
    mode: () => dataset.mode,
    /** Whether the page's ground is the sign-in page's night until it draws. */
    night: () => dataset.night !== undefined,
    /** Loads the page at `address`: theme.js runs, as in <head>. */
    load: (address = "/") => {
      const { pathname, search } = new URL(address, "https://grasp.test");
      runInNewContext(themeScript, {
        localStorage,
        matchMedia,
        document,
        location: { pathname, search },
        addEventListener: window.addEventListener.bind(window),
      });
    },
  };
};

const restoreGlobals = (): void => {
  vi.unstubAllGlobals();
};

describe("a person's theme", () => {
  afterEach(restoreGlobals);

  it("is the system's until they choose", () => {
    browser();
    expect(readTheme("ada")).toBe("system");
  });

  it("is kept for each person apart in one browser", () => {
    browser();
    chooseTheme("ada", "dark");
    chooseTheme("grace", "light");
    expect(readTheme("ada")).toBe("dark");
    expect(readTheme("grace")).toBe("light");
    expect(readTheme("alan")).toBe("system");
  });

  it("reads as the system's when what is kept is no theme", () => {
    const { localStorage } = browser();
    localStorage.setItem("grasp-theme:ada", "sepia");
    expect(readTheme("ada")).toBe("system");
  });

  it("follows the system where storage is blocked", () => {
    const tab = browser({ blocked: true, systemDark: true });
    chooseTheme("ada", "light");
    expect(readTheme("ada")).toBe("system");
    tab.load();
    expect(tab.isDark()).toBeTruthy();
  });

  it("resolves system to light or dark and hears when the system flips", () => {
    const tab = browser({ systemDark: true });
    expect(resolvedTheme("ada")).toBe("dark");
    let heard = 0;
    const stop = onResolvedThemeChange(() => {
      heard += 1;
    });
    tab.setSystemDark(false);
    expect(resolvedTheme("ada")).toBe("light");
    expect(heard).toBe(1);
    chooseTheme("ada", "dark");
    expect(resolvedTheme("ada")).toBe("dark");
    expect(heard).toBe(2);
    stop();
  });
});

describe("theme.js", () => {
  afterEach(restoreGlobals);

  it("follows the system when nobody chose", () => {
    const light = browser();
    light.load();
    expect(light.isDark()).toBeFalsy();
    expect(light.mode()).toBe("system");
    const dark = browser({ systemDark: true });
    dark.load();
    expect(dark.isDark()).toBeTruthy();
    expect(dark.mode()).toBe("system");
  });

  it("paints the choice made last before the app runs, over the system's", () => {
    const before = browser({ systemDark: true });
    chooseTheme("ada", "light");
    const reloaded = browser({
      systemDark: true,
      localStorage: before.localStorage,
    });
    reloaded.load();
    expect(reloaded.isDark()).toBeFalsy();
    expect(reloaded.mode()).toBe("light");
  });

  it("applies a choice at once, without a reload", () => {
    const tab = browser();
    tab.load();
    chooseTheme("ada", "dark");
    expect(tab.isDark()).toBeTruthy();
    expect(tab.mode()).toBe("dark");
    chooseTheme("ada", "system");
    expect(tab.isDark()).toBeFalsy();
  });
});

/** Whether a page loaded at `address` is night before it draws. */
const painted = (address: string) => {
  const tab = browser();
  tab.load(address);
  return tab.night();
};

describe("the sign-in page's first paint", () => {
  afterEach(restoreGlobals);

  it("is night before the page draws, in a light theme too, but for a guest's sign-in with a code", () => {
    expect({
      signIn: painted("/sign-in?returnTo=%2Fbrain"),
      trailing: painted("/Sign-In/"),
      code: painted("/sign-in?by=code&returnTo=%2F"),
      app: painted("/"),
    }).toStrictEqual({ signIn: true, trailing: true, code: false, app: false });
  });
});
