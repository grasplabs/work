import type { ConnectorManifest } from "@grasp-os/runtime/connector";

// How a connector's declared events are named as event types, from its
// manifest alone: for declared-events.ts, on the release's connectors, and
// for connect's build (build.ts), which reads each manifest before the
// release's connectors are bundled and so can't reach declared-events.ts.

/**
 * What separates a declared event's connector from its name in its type:
 * no type of connect's own has it.
 */
export const declaredTypeSeparator = "/";

/**
 * The types of the events `manifest` declares, `<connector>/<event>`:
 * none of its syncs, which are no events a trigger listens for (GRA-2451).
 */
export const typesDeclaredBy = ({
  name,
  events,
}: Pick<ConnectorManifest, "name" | "events">): string[] =>
  Object.entries(events ?? {}).flatMap(([event, { sync }]) =>
    sync === true ? [] : [`${name}${declaredTypeSeparator}${event}`]
  );
