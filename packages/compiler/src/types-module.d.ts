// Where each file of a part of the kit's types is in its blob (the kit's
// part's `#kit-types`, the platform's `#types`), written by build.ts.
import type { KitTypesIndex } from "./type-check.ts";

declare const index: KitTypesIndex;
export default index;
