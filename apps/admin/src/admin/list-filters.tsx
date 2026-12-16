import { createContext, useContext, useReducer } from "react";
import type { Dispatch, ReactNode } from "react";

import type { Sort, View } from "./home-rows.tsx";

interface Filters {
  home: { query: string; view: View; sort: Sort; period: "7" | "30" };
  inbox: { query: string; area: string; order: string };
}

type FilterChange = {
  [Page in keyof Filters]: { page: Page; values: Partial<Filters[Page]> };
}[keyof Filters];
type Lists = [Filters, Dispatch<FilterChange>];

const updateFilters = (
  current: Filters,
  { page, values }: FilterChange
): Filters => ({
  ...current,
  [page]: { ...current[page], ...values },
});

const ListsContext = createContext<Lists | null>(null);

/**
 * Keep both staff lists in place for the trip into an organization and
 * back. Search terms may identify people. They live only in this frame,
 * never in a link, a history entry or browser storage.
 */
export const ListFilters = ({ children }: { children: ReactNode }) => {
  const lists = useReducer(updateFilters, {
    home: { query: "", view: "all", sort: "pressing", period: "30" },
    inbox: { query: "", area: "all", order: "number" },
  });
  return <ListsContext value={lists}>{children}</ListsContext>;
};

export const useListFilters = <Page extends keyof Filters>(page: Page) => {
  const lists = useContext(ListsContext);
  if (lists === null) {
    throw new Error("Missing admin list filters");
  }
  const [filters, dispatch] = lists;
  return {
    filters: filters[page],
    change: (values: Partial<Filters[Page]>) => {
      dispatch({ page, values });
    },
  };
};
