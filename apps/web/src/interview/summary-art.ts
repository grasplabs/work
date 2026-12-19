import {
  CalendarIcon,
  ClockIcon,
  FileInvoiceIcon,
  MailIcon,
  UsersIcon,
  WorkflowIcon,
  SparklesIcon,
  ClipboardListIcon,
  ChartLineIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

const topics = [
  { words: /inbox|mail|postvak|posteingang|correo|courriel/iu, icon: MailIcon },
  {
    words:
      /hour|minute|schedule|\btime\b|\buur|uren\b|stund|zeit|hora|heure|temps/iu,
    icon: ClockIcon,
  },
  {
    words: /hand ?over|handoff|automat|overdracht|übergabe|traspaso|relais/iu,
    icon: WorkflowIcon,
  },
  {
    words:
      /invoice|purchase order|\bpos?\b|document|factu|rechnung|bestellung|pedido|commande|\bpdf\b/iu,
    icon: FileInvoiceIcon,
  },
  {
    words:
      /weekly|monthly|friday|week|maand|vrijdag|woche|monat|freitag|seman|mensual|viernes|semaine|mois|vendredi/iu,
    icon: CalendarIcon,
  },
  {
    words:
      /team|approv|people|colleg|goedkeur|freigabe|equipo|aprob|équipe|validat/iu,
    icon: UsersIcon,
  },
];
const other = [ClipboardListIcon, SparklesIcon, ChartLineIcon];

/** Prefer another topic of the same point to repeating the previous emblem. */
export const summaryArt = (points: readonly { text: string }[]) => {
  let previous: IconData | undefined;
  let next = 0;
  return points.map(({ text }) => {
    const matches = topics.filter(({ words }) => words.test(text));
    let icon = matches.find((topic) => topic.icon !== previous)?.icon;
    if (!icon) {
      icon = other[next % other.length] ?? SparklesIcon;
      next += 1;
    }
    previous = icon;
    return icon;
  });
};
