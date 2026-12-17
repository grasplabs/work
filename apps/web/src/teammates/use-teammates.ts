import { teammatePageSchema } from "@grasp-os/shared/teammate-actions";
import type {
  TeammateAction,
  TeammatePage,
} from "@grasp-os/shared/teammate-actions";
import { useEffect, useState } from "react";

const request = async (action: TeammateAction, signal?: AbortSignal) => {
  const response = await fetch("/api/teammates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(action),
    signal: signal ?? null,
  });
  if (!response.ok) {
    throw new Error("teammate.conflict");
  }
  return response;
};

export const useTeammates = () => {
  const [page, setPage] = useState<TeammatePage>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const sending =
    page?.items.some(
      (item) => item.status === "approved" || item.status === "drafting"
    ) === true;
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      try {
        const response = await request({ type: "read" }, controller.signal);
        const result = teammatePageSchema.parse(await response.json());
        if (!controller.signal.aborted) {
          setPage(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
        }
      }
    };
    void read();
    const refresh = () => {
      setRound(round + 1);
    };
    window.addEventListener("focus", refresh);
    const timer =
      page?.sponsor === true && !document.hidden
        ? window.setTimeout(refresh, sending ? 1000 : 15_000)
        : undefined;
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
      window.clearTimeout(timer);
    };
  }, [round, sending, page?.sponsor]);
  const act = async (action: TeammateAction) => {
    setBusy(true);
    setFailed(false);
    let success = true;
    try {
      await request(action);
      if (action.type === "hire") {
        const response = await request({ type: "read" });
        setPage(teammatePageSchema.parse(await response.json()));
      }
    } catch {
      success = false;
      setFailed(true);
    }
    setBusy(false);
    if (success) {
      setRound((value) => value + 1);
    }
    return success;
  };
  return { page, failed, busy, act };
};
export type Teammates = ReturnType<typeof useTeammates>;
