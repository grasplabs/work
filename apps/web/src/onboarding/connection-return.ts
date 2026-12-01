import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import { connectionErrorMessage } from "../connection-errors.ts";

// A sign-in a setup step started that didn't finish comes back to that
// step with `connectionError=<code>` (core's connection callback): the step
// says so as the Connectors page does (connection-errors.ts), with what to
// do, and the code leaves the address so a reload or a later visit doesn't
// say it again. Anyone can put anything in a link, so only a known code
// picks the words, and the value itself is never shown.

const failedSchema = z.object({ connectionError: z.string().min(1).max(64) });

/** What a setup step says of a sign-in that came back without connecting, once; null when it didn't come back so. */
export const useConnectionReturn = (): string | null => {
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
          const { connectionError: _gone, ...rest } = previous;
          return rest;
        },
        replace: true,
      });
    }
  }, [code, navigate]);
  return kept === null ? null : connectionErrorMessage(kept);
};
