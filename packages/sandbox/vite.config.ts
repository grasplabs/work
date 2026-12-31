import { defineProject } from "vite-plus";

// The supervisor is a Node program (src/main.ts): its tests run it in Node,
// with the real workerd, and core's own code in a stand-in core beside it.
export default defineProject({
  test: {
    name: "@grasp-os/sandbox",
    root: import.meta.dirname,
    include: ["test/**/*.test.ts"],
    environment: "node",
    // A session waits for the process it ends to go: seconds on a loaded
    // runner, where they run beside core's tests.
    testTimeout: 60_000,
  },
});
