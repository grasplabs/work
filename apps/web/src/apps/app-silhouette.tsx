import { colors, radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The silhouette of an App page, on an App's tile while its current
// version has no picture (app-tiles.tsx): the same sheet a picture sits
// on, with a page drawn in the interface's own hairlines and soft fills.
// Decoration only: hidden from screen readers, the tile's name says what
// it is.
//
// Ten pages, so a grid of Apps without pictures reads as different Apps,
// not one placeholder over and over. Which one an App gets is told by its
// name where that says, in any of the product's languages, what kind of
// App it is (a dashboard, a calendar, an invoice log), among the two or
// three pages of that kind, and by its id otherwise: the same App gets
// the same page on every visit, and two Apps of one kind side by side
// mostly differ. Nothing moves: it is a page waiting for its picture, not
// one loading.

const ink = `color-mix(in oklch, ${colors.foreground} 11%, transparent)`;
const inkSoft = `color-mix(in oklch, ${colors.foreground} 5.5%, transparent)`;
const inkLine = `color-mix(in oklch, ${colors.foreground} 30%, transparent)`;

/**
 * The sheet on a tile's ground, shared by a picture (app-tiles.tsx) and a
 * silhouette: a step above the ground — the page's tone in light, a card's
 * in dark.
 */
export const tileSheet = stylex.create({
  sheet: {
    display: "block",
    width: "72%",
    aspectRatio: "16 / 10",
    overflow: "clip",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: `light-dark(${colors.background}, ${colors.card})`,
    boxShadow: `0 0 0 1px ${colors.border}, 0 12px 28px -16px ${colors.shadowColorSoft}`,
  },
});

const styles = stylex.create({
  ink: { fill: ink },
  soft: { fill: inkSoft },
  hair: { stroke: colors.border, strokeWidth: 0.6, fill: "none" },
  line: {
    stroke: inkLine,
    strokeWidth: 1.1,
    fill: "none",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
});

/** The pages an App without a picture may show. */
export const silhouettes = [
  "table",
  "list",
  "form",
  "board",
  "columns",
  "line",
  "calendar",
  "gallery",
  "document",
  "timeline",
] as const;
export type Silhouette = (typeof silhouettes)[number];

/**
 * The words that say what kind of App a name is, in the five languages the
 * product speaks, case and accents folded (`fold`), each word once, with
 * the pages that kind may draw. First the kinds of page (a dashboard, a
 * calendar, a form), which win over the second, what an App is about (its
 * invoices, its money): a "Finance Dashboard" is figures, never a table.
 */
const kinds: readonly {
  words: readonly string[];
  /** Shorter endings a Dutch or German compound may close with ("Kundenliste"). */
  endings?: readonly string[];
  pages: readonly Silhouette[];
}[] = [
  {
    // Figures: a dashboard, a report, an overview.
    words: [
      "dashboard",
      "dashboards",
      "report",
      "reports",
      "reporting",
      "overview",
      "analytics",
      "metrics",
      "kpi",
      "kpis",
      "statistics",
      "stats",
      "forecast",
      "rapport",
      "rapportage",
      "overzicht",
      "statistieken",
      "prognose",
      "berichte",
      "ubersicht",
      "uebersicht",
      "auswertung",
      "kennzahlen",
      "statistik",
      "statistiken",
      "informe",
      "informes",
      "panel",
      "resumen",
      "estadisticas",
      "metricas",
      "prevision",
      "apercu",
      "statistiques",
      "indicateurs",
      "bilan",
    ],
    pages: ["columns", "line"],
  },
  {
    // A board of stages.
    words: [
      "board",
      "pipeline",
      "kanban",
      "sprint",
      "sprints",
      "bord",
      "pijplijn",
      "trechter",
      "tablero",
      "embudo",
    ],
    pages: ["board", "list"],
  },
  {
    // A calendar or a schedule.
    words: [
      "calendar",
      "schedule",
      "planner",
      "rota",
      "roster",
      "agenda",
      "bookings",
      "shifts",
      "kalender",
      "planning",
      "rooster",
      "diensten",
      "reserveringen",
      "terminplan",
      "dienstplan",
      "schichtplan",
      "buchungen",
      "zeitplan",
      "calendario",
      "horario",
      "turnos",
      "reservas",
      "planificacion",
      "calendrier",
      "horaires",
      "reservations",
    ],
    pages: ["calendar", "timeline"],
  },
  {
    // Steps along a line.
    words: [
      "roadmap",
      "timeline",
      "steps",
      "milestones",
      "journey",
      "onboarding",
      "tijdlijn",
      "stappenplan",
      "mijlpalen",
      "inwerken",
      "zeitleiste",
      "fahrplan",
      "meilensteine",
      "einarbeitung",
      "cronograma",
      "hitos",
      "etapas",
      "chronologie",
      "jalons",
      "etapes",
    ],
    pages: ["timeline", "board", "calendar"],
  },
  {
    // A form to fill in.
    words: [
      "form",
      "forms",
      "request",
      "requests",
      "intake",
      "survey",
      "feedback",
      "formulier",
      "aanvraag",
      "aanvragen",
      "enquete",
      "aanmelding",
      "verzoek",
      "formular",
      "antrag",
      "antrage",
      "antraege",
      "anfrage",
      "umfrage",
      "anmeldung",
      "formulario",
      "solicitud",
      "solicitudes",
      "encuesta",
      "inscripcion",
      "formulaire",
      "demande",
      "demandes",
      "inscription",
    ],
    pages: ["form", "document"],
  },
  {
    // A gallery of things.
    words: [
      "gallery",
      "catalog",
      "catalogue",
      "products",
      "assets",
      "library",
      "portfolio",
      "galerij",
      "catalogus",
      "producten",
      "bibliotheek",
      "galerie",
      "katalog",
      "produkte",
      "bibliothek",
      "galeria",
      "catalogo",
      "productos",
      "biblioteca",
      "produits",
      "bibliotheque",
    ],
    pages: ["gallery", "table"],
  },
  {
    // Pages of words.
    words: [
      "docs",
      "document",
      "documents",
      "notes",
      "wiki",
      "policy",
      "policies",
      "handbook",
      "contract",
      "contracts",
      "proposal",
      "proposals",
      "manual",
      "documenten",
      "notities",
      "beleid",
      "handboek",
      "contracten",
      "offerte",
      "offertes",
      "handleiding",
      "dokumente",
      "notizen",
      "richtlinie",
      "richtlinien",
      "handbuch",
      "vertrag",
      "vertrage",
      "vertraege",
      "angebot",
      "documentos",
      "notas",
      "politica",
      "contrato",
      "contratos",
      "propuesta",
      "politique",
      "contrat",
      "contrats",
      "proposition",
    ],
    pages: ["document", "list"],
  },
  {
    // What an App keeps a record of: its invoices, clients, orders.
    words: [
      "log",
      "list",
      "table",
      "tracker",
      "invoice",
      "invoices",
      "register",
      "inventory",
      "orders",
      "crm",
      "contacts",
      "clients",
      "customers",
      "leads",
      "suppliers",
      "logboek",
      "lijst",
      "lijsten",
      "tabel",
      "tabellen",
      "facturen",
      "factuur",
      "voorraad",
      "bestellingen",
      "klanten",
      "contacten",
      "leveranciers",
      "liste",
      "listen",
      "listes",
      "tabelle",
      "rechnung",
      "rechnungen",
      "verzeichnis",
      "inventar",
      "bestellungen",
      "kunden",
      "kontakte",
      "lieferanten",
      "registro",
      "lista",
      "tabla",
      "factura",
      "facturas",
      "inventario",
      "pedidos",
      "clientes",
      "contactos",
      "proveedores",
      "journal",
      "facture",
      "factures",
      "inventaire",
      "commandes",
      "fournisseurs",
    ],
    endings: ["liste", "lijst", "tabel"],
    pages: ["table", "list"],
  },
  {
    // What an App counts: its money.
    words: [
      "finance",
      "finances",
      "revenue",
      "budget",
      "budgets",
      "sales",
      "costs",
      "expenses",
      "financien",
      "omzet",
      "begroting",
      "verkoop",
      "kosten",
      "uitgaven",
      "finanzen",
      "umsatz",
      "vertrieb",
      "ausgaben",
      "finanzas",
      "ingresos",
      "presupuesto",
      "ventas",
      "costes",
      "gastos",
      "ventes",
      "couts",
      "depenses",
    ],
    pages: ["columns", "line", "table"],
  },
];

/** `text` in lower case without its accents ("Übersicht", "übersicht" → "ubersicht"). */
const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase();

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * The shortest word a longer one may end in and still mean it: the last
 * part of a Dutch or German compound is what it is ("Verlofkalender" is a
 * calendar, "Klantenoverzicht" an overview). Shorter endings that are safe
 * on compounds ("Kundenliste", "Klantenlijst", "Prijstabel") sit in a
 * kind's `endings`.
 */
const shortestEnding = 6;

/** Which of `kinds` the word `word` says, or -1. */
const kindOfWord = (word: string): number => {
  const whole = kinds.findIndex(({ words }) => words.includes(word));
  return whole === -1
    ? kinds.findIndex(
        ({ words, endings = [] }) =>
          words.some(
            (each) => each.length >= shortestEnding && word.endsWith(each)
          ) || endings.some((each) => word.endsWith(each))
      )
    : whole;
};

/** The pages `name` says its App's kind may draw, or every one. */
const pagesSaid = (name: string): readonly Silhouette[] => {
  const said = [...segmenter.segment(fold(name))]
    .filter(({ isWordLike }) => isWordLike === true)
    .map(({ segment }) => kindOfWord(segment))
    .filter((kind) => kind !== -1);
  return said.length === 0
    ? silhouettes
    : (kinds[Math.min(...said)]?.pages ?? silhouettes);
};

/** `text` as a number, the same on every visit. */
const hashOf = (text: string): number => {
  let hash = 7;
  for (let at = 0; at < text.length; at += 1) {
    hash = (hash * 31 + (text.codePointAt(at) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/** The `n`th of a page's measures, in [0, 1), from its App's `seed`. */
const pick = (seed: number, n: number): number => {
  const wave = Math.sin(seed * 12.9898 + (n + 1) * 78.233) * 43_758.5453;
  return wave - Math.floor(wave);
};

/** The page an App without a picture shows: by what its name says, else by its id. */
export const silhouetteOf = ({
  id,
  name,
}: {
  id: string;
  name: string;
}): Silhouette => {
  const pages = pagesSaid(name);
  return pages[hashOf(id) % pages.length] ?? "table";
};

/** What a page is drawn from: its App's seed. */
interface Drawn {
  seed: number;
}

const start = 10;
const end = 150;
const span = end - start;

const Bar = ({
  x,
  y,
  w,
  h = 3.2,
  strong = false,
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  strong?: boolean;
}) => (
  <rect
    height={h}
    rx={h / 2}
    width={w}
    x={x}
    y={y}
    {...stylex.props(strong ? styles.ink : styles.soft)}
  />
);

const Hair = ({
  x1 = start,
  x2 = end,
  y1,
  y2 = y1,
}: {
  x1?: number;
  x2?: number;
  y1: number;
  y2?: number;
}) => <line x1={x1} x2={x2} y1={y1} y2={y2} {...stylex.props(styles.hair)} />;

/** Every page's head: its title, an action, a hairline under them. */
const Head = ({ seed }: Drawn) => (
  <>
    <Bar h={5} strong w={26 + pick(seed, 1) * 20} x={start} y={8.5} />
    <rect
      height={8}
      rx={4}
      width={22}
      x={end - 22}
      y={7}
      {...stylex.props(styles.soft)}
    />
    <Hair x1={0} x2={160} y1={20.5} />
  </>
);

const Table = ({ seed }: Drawn) => {
  const columns = [0, 0.4, 0.66, 0.86];
  return (
    <>
      {columns.map((at, c) => (
        <Bar
          key={`head-${String(c)}`}
          w={10 + pick(seed, 10 + c) * 10}
          x={start + at * span}
          y={27}
        />
      ))}
      {[0, 1, 2, 3, 4, 5].map((row) => {
        const y = 37 + row * 10;
        return (
          <g key={`row-${String(row)}`}>
            <Hair y1={y - 3.5} />
            <Bar
              strong
              w={span * (0.18 + pick(seed, 20 + row) * 0.14)}
              x={start}
              y={y}
            />
            <Bar
              w={span * (0.1 + pick(seed, 30 + row) * 0.1)}
              x={start + 0.4 * span}
              y={y}
            />
            <Bar
              w={span * (0.08 + pick(seed, 40 + row) * 0.06)}
              x={start + 0.66 * span}
              y={y}
            />
            <circle
              cx={start + 0.86 * span + 2}
              cy={y + 1.6}
              r={1.9}
              {...stylex.props(styles.ink)}
            />
          </g>
        );
      })}
    </>
  );
};

/** A list down the start, the chosen item's details beside it. */
const List = ({ seed }: Drawn) => {
  const chosen = Math.floor(pick(seed, 2) * 5);
  return (
    <>
      {[0, 1, 2, 3, 4].map((row) => {
        const y = 25 + row * 14.5;
        return (
          <g key={`item-${String(row)}`}>
            {row === chosen ? (
              <rect
                height={12.5}
                rx={2.5}
                width={54}
                x={start - 3}
                y={y - 2}
                {...stylex.props(styles.soft)}
              />
            ) : null}
            <circle
              cx={start + 3}
              cy={y + 4.2}
              r={3}
              {...stylex.props(styles.ink)}
            />
            <Bar
              strong
              w={18 + pick(seed, 50 + row) * 16}
              x={start + 9}
              y={y + 0.8}
            />
            <Bar w={12 + pick(seed, 60 + row) * 14} x={start + 9} y={y + 5.6} />
          </g>
        );
      })}
      <Hair x1={67} x2={67} y1={20.5} y2={100} />
      <Bar h={6} strong w={30 + pick(seed, 3) * 22} x={75} y={28} />
      {[0, 1, 2].map((n) => (
        <Bar
          key={`line-${String(n)}`}
          w={(end - 75) * (0.6 + pick(seed, 70 + n) * 0.38)}
          x={75}
          y={40 + n * 7}
        />
      ))}
      <rect
        height={24}
        rx={3}
        width={end - 75}
        x={75}
        y={66}
        {...stylex.props(styles.soft)}
      />
    </>
  );
};

const Form = ({ seed }: Drawn) => {
  const field = span * 0.56;
  return (
    <>
      {[0, 1, 2].map((n) => {
        const y = 28 + n * 17;
        return (
          <g key={`field-${String(n)}`}>
            <Bar w={14 + pick(seed, 60 + n) * 12} x={start} y={y} />
            <rect
              height={9}
              rx={2.5}
              width={field * (n === 1 ? 0.62 : 1)}
              x={start}
              y={y + 5}
              {...stylex.props(styles.soft)}
            />
          </g>
        );
      })}
      <rect
        height={8}
        rx={4}
        width={24}
        x={start}
        y={82}
        {...stylex.props(styles.ink)}
      />
      {[0, 1, 2, 3].map((n) => (
        <Bar
          key={`aside-${String(n)}`}
          w={span * (0.22 + pick(seed, 70 + n) * 0.12)}
          x={start + field + span * 0.08}
          y={33 + n * 7}
        />
      ))}
    </>
  );
};

const Board = ({ seed }: Drawn) => {
  const gap = 5;
  const column = (span - gap * 2) / 3;
  return (
    <>
      {[0, 1, 2].map((c) => {
        const x = start + c * (column + gap);
        let y = 35;
        const cards: ReactNode[] = [];
        for (let n = 0; n < 3; n += 1) {
          const h = 13 + pick(seed, 80 + c * 3 + n) * 9;
          if (y + h > 96) {
            break;
          }
          cards.push(
            <g key={`card-${String(n)}`}>
              <rect
                height={h}
                rx={3}
                width={column}
                x={x}
                y={y}
                {...stylex.props(styles.soft)}
              />
              <Bar
                h={2.6}
                strong
                w={column * (0.4 + pick(seed, 90 + c * 3 + n) * 0.35)}
                x={x + 4}
                y={y + 4}
              />
            </g>
          );
          y += h + 4;
        }
        return (
          <g key={`column-${String(c)}`}>
            <Bar w={12 + pick(seed, 100 + c) * 10} x={x} y={27} />
            {cards}
          </g>
        );
      })}
    </>
  );
};

/** Three figures across the top of a dashboard. */
const Figures = ({ seed }: Drawn) => (
  <>
    {[0, 1, 2].map((n) => (
      <g key={`figure-${String(n)}`}>
        <Bar
          w={12 + pick(seed, 120 + n) * 8}
          x={start + (n * span) / 3}
          y={27}
        />
        <Bar
          h={7}
          strong
          w={20 + pick(seed, 130 + n) * 14}
          x={start + (n * span) / 3}
          y={33}
        />
      </g>
    ))}
    <Hair y1={92} />
  </>
);

/** Heights of a chart's points, from the App's seed. */
const heightsOf = (seed: number, count: number) =>
  Array.from(
    { length: count },
    (_, n) => (0.15 + pick(seed, 110 + n) * 0.7) * 34
  );

const Columns = (drawn: Drawn) => {
  const width = span / 10;
  return (
    <>
      <Figures {...drawn} />
      {heightsOf(drawn.seed, 10).map((height, n) => (
        <rect
          height={height}
          key={`column-${String(n)}`}
          rx={1.5}
          width={width - 3.5}
          x={start + n * width + 1.75}
          y={92 - height}
          {...stylex.props(styles.soft)}
        />
      ))}
    </>
  );
};

const Line = (drawn: Drawn) => {
  const points = heightsOf(drawn.seed, 9).map(
    (height, n) =>
      `${(start + (span * n) / 8).toFixed(1)},${(92 - height).toFixed(1)}`
  );
  return (
    <>
      <Figures {...drawn} />
      <polygon
        points={[...points, `${String(end)},92`, `${String(start)},92`].join(
          " "
        )}
        {...stylex.props(styles.soft)}
      />
      <polyline points={points.join(" ")} {...stylex.props(styles.line)} />
    </>
  );
};

/** A week: its days across, a few things booked in them. */
const Calendar = ({ seed }: Drawn) => {
  const day = span / 7;
  const top = 33;
  const hour = 12.6;
  // Each thing in a slot of its own: two in one would darken it.
  const taken = new Set<number>();
  const events = [0, 1, 2, 3, 4, 5].flatMap((n) => {
    const d = Math.floor(pick(seed, 150 + n) * 7);
    const h = Math.floor(pick(seed, 160 + n) * 4);
    const rows = pick(seed, 170 + n) > 0.6 ? 2 : 1;
    const slots = rows === 2 ? [d * 5 + h, d * 5 + h + 1] : [d * 5 + h];
    if (slots.some((slot) => taken.has(slot))) {
      return [];
    }
    for (const slot of slots) {
      taken.add(slot);
    }
    return [{ n, d, h, rows }];
  });
  return (
    <>
      {[0, 1, 2, 3, 4, 5, 6].map((d) => (
        <g key={`day-${String(d)}`}>
          <Bar w={day * 0.45} x={start + d * day + day * 0.27} y={26} />
          {d > 0 ? (
            <Hair x1={start + d * day} x2={start + d * day} y1={top} y2={96} />
          ) : null}
        </g>
      ))}
      {[0, 1, 2, 3, 4].map((h) => (
        <Hair key={`hour-${String(h)}`} y1={top + h * hour} />
      ))}
      {events.map(({ n, d, h, rows }) => (
        <g key={`event-${String(n)}`}>
          <rect
            height={rows * hour - 2.4}
            rx={2}
            width={day - 2.4}
            x={start + d * day + 1.2}
            y={top + h * hour + 1.2}
            {...stylex.props(styles.soft)}
          />
          <Bar
            h={2.2}
            strong
            w={(day - 2.4) * 0.6}
            x={start + d * day + 3}
            y={top + h * hour + 3.4}
          />
        </g>
      ))}
    </>
  );
};

/** Cards in a grid, each a picture and its words. */
const Gallery = ({ seed }: Drawn) => {
  const gap = 5;
  const card = (span - gap * 3) / 4;
  return (
    <>
      {[0, 1].map((row) =>
        [0, 1, 2, 3].map((c) => {
          const x = start + c * (card + gap);
          const y = 27 + row * 36;
          const n = row * 4 + c;
          return (
            <g key={`card-${String(n)}`}>
              <rect
                height={20}
                rx={3}
                width={card}
                x={x}
                y={y}
                {...stylex.props(styles.soft)}
              />
              <Bar
                h={2.8}
                strong
                w={card * (0.5 + pick(seed, 180 + n) * 0.4)}
                x={x}
                y={y + 24}
              />
              <Bar
                h={2.6}
                w={card * (0.3 + pick(seed, 190 + n) * 0.3)}
                x={x}
                y={y + 29.5}
              />
            </g>
          );
        })
      )}
    </>
  );
};

/** A page of words: a heading, paragraphs, a figure among them. */
const Document = ({ seed }: Drawn) => {
  const left = 38;
  const width = 84;
  const lines = [30, 36, 42, 48, 72, 78, 84, 90];
  return (
    <>
      <Bar
        h={6}
        strong
        w={width * (0.5 + pick(seed, 4) * 0.3)}
        x={left}
        y={26}
      />
      {lines.map((y, n) => (
        <Bar
          key={`line-${String(n)}`}
          w={
            width *
            (n === 3 || n === 7
              ? 0.35 + pick(seed, 200 + n) * 0.3
              : 0.85 + pick(seed, 200 + n) * 0.15)
          }
          x={left}
          y={y + 6}
        />
      ))}
      <rect
        height={16}
        rx={3}
        width={width}
        x={left}
        y={58}
        {...stylex.props(styles.soft)}
      />
    </>
  );
};

/** Steps down a line, the first ones done. */
const Timeline = ({ seed }: Drawn) => {
  const done = 1 + Math.floor(pick(seed, 5) * 3);
  return (
    <>
      <Hair x1={start + 5} x2={start + 5} y1={30} y2={92} />
      {[0, 1, 2, 3].map((n) => {
        const y = 30 + n * 20;
        return (
          <g key={`step-${String(n)}`}>
            <circle
              cx={start + 5}
              cy={y}
              r={3.4}
              {...stylex.props(n < done ? styles.ink : styles.soft)}
            />
            <Bar
              strong
              w={30 + pick(seed, 210 + n) * 30}
              x={start + 15}
              y={y - 3.6}
            />
            <Bar w={50 + pick(seed, 220 + n) * 40} x={start + 15} y={y + 1.6} />
            <Bar w={14} x={end - 14} y={y - 3.6} />
          </g>
        );
      })}
    </>
  );
};

const pages: Record<Silhouette, (drawn: Drawn) => ReactNode> = {
  table: Table,
  list: List,
  form: Form,
  board: Board,
  columns: Columns,
  line: Line,
  calendar: Calendar,
  gallery: Gallery,
  document: Document,
  timeline: Timeline,
};

/** The silhouette of the page of the App `app`, on a picture's sheet. */
export const AppSilhouette = ({
  app,
}: {
  app: { id: string; name: string };
}) => {
  const silhouette = silhouetteOf(app);
  const Page = pages[silhouette];
  const drawn = { seed: hashOf(app.id) };
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMidYMid slice"
      viewBox="0 0 160 100"
      {...stylex.props(tileSheet.sheet)}
    >
      <Head {...drawn} />
      <Page {...drawn} />
    </svg>
  );
};
