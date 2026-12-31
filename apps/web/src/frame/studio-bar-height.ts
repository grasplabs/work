import { createContext } from "react";

/** Says how tall `element` stands, to `tell`, as what is in it comes, wraps and goes. */
export const followHeight = (
  element: HTMLElement | null,
  tell: (height: number) => void
): (() => void) | undefined => {
  if (element === null) {
    return undefined;
  }
  const read = () => {
    tell(element.getBoundingClientRect().height);
  };
  read();
  const observer = new ResizeObserver(read);
  observer.observe(element);
  return () => {
    observer.disconnect();
  };
};

/**
 * Tells the frame (app-frame.tsx) how tall a studio's bar stands now, for
 * what reaches along the stage under it (`frameVars.stageTop`); `null` as
 * the studio goes. Outside the frame nobody listens.
 */
export const TellStudioBarHeight = createContext<
  (height: number | null) => void
>(() => {
  // No frame around the studio.
});
