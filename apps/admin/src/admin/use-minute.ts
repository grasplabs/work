import { useEffect, useState } from "react";

/** How often the time is read again. */
const minuteMs = 60_000;

/**
 * The time now, read when the component mounts and again each minute
 * after, never while it renders: for words such as "3 days" or "in 20
 * minutes" that move on while the page stays open.
 */
export const useMinute = (): Date => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, minuteMs);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
};
