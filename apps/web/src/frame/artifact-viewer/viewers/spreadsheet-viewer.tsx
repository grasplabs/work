import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import {
  createUniver,
  defaultTheme,
  LocaleType,
  mergeLocales,
} from "@univerjs/presets";
import type {
  FUniver,
  ILanguagePack,
  IWorkbookData,
  Theme,
} from "@univerjs/presets";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";

import { lightness, themeColour } from "../../../paint.ts";
import { onResolvedThemeChange } from "../../theme.ts";
import {
  AroundViewer,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
} from "./viewer-parts.tsx";

// As text, with this chunk: the build keeps one stylesheet of the app's
// own (lean-parts.ts), and Univer's rules, some of them global, hold only
// while a grid is on the page (`showUniverStyles`).
import univerStyles from "@univerjs/preset-sheets-core/lib/index.css?inline";

/** How Univer writes the numbers of a workbook. */
type NumberLocale = Parameters<
  ReturnType<FUniver["createWorkbook"]>["setNumfmtLocal"]
>[0];

// A spreadsheet to read, drawn by Univer's sheets (its open-source preset,
// Apache-2.0), full-bleed under the workspace's bar: the formula bar over
// the grid, its sheets' tabs and the sum of the cells chosen under it.
// Nothing in it can be written. Univer is mounted in an effect, outside
// React's own tree: `mountSheet` makes it and gives back how to take it
// down. It draws in the page's language where it has one (German, Spanish,
// French; English for Dutch, which it lacks), its numbers as that language
// writes them, and in Damsko's colours, light or dark (`themeOf`).

const styles = stylex.create({
  // Where Univer is mounted: the viewer's whole ground.
  grid: {
    position: "relative",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  // The room it has, which `clear` measures.
  room: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    containerType: "inline-size",
  },
  // Its tabs stand at its foot's start: where they have no room beside what
  // floats over its middle, all of it stands over that. It is one or the
  // other: the least bit too little is as good as all of `covered`.
  clear: (covered: number, wide: number, tabs: number) => ({
    marginBlockEnd: `clamp(0px, (${tabs}px - (100cqw - ${wide}px) / 2) * 1000, ${covered}px)`,
  }),
  // Univer's own mount in it, made fresh each time.
  mount: { position: "absolute", inset: 0 },
});

/** A language pack's module as its pack: Univer types each module's default as `any`. */
const packOf = async (
  loading: Promise<{ default: ILanguagePack }>
): Promise<ILanguagePack> => {
  const { default: pack } = await loading;
  return pack;
};

/** Univer's language for the page's, and its pack, loaded as it is needed (Univer has no Dutch). */
const languages: Readonly<
  Record<string, readonly [LocaleType, () => Promise<ILanguagePack>]>
> = {
  de: [
    LocaleType.DE_DE,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/de-DE")),
  ],
  es: [
    LocaleType.ES_ES,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/es-ES")),
  ],
  fr: [
    LocaleType.FR_FR,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/fr-FR")),
  ],
};

const english = [
  LocaleType.EN_US,
  async () =>
    await packOf(import("@univerjs/preset-sheets-core/locales/en-US")),
] as const;

/** Univer's language for the page's `locale`, English where it has none. */
const languageOf = (locale: string) =>
  languages[locale.split("-")[0] ?? ""] ?? english;

