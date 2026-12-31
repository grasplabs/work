import { z } from "zod";

import type { ToolClass } from "./tool-classes.ts";

/** The classes a company turns on or off: all but `never`, which nothing does. */
export const companyToolClasses = [
  "read-own",
  "read-company",
  "change-own",
  "change-company",
  "reach-others",
  "read-others",
] as const satisfies readonly Exclude<ToolClass, "never">[];
export const companyToolClassSchema = z.enum(companyToolClasses);
export type CompanyToolClass = z.infer<typeof companyToolClassSchema>;
