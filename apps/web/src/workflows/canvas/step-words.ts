import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";

// A step's name as its card, its panel and every list of steps say it, and
// how two of one name are told apart: by a number after it, the same one
// everywhere.

/**
 * Words an ID writes in lower case that read only as their capitals: none
 * that is also an everyday English word ("it", "us", "to"), so a name never
 * shouts one.
 */
const acronyms: ReadonlyMap<string, string> = new Map(
  [
    "AI",
    "API",
    "BCC",
    "CC",
    "CRM",
    "CSV",
    "DNS",
    "ERP",
    "FAQ",
    "HTML",
    "HTTP",
    "HTTPS",
    "IBAN",
    "ID",
    "IDs",
    "JSON",
    "KPI",
    "LLM",
    "MCP",
    "PDF",
    "ROI",
    "SKU",
    "SLA",
    "SMS",
    "SQL",
    "SSO",
    "URI",
    "URL",
    "URLs",
    "UTC",
    "UUID",
    "VAT",
    "XML",
  ].map((acronym) => [acronym.toLowerCase(), acronym])
);

/** "urgentGermanDecision", "send_reply", "mail.send" or "sla" read as words: "Urgent german decision", "Send reply", "Mail send", "SLA". */
export const humanized = (id: string): string => {
  const words = id
    .replaceAll(/[._-]+/gu, " ")
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    // An acronym before a word ("HTMLParser"), but not one made plural
    // ("userIDs", "apiURLs"), whose "s" ends it.
    .replaceAll(
      /(?<upper>[A-Z])(?<next>[A-Z](?!s(?![a-z]))[a-z])/gu,
      "$<upper> $<next>"
    )
    .trim()
    .split(/\s+/u)
    .map(
      (word, index) =>
        acronyms.get(word.toLowerCase()) ??
        // Keep a word in capitals (an acronym, plural too) as it is.
        (index === 0 || /^[A-Z0-9]{2,}s?$/u.test(word)
          ? word
          : word.toLowerCase())
    );
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** A time span, as the format writes one: a count and its unit. */
const spanWritten = /^(?<count>\d+) (?<unit>second|minute|hour|day|week)s?$/u;

/** A time span the format writes ("2 days") as the page's language does; none for anything else. */
export const spanWords = (text: string): string | undefined => {
  const { count, unit } = spanWritten.exec(text)?.groups ?? {};
  return count === undefined || unit === undefined
    ? undefined
    : new Intl.NumberFormat(i18n.locale, {
        style: "unit",
        unit,
        unitDisplay: "long",
      }).format(Number(count));
};

/** A step's name, from its ID and its title: the title, else the ID in words. */
export const stepTitle = (
  id: string,
  title: string | null | undefined
): string =>
  title === null || title === undefined || title.trim() === ""
    ? humanized(id).replace(/\bai(?=\d|\b)/iu, "AI")
    : title;

/** A step's name: its title, else its ID in words. */
export const stepName = (task: DiagramTask): string =>
  stepTitle(task.id, task.label);

/** The name of the path that `task`'s Yes is, for an `if` that names it. */
export const pathName = (task: DiagramTask): string | null =>
  task.kind === "if"
    ? (task.scopes.find(({ kind }) => kind === "then")?.name ?? null)
    : null;

/** Whether `task` is an `if` whose Yes is a path with a name of its own. */
export const isNamed = (task: DiagramTask): boolean => pathName(task) !== null;

/** The name of a step as the draft's text has it: with no title, a branch's is its path's (`case`), as core's diagram says it. */
export const recordName = ({
  id,
  title,
  type,
  case: path,
}: Readonly<Record<string, unknown>>): string =>
  stepTitle(
    String(id),
    [title, type === "if" ? path : undefined].find(
      (each) => typeof each === "string"
    )
  );

/** `name` with the first number after it that makes a name none of `taken` is. */
export const numbered = (name: string, taken: ReadonlySet<string>): string => {
  let count = 2;
  while (taken.has(`${name} ${String(count)}`)) {
    count += 1;
  }
  return `${name} ${String(count)}`;
};

/**
 * What each of `steps` whose name another has before it is called instead,
 * by its ID, in the order the workflow has them. Said, never written: a
 * title stays what a person made it.
 */
export const namesApart = (
  steps: readonly { id: string; name: string }[]
): ReadonlyMap<string, string> => {
  const taken = new Set(steps.map(({ name }) => name));
  const seen = new Set<string>();
  const names = new Map<string, string>();
  for (const { id, name } of steps) {
    if (seen.has(name)) {
      const own = numbered(name, taken);
      taken.add(own);
      names.set(id, own);
    }
    seen.add(name);
  }
  return names;
};

/** Every step of `tasks`, nested ones too, in the diagram's order. */
export const everyTask = (tasks: readonly DiagramTask[]): DiagramTask[] =>
  tasks.flatMap((task) => [
    task,
    ...task.scopes.flatMap((scope) => everyTask(scope.tasks)),
  ]);

/** `diagram` with every two steps of one name told apart; itself where none are. */
export const diagramApart = (diagram: WorkflowDiagram): WorkflowDiagram => {
  const names = namesApart(
    everyTask(diagram.tasks).map((task) => ({
      id: task.id,
      name: stepName(task),
    }))
  );
  if (names.size === 0) {
    return diagram;
  }
  const apart = (tasks: readonly DiagramTask[]): DiagramTask[] =>
    tasks.map((task) => ({
      ...task,
      label: names.get(task.id) ?? task.label,
      scopes: task.scopes.map((scope) => ({
        ...scope,
        tasks: apart(scope.tasks),
      })),
    }));
  return { ...diagram, tasks: apart(diagram.tasks) };
};