/** `[r, g, b]` as `#rrggbb`. */
const hexOf = (color: readonly number[]): string =>
  `#${color.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

/** The colour `t` of the way from `from` to `to`. */
const mixOf = (
  from: readonly number[],
  to: readonly number[],
  t: number
): string =>
  hexOf(
    from.map((channel, at) =>
      Math.round(channel + ((to[at] ?? channel) - channel) * t)
    )
  );

/**
 * Univer's theme in Damsko's colours where `host` stands: its primary
 * ramp round the page's primary green (the brand's pine in dark, where
 * Damsko's primary is the light ink), its grays from the page's card to
 * its ink. Univer's ramps run light to dark whatever the mode: its own
 * dark mode picks the dark end.
 */
const themeOf = (host: Element, dark: boolean): Theme => {
  // In the dark the cells are the page itself, as all around them is.
  const card = themeColour(host, dark ? "--damsko-sidebar" : "--damsko-card");
  const ink = themeColour(host, "--damsko-foreground");
  const primary = themeColour(
    host,
    dark ? "--damsko-brand-pine" : "--damsko-primary"
  );
  const [light, deep] =
    lightness(card) >= lightness(ink) ? [card, ink] : [ink, card];
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  return {
    ...defaultTheme,
    primary: {
      50: mixOf(white, primary, 0.06),
      100: mixOf(white, primary, 0.12),
      200: mixOf(white, primary, 0.24),
      300: mixOf(white, primary, 0.4),
      400: mixOf(white, primary, 0.6),
      500: mixOf(white, primary, 0.8),
      600: hexOf(primary),
      700: mixOf(primary, black, 0.2),
      800: mixOf(primary, black, 0.4),
      900: mixOf(primary, black, 0.6),
    },
    gray: {
      0: hexOf(light),
      50: mixOf(light, deep, 0.03),
      100: mixOf(light, deep, 0.06),
      200: mixOf(light, deep, 0.12),
      300: mixOf(light, deep, 0.2),
      400: mixOf(light, deep, 0.38),
      500: mixOf(light, deep, 0.5),
      600: mixOf(light, deep, 0.6),
      700: mixOf(light, deep, dark ? 0.85 : 0.75),
      800: mixOf(light, deep, dark ? 0.93 : 0.85),
      900: mixOf(light, deep, dark ? 0.99 : 0.92),
      1000: hexOf(deep),
    },
  };
};

/** Whether the page is dark now: the root's `dark` class, as theme.js sets it. */
const isDark = (): boolean =>
  document.documentElement.classList.contains("dark");

/** The formula bar without its marks to keep or drop an edit: nothing here can be edited. */
const readOnlyBar = `
[data-u-comp="formula-bar-actions"] { width: 36px; }
[data-u-comp="formula-bar-actions"] > span:not(:last-child) { display: none; }
`;

/** Univer's stylesheet, made the first time a grid shows. */
let univerSheet: CSSStyleSheet | undefined;
/** How many grids are on the page. */
let gridsShown = 0;

/** Univer's stylesheet on the page while a grid is; how to take it off again. */
const showUniverStyles = (): (() => void) => {
  if (univerSheet === undefined) {
    univerSheet = new CSSStyleSheet();
    univerSheet.replaceSync(`${univerStyles}${readOnlyBar}`);
  }
  const sheet = univerSheet;
  gridsShown += 1;
  if (gridsShown === 1) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  return () => {
    gridsShown -= 1;
    if (gridsShown === 0) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (each) => each !== sheet
      );
    }
  };
};

/** The languages Univer writes numbers in, of those the page speaks. */
const numberLocales: readonly NumberLocale[] = ["nl", "de", "fr", "es"];

interface MountOptions {
  host: HTMLElement;
  snapshot: IWorkbookData;
  /** The page's language, and Univer's pack of it. */
  locale: string;
  language: LocaleType;
  pack: ILanguagePack;
  /** The place, from 0, of the sheet it opens at. */
  sheet: number;
  /** The place, from 0, of a sheet the person goes to. */
  onSheet: (at: number) => void;
}

/**
 * Univer, mounted in `host` with the workbook; how to take it all down, or
 * none where Univer couldn't start. Outside any component: the React
 * Compiler doesn't compile `try`.
 */
const mountSheet = ({
  host,
  snapshot,
  locale,
  language,
  pack,
  sheet,
  onSheet,
}: MountOptions): (() => void) | undefined => {
  // A mount of its own each time, as Univer's React guide has it.
  const mount = document.createElement("div");
  const { className } = stylex.props(styles.mount);
  mount.className = className ?? "";
  host.append(mount);
  const hideStyles = showUniverStyles();
  let grid: { dispose: () => void } | undefined;
  /** Takes it all down, the page's styles with it also where Univer fails to go. */
  const release = () => {
    try {
      grid?.dispose();
    } finally {
      mount.remove();
      hideStyles();
    }
  };
  try {
    const dark = isDark();
    const { univer, univerAPI } = createUniver({
      locale: language,
      locales: { [language]: mergeLocales(pack) },
      theme: themeOf(host, dark),
      darkMode: dark,
      presets: [
        UniverSheetsCorePreset({
          container: mount,
          // Univer's header holds the formula bar.
          header: true,
          toolbar: false,
          formulaBar: true,
          contextMenu: false,
          footer: {
            sheetBar: true,
            statisticBar: true,
            menus: false,
            zoomSlider: false,
            addSheetButtonConfig: { show: false },
          },
        }),
      ],
    });
    grid = univer;
    const book = univerAPI.createWorkbook(snapshot);
    const opensAt = snapshot.sheetOrder[sheet];
    if (sheet > 0 && opensAt !== undefined) {
      book.setActiveSheet(opensAt);
    }
    book.setEditable(false);
    book.setNumfmtLocal(
      numberLocales.find((each) => locale.startsWith(each)) ?? "en"
    );
    const sheets = univerAPI.addEvent(
      univerAPI.Event.ActiveSheetChanged,
      ({ activeSheet }) => {
        onSheet(snapshot.sheetOrder.indexOf(activeSheet.getSheetId()));
      }
    );
    let frame = 0;
    const stopTheme = onResolvedThemeChange(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        univerAPI.toggleDarkMode(isDark());
        univerAPI.setTheme(themeOf(host, isDark()));
      });
    });
    return () => {
      stopTheme();
      cancelAnimationFrame(frame);
      sheets.dispose();
      // Univer is taken down after React's commit, as its React guide does.
      queueMicrotask(release);
    };
  } catch {
    queueMicrotask(release);
    return undefined;
  }
};

/** About how wide the tabs at the grid's foot are, with the buttons before them, in CSS pixels: rather too much than too little. */
const tabsWide = ({ sheetOrder, sheets }: IWorkbookData): number =>
  sheetOrder.reduce(
    (wide, id) => wide + 28 + 8.5 * (sheets[id]?.name?.length ?? 0),
    96
  );

/** A language pack, or none where it couldn't be loaded. */
const loadedPack = async (
  load: () => Promise<ILanguagePack>
): Promise<ILanguagePack | undefined> => {
  try {
    return await load();
  } catch {
    return undefined;
  }
};

/** A spreadsheet (see the file's head). */
export const SpreadsheetViewer = ({
  title,
  snapshot,
  sheet,
  onSheet,
}: {
  title: string;
  /** The workbook, as Univer holds one; the same object while it is the same one. */
  snapshot: IWorkbookData;
  /** The place, from 0, of the sheet it opens at. */
  sheet: number;
  /** The place, from 0, of a sheet the person goes to. */
  onSheet: (at: number) => void;
}) => {
  const { t, i18n } = useLingui();
  const { locale } = i18n;
  const { covered, coveredWide } = use(AroundViewer);
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const went = useEffectEvent(onSheet);
  const opensAt = useEffectEvent(() => sheet);
  useEffect(() => {
    let gone = false;
    let unmount: (() => void) | undefined;
    void (async () => {
      const [language, load] = languageOf(locale);
      const pack = await loadedPack(load);
      if (gone || host.current === null) {
        return;
      }
      unmount =
        pack === undefined
          ? undefined
          : mountSheet({
              host: host.current,
              snapshot,
              locale,
              language,
              pack,
              sheet: opensAt(),
              onSheet: (at) => {
                went(at);
              },
            });
      setState(unmount === undefined ? "failed" : "ready");
    })();
    return () => {
      gone = true;
      unmount?.();
    };
  }, [snapshot, locale]);
  return (
    <ViewerRoot kind="sheet" label={title}>
      {state === "loading" ? (
        <ViewerLoading label={t`Opening the document`} />
      ) : null}
      {state === "failed" ? (
        <ViewerFailed />
      ) : (
        <div {...stylex.props(styles.room)}>
          <div
            data-slot="sheet-grid"
            ref={host}
            {...stylex.props(
              styles.grid,
              snapshot.sheetOrder.length > 1 &&
                styles.clear(covered, coveredWide, tabsWide(snapshot))
            )}
          />
        </div>
      )}
    </ViewerRoot>
  );
};
