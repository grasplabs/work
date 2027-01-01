import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

// The room beside the sidebar, which one thing at a time may fill, such as
// a document that is open (chat/documents/reader.tsx): it lies over the
// page's card and the chat's, and the sidebar stays in sight and in use.
// What it covers is out of reach meanwhile, by the keyboard and a screen
// reader too, and says so (`data-covered`), so nothing in it goes on
// listening (composer/dictation.ts). It goes when the person goes elsewhere.

const styles = stylex.create({
  // The window's height, which the cards share.
  room: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    height: "100svh",
  },
  bare: { display: "contents" },
});

interface StageRoom {
  /** Where what fills the room is drawn; null until the frame is. */
  place: HTMLElement | null;
  /** Puts what is under it out of reach until undone; `onLeave` runs when the person goes elsewhere. */
  cover: (onLeave: () => void) => () => void;
}

const StageContext = createContext<StageRoom | undefined>(undefined);

/** The room beside the sidebar; undefined where there is no sidebar. */
export const useStage = (): StageRoom | undefined => use(StageContext);

/** Whether `event` follows a link to the page that is open already, in this window. */
const staysHere = (event: MouseEvent): boolean => {
  const { target } = event;
  const link =
    target instanceof Element
      ? target.closest<HTMLAnchorElement>("a[href]")
      : null;
  return (
    link !== null &&
    event.button === 0 &&
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) &&
    link.origin === window.location.origin &&
    link.pathname === window.location.pathname
  );
};

export const Stage = ({ children }: { children: ReactNode }) => {
  const router = useRouter();
  const under = useRef<HTMLDivElement>(null);
  const leaving = useRef<(() => void) | undefined>(undefined);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const unsubscribe = router.subscribe("onResolved", ({ pathChanged }) => {
      if (pathChanged) {
        leaving.current?.();
      }
    });
    // The chat's own link in the sidebar leads back to the chat.
    const pressed = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        place?.contains(event.target) !== true &&
        staysHere(event)
      ) {
        leaving.current?.();
      }
    };
    document.addEventListener("click", pressed);
    return () => {
      unsubscribe();
      document.removeEventListener("click", pressed);
    };
  }, [router, place]);
  const cover = (onLeave: () => void) => {
    const page = under.current;
    leaving.current = onLeave;
    page?.toggleAttribute("inert", true);
    page?.toggleAttribute("data-covered", true);
    return () => {
      leaving.current = undefined;
      page?.toggleAttribute("inert", false);
      page?.toggleAttribute("data-covered", false);
    };
  };
  return (
    <div {...stylex.props(styles.room)}>
      <div ref={under} {...stylex.props(styles.bare)}>
        {/* oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled */}
        <StageContext value={{ place, cover }}>{children}</StageContext>
      </div>
      <div
        data-slot="app-stage"
        ref={setPlace}
        {...stylex.props(styles.bare)}
      />
    </div>
  );
};
