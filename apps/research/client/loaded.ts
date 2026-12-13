import { useEffect, useState } from "react";

/**
 * What `load` answers, once on arrival: `undefined` until it does, and
 * `"failed"` when it can't. To load again, give the component a new key.
 */
export const useLoaded = <T>(
  load: () => Promise<T>
): T | "failed" | undefined => {
  const [loaded, setLoaded] = useState<T | "failed">();
  useEffect(() => {
    let current = true;
    const read = async () => {
      let value: T | "failed";
      try {
        value = await load();
      } catch {
        value = "failed";
      }
      if (current) {
        setLoaded(value);
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [load]);
  return loaded;
};
