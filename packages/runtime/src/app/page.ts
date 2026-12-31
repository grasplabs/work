// `@grasp-os/runtime/page`: what renders an App's pages in their frame
// (page-runtime.ts), and the session client the frame makes and mounts
// around every page, with the structured error its calls reject with.
// App code never imports it, and the App compiler refuses it there: a
// page gets the platform's client from `useClient()`.
//
// The preview's runtime (preview-runtime.ts) and React Fast Refresh
// (preview-refresh.ts) are modules of the preview kit alone, never
// exported here: refresh hooks into React as it loads, which no page
// outside a preview, and no console, may have.

export { bridge } from "./page/page-bridge.ts";
export type {
  FrameCall,
  PageBridge,
  PreviewApplied,
  PreviewLoad,
  Theme,
} from "./page/page-bridge.ts";
export { reportProblem } from "./page/page-problems.ts";
export { routeBy, runPage } from "./page/page-runtime.ts";
export type { PageHooks, PageStart } from "./page/page-runtime.ts";
export { GraspClient } from "./client/client-core.ts";
export { GraspError } from "./client/client-error.ts";
