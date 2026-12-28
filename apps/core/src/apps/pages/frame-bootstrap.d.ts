// The script that starts an App's page in its frame
// (apps/core/frame/bootstrap.ts), bundled into dist/ by
// build-frame-bootstrap.ts: one function expression called at once, which
// frame/document.ts puts inline in a frame's document.

declare const bootstrap: string;
export default bootstrap;
