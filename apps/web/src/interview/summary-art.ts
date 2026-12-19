import { workIcons } from "../work-icons/index.ts";
import type { WorkIcon } from "../work-icons/index.ts";

const topics: { words: RegExp; icon: WorkIcon }[] = [
  {
    words: /inbox|mail|postvak|posteingang|correo|courriel/iu,
    icon: "envelope",
  },
  {
    words:
      /hour|minute|schedule|\btime\b|\buur|uren\b|stund|zeit|hora|heure|temps/iu,
    icon: "clock",
  },
  {
    words:
      /receipt|invoice|purchase order|\bpos?\b|bestellung|factu|rechnung|pedido|commande/iu,
    icon: "receipt",
  },
  { words: /file|document|bestand|datei|fichier|archivo|pdf/iu, icon: "files" },
  { words: /report|chart|rapport|bericht|informe/iu, icon: "chart" },
  {
    words: /remind|notif|herinner|erinner|rappel|recordatorio/iu,
    icon: "bell",
  },
  { words: /checklist|task|taak|aufgabe|tâche|tarea/iu, icon: "checklist" },
  { words: /sheet|excel|table|tabel|tabla/iu, icon: "table" },
  { words: /link|\blien\b|enlace/iu, icon: "link" },
  { words: /phone|call|telefoon|anruf|appel|llamad/iu, icon: "phone" },
  { words: /ship|deliver|pakket|paket|colis|paquete/iu, icon: "package" },
  { words: /draft|writ|schrij|schreib|rédig|escrib/iu, icon: "pen" },
  { words: /search|zoek|such|recherch|busc/iu, icon: "search" },
  { words: /secur|compliance|veilig|sicher|sécur|segur/iu, icon: "shield" },
  { words: /bank|payment|betaling|zahlung|paiement|pago/iu, icon: "bank" },
  { words: /urgent|spoed|dring/iu, icon: "bolt" },
  { words: /chat|message|bericht|mensaje/iu, icon: "chat" },
  {
    words: /hand ?over|handoff|automat|overdracht|übergabe|traspaso|relais/iu,
    icon: "workflow",
  },
  {
    words:
      /weekly|monthly|friday|week|maand|vrijdag|woche|monat|freitag|seman|mensual|viernes|semaine|mois|vendredi/iu,
    icon: "calendar",
  },
  {
    words:
      /team|approv|people|colleg|goedkeur|freigabe|equipo|aprob|équipe|validat/iu,
    icon: "badge",
  },
];

const alternatives: WorkIcon[] = [
  "files",
  "chart",
  "chat",
  "calendar",
  "badge",
  "bell",
];
const hues = ["amber", "evergreen", "blue", "rose", "iris", "honey"] as const;

export interface SummaryArt {
  icon: WorkIcon;
  hue: (typeof hues)[number];
}

// Deal the artwork once, when Stephen reads the points. Edits and undo
// keep the point's art, even when its neighbours or its position change.
export const summaryArt = (points: readonly { id: string; text: string }[]) => {
  const recent: SummaryArt[] = [];
  return points.map(({ id, text }) => {
    let seed = 0;
    for (const letter of id + text) {
      seed = (seed * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
    }
    const start = seed % alternatives.length;
    const candidates = [
      ...topics.filter(({ words }) => words.test(text)).map(({ icon }) => icon),
      ...alternatives.slice(start),
      ...alternatives.slice(0, start),
    ];
    const last = recent.at(-1);
    const icon =
      candidates.find(
        (key) => !last || workIcons[key] !== workIcons[last.icon]
      ) ?? "files";
    const choices = hues.filter(
      (hue) => !recent.some((each) => each.hue === hue)
    );
    const hue =
      choices[Math.floor(seed / alternatives.length) % choices.length] ??
      "amber";
    const art = { icon, hue };
    recent.push(art);
    // Keep a full row distinct from the card starting the next one.
    if (recent.length > 3) {
      recent.shift();
    }
    return { id, text, art };
  });
};
