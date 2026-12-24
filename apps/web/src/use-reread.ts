import { useRouter } from "@tanstack/react-router";
import type { RegisteredRouter, RouteIds } from "@tanstack/react-router";

/**
 * Reads the page at `routeId` again, and that page alone: what the frame
 * round it read stays as it is. Waited for (`sync`), so a change shows
 * once it is read again.
 */
export const useReread = (
  routeId: RouteIds<RegisteredRouter["routeTree"]>
): (() => Promise<void>) => {
  const router = useRouter();
  return async () => {
    await router.invalidate({
      filter: (match) => match.routeId === routeId,
      sync: true,
    });
  };
};
