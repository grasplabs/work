// The script that starts an App's page in its frame (frame/bootstrap.ts),
// bundled into dist/ by build-frame-bootstrap.ts: one function expression
// called at once, which page-frame.ts puts inline in a frame's document.

declare const bootstrap: string;
export default bootstrap;
