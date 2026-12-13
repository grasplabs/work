import type { ResearchContent } from "@grasp-os/shared/interview-lab";

import { stages } from "../edge/stages.ts";

// The portal's addresses, as plain paths the Worker serves the page on. A
// piece of content lives at /<its kind, plural>/<its slug>, the interview
// experiment too (/experiments/interview), so one rule names them all.

export type ContentKind = ResearchContent["kind"];

export const contentKinds = [
  "experiment",
  "study",
  "paper",
  "benchmark",
  "survey",
  "dataset",
  "demo",
] as const satisfies readonly ContentKind[];

const plurals: Record<ContentKind, string> = {
  experiment: "experiments",
  study: "studies",
  paper: "papers",
  benchmark: "benchmarks",
  survey: "surveys",
  dataset: "datasets",
  demo: "demos",
};

export const infoPages = ["about", "methodology", "privacy"] as const;
export type InfoPage = (typeof infoPages)[number];

export type Route =
  | { page: "home" }
  | { page: "info"; name: InfoPage }
  | { page: "content"; kind: ContentKind; slug: string }
  | { page: "missing" };

export const interviewPath = "/experiments/interview";

// Only old invitation pages use the upstream host. Return to the public
// catalog without forwarding a private link's query or fragment.
export const anotherInterview = (origin: string) => {
  const stage = Object.values(stages).find((item) => item.upstream === origin);
  return stage ? `https://${stage.domain}${interviewPath}` : interviewPath;
};

export const pathOf = ({
  kind,
  slug,
}: Pick<ResearchContent, "kind" | "slug">): string =>
  `/${plurals[kind]}/${slug}`;

const isInfo = (name: string): name is InfoPage =>
  infoPages.some((page) => page === name);

export const routeOf = (pathname: string): Route => {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length === 0) {
    return { page: "home" };
  }
  const [first = "", slug] = parts;
  if (parts.length === 1 && isInfo(first)) {
    return { page: "info", name: first };
  }
  const kind = contentKinds.find((each) => plurals[each] === first);
  if (parts.length === 2 && kind !== undefined && slug !== undefined) {
    return { page: "content", kind, slug };
  }
  return { page: "missing" };
};

/** Whether a visit carries a private invitation to claim: `?i=<id>`. */
export const inviteOf = (search: string): string | null => {
  const id = new URLSearchParams(search).get("i");
  return id === null || id === "" ? null : id;
};

/** The kinds that have something to show, in the portal's order. */
export const kindsIn = (content: readonly ResearchContent[]): ContentKind[] =>
  contentKinds.filter((kind) => content.some((each) => each.kind === kind));

/** Featured first, then as the catalog lists them. */
export const ordered = (
  content: readonly ResearchContent[]
): ResearchContent[] =>
  content.toSorted(
    (left, right) => Number(right.featured) - Number(left.featured)
  );

/** Plain text in paragraphs: a blank line between two. Never markup. */
export const paragraphsOf = (body: string): string[] =>
  body
    .split(/\n\s*\n/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
