/**
 * What a company's own Workers and databases used over the last days, as
 * Cloudflare's analytics estimate it (the deployer's
 * src/clients/use.ts): on its Setup as facts, and on Home as a line per
 * organization, so the ones that use the most stand out. A read that
 * failed says so, and one of a company with nothing deployed says that:
 * never a zero that reads as no use.
 */
import { hostingUseDays } from "@grasp-os/shared/deployer/hosting";
import type {
  HostingUse,
  HostingUseRead,
} from "@grasp-os/shared/deployer/hosting";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Suspense, use } from "react";

import { Group, Quiet } from "./setup-parts.tsx";
import { computeTime, plural, shortCount } from "./words.ts";

/** What stands for a read that failed, in a line. */
export const hostingUnreadLine = "Its use can’t be read now.";

/** Client `clientId`'s own use in `byClient`; undefined for one with nothing deployed. */
export const ownHostingUse = (
  byClient: Record<string, HostingUse>,
  clientId: string
): HostingUse | undefined =>
  Object.hasOwn(byClient, clientId) ? byClient[clientId] : undefined;

/** Its requests, counted: "1 request", "8 thousand requests". */
export const requestsWords = (requests: number): string =>
  `${shortCount(requests)} ${plural(requests, "request", "requests")}`;

/** Its use as Home says it in a line: its requests, then its CPU time. */
export const hostingLine = (counted: HostingUse): string =>
  `${requestsWords(counted.requests)}, ${computeTime(counted.cpuMs)} CPU`;

/** Its requests in a line: how many, and how many failed. */
const requestsLine = ({ requests, errors }: HostingUse): string =>
  `${shortCount(requests)}, ${errors === 0 ? "none" : shortCount(errors)} failed`;

/** Each fact: its id, its label, and its value. */
const facts: readonly (readonly [
  string,
  string,
  (counted: HostingUse) => string,
])[] = [
  ["requests", "Requests", requestsLine],
  ["cpu", "CPU time", ({ cpuMs }) => computeTime(cpuMs)],
  [
    "objects",
    "Durable Object requests",
    ({ objectRequests }) => shortCount(objectRequests),
  ],
  ["read", "Database rows read", ({ rowsRead }) => shortCount(rowsRead)],
  [
    "written",
    "Database rows written",
    ({ rowsWritten }) => shortCount(rowsWritten),
  ],
];

/** Its use as facts; each holding its room while it is read (null). */
const hostingFacts = (counted: HostingUse | null): KeyValueItem[] =>
  facts.map(([id, label, value]) =>
    counted === null
      ? { id, label, value: "", loading: true }
      : { id, label, value: value(counted) }
  );

/** Client `clientId`'s use once read, or why it isn't there. */
const HostingFacts = ({
  clientId,
  read,
}: {
  clientId: string;
  read: Promise<HostingUseRead | null>;
}) => {
  const answer = use(read);
  if (answer === null || answer.state === "unread") {
    return <Quiet>{hostingUnreadLine}</Quiet>;
  }
  const own = ownHostingUse(answer.byClient, clientId);
  return own === undefined ? (
    <Quiet>Nothing of it is deployed to count yet.</Quiet>
  ) : (
    <KeyValueList divided items={hostingFacts(own)} orientation="horizontal" />
  );
};

/**
 * Its use over the last days, on its Setup: read apart, so the rest of
 * the Setup never waits on Cloudflare.
 */
export const HostingUsePart = ({
  clientId,
  read,
}: {
  clientId: string;
  read: Promise<HostingUseRead | null>;
}) => (
  <Group
    description="Cloudflare’s estimates, a few minutes behind. Its files and its Durable Objects’ time and storage aren’t in them."
    id="use"
    title={`Use, last ${hostingUseDays} days`}
  >
    <Suspense
      fallback={
        <KeyValueList
          divided
          items={hostingFacts(null)}
          orientation="horizontal"
        />
      }
    >
      <HostingFacts clientId={clientId} read={read} />
    </Suspense>
  </Group>
);
