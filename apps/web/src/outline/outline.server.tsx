import { sidebarStateScript } from "@grasp-os/ui/components/sidebar";
import { renderToStaticMarkup } from "react-dom/server";

import { Outline, sidebarKey } from "./outline.tsx";

// What the build puts into index.html (../outline-prerender.ts), drawn
// once as the build runs, by React's own server renderer: the empty frame
// as plain HTML, and Damsko's head script that folds its sidebar as the
// person left it before the page paints.

/** The outline, as HTML. */
export const markup = renderToStaticMarkup(<Outline />);

/** The script that shows the kept fold, as Damsko gives it. */
export const foldScript = sidebarStateScript(sidebarKey);

/** Where that fold is kept: the script runs only where it says folded. */
export { sidebarKey as foldKey } from "./outline.tsx";
