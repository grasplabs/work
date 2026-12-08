import { use } from "react";
import type { ComponentType, ReactNode } from "react";

// A component whose code is a file of its own, loaded ahead where the page
// knows it will be drawn (a route's loader, a question about to open a
// chat). Once loaded it draws at once, in the very render that first
// shows it: React's `lazy` waits on its first draw even then, so a
// change of address would commit its loading view and the page's fade
// (navigation.ts) land on that. Where nothing loaded it ahead, the first
// draw waits for it under the nearest Suspense. A load that fails is
// thrown to the draw's error boundary, and the one who loaded it ahead
// hears it, as a route's loader that rejects shows the page's error; the
// next ask ahead (Try again) loads it anew.

/** `load`'s component, drawn at once once loaded, and how to load it ahead. */
export const loadedAhead = <Props extends object>(
  load: () => Promise<ComponentType<Props>>
): {
  /** The component itself: at once once loaded, else once its code comes. */
  Component: (props: Props) => ReactNode;
  /** Loads its code ahead, once at a time; rejects with a failed load. */
  ahead: () => Promise<void>;
} => {
  let loaded: ComponentType<Props> | undefined;
  let loading: Promise<ComponentType<Props>> | undefined;
  // The last load that failed, for a draw to throw to its error boundary
  // rather than start another as it renders again; only an ask ahead
  // starts one anew.
  let failed: Promise<ComponentType<Props>> | undefined;
  // Not async: the one load under way is handed on as it is, so every
  // draw that waits for it waits on the same promise.
  // oxlint-disable-next-line typescript/promise-function-async -- see above
  const started = (): Promise<ComponentType<Props>> => {
    if (loading === undefined) {
      const attempt = (async () => {
        const component = await load();
        loaded = component;
        return component;
      })();
      loading = attempt;
      failed = undefined;
      // Heard before any draw waiting on it: a failed load is let go of
      // first, so a draw it wakes throws it rather than loading again.
      void (async () => {
        try {
          await attempt;
        } catch {
          loading = undefined;
          failed = attempt;
        }
      })();
    }
    return loading;
  };
  const Component = (props: Props): ReactNode => {
    const Drawn = loaded ?? use(loading ?? failed ?? started());
    return <Drawn {...props} />;
  };
  return {
    Component,
    ahead: async () => {
      await started();
    },
  };
};
