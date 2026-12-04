import { defineProject } from "vite-plus";

// The builder is a Node program (src/server.ts): its tests run it in Node,
// with real Rolldown, on packages a local registry stand-in serves.
export default defineProject({
  test: {
    name: "@grasp-os/builder",
    root: import.meta.dirname,
    include: ["test/**/*.test.ts"],
    environment: "node",
    // A build starts a Rolldown process: about a second each, more on a
    // shared CI runner.
    testTimeout: 60_000,
  },
});
