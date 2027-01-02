import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import {
  connectionErrorMessage,
  isKnownConnectionCode,
} from "../errors/connection-errors.ts";

// A sign-in a setup step or a card in a chat started that didn't finish comes
// back to that step or chat with `connectionError=<code>` (core's connection
// callback): the page says so as the Connectors page does
// (errors/connection-errors.ts), with what to do, and the code leaves the
// address so a reload or a later visit doesn't say it again. Where trying the
// same sign-in again may not help, the page is told so (`otherWay`), to offer
// what else it has. Anyone can put anything in a link, so only a known code
// picks the words, and the value itself is never shown.

const failedSchema = z.object({ connectionError: z.string().min(1).max(64) });

/**
 * The codes after which another way in may serve better than the same
 * sign-in again: the service didn't finish it or can't be reached, the
 * account can't read the directory, or a failure on Grasp's side.
 */
const otherWayCodes: ReadonlySet<string> = new Set([
  "connection.provider_refused",
  "connection.provider_unavailable",
  "connection.directory_unreadable",
]);

/** A sign-in that came back without connecting: what the page says, and whether another way in may serve better. */
export interface ConnectionReturn {
  code: string;
  said: string;
  otherWay: boolean;
}

/** What a page says of a sign-in that came back with `code`, a code from a link: never the code itself. */
export const connectionReturnOf = (code: string): ConnectionReturn => ({
  code,
  said: connectionErrorMessage(code),
  otherWay: otherWayCodes.has(code) || !isKnownConnectionCode(code),
});

/** What a page says of a sign-in that came back without connecting, once; null when it didn't come back so. */
export const useConnectionReturn = (): ConnectionReturn | null => {
  const navigate = useNavigate();
  const search: unknown = useSearch({ strict: false });
  const failed = failedSchema.safeParse(search);
  const code = failed.success ? failed.data.connectionError : null;
  // Kept once read: the code leaves the address straight after.
  const [kept, setKept] = useState(code);
  if (code !== null && code !== kept) {
    setKept(code);
  }
  useEffect(() => {
    if (code !== null) {
      void navigate({
        to: ".",
        search: (previous: Record<string, unknown>) => {
          const {
            connectionError: _gone,
            connectionRelease: _release,
            ...rest
          } = previous;
          return rest;
        },
        replace: true,
      });
    }
  }, [code, navigate]);
  return kept === null ? null : connectionReturnOf(kept);
};
