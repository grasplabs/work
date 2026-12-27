import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  accentIds,
  applyChoicesOf,
  chooseAccent,
  chooseTheme,
  chooseThemeId,
  onResolvedThemeChange,
  onThemeChange,
  readAccent,
  readTheme,
  readThemeId,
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
  const dataset: { mode?: string; accent?: string } = {};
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
    /** The accent on the root, over the theme's own colour; none by default. */
    accent: () => dataset.accent,
    /** Another tab of this browser wrote `key`. */
    writtenElsewhere: (key: string) => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    },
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

describe("a person's accent", () => {
  afterEach(restoreGlobals);

  it("is the theme's own until they choose, and kept for each person apart", () => {
    const { localStorage } = browser();
    chooseAccent("ada", "cobalt");
    chooseAccent("grace", "rose");
    localStorage.setItem("grasp-accent:alan", "sepia");
    expect(
      ["ada", "grace", "alan", "mary"].map((person) => readAccent(person))
    ).toStrictEqual(["cobalt", "rose", "default", "default"]);
  });

  it("is told to the page as it is chosen, here or in another tab", () => {
    const tab = browser();
    let heard = 0;
    const stop = onThemeChange(() => {
      heard += 1;
    });
    chooseAccent("ada", "violet");
    expect(heard).toBe(1);
    tab.writtenElsewhere("grasp-accent:ada");
    expect(heard).toBe(2);
    stop();
    chooseAccent("ada", "amber");
    expect(heard).toBe(2);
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

  it("applies every accent at once, and takes it off for the theme's own", () => {
    const tab = browser();
    tab.load();
    const shown = accentIds.map((accent) => {
      chooseAccent("ada", accent);
      return tab.accent();
    });
    expect(shown).toStrictEqual(
      accentIds.map((accent) => (accent === "default" ? undefined : accent))
    );
    chooseAccent("ada", "default");
    expect(tab.accent()).toBeUndefined();
  });

  it("paints the look applied last before the app runs, until whoever is signed in has all of theirs applied", () => {
    const before = browser();
    chooseAccent("ada", "cobalt");
    chooseTheme("ada", "dark");
    chooseThemeId("ada", "paper");
    const reloaded = browser({ localStorage: before.localStorage });
    reloaded.load();
    const last = {
      accent: reloaded.accent(),
      mode: reloaded.mode(),
      colours: reloaded.localStorage.getItem("grasp-theme-id"),
    };
    applyChoicesOf("grace");
    expect({
      last,
      hers: {
        accent: reloaded.accent(),
        mode: reloaded.mode(),
        colours: reloaded.localStorage.getItem("grasp-theme-id"),
      },
      kept: [readAccent("ada"), readTheme("ada"), readThemeId("ada")],
    }).toStrictEqual({
      last: { accent: "cobalt", mode: "dark", colours: "paper" },
      hers: { accent: undefined, mode: "system", colours: "evergreen" },
      kept: ["cobalt", "dark", "paper"],
    });
  });

  it("takes an accent chosen in another tab", () => {
    const tab = browser();
    tab.load();
    tab.localStorage.setItem("grasp-accent", "graphite");
    tab.writtenElsewhere("grasp-accent");
    expect(tab.accent()).toBe("graphite");
  });

  it("keeps the theme's own colour where what is kept is no accent, or storage is blocked", () => {
    const tab = browser();
    tab.localStorage.setItem("grasp-accent", "sepia");
    tab.load();
    expect(tab.accent()).toBeUndefined();
    const blocked = browser({ blocked: true });
    blocked.load();
    chooseAccent("ada", "rose");
    expect(readAccent("ada")).toBe("default");
    expect(blocked.accent()).toBeUndefined();
  });
});
