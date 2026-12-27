/**
 * Fails a test whose requests reach past the fakes it set up, naming each,
 * so none can quietly call a real service or lean on an answer nobody
 * scripted. A fake's spy on `fetch` (test/internet.ts and others) stands in
 * for this one, and its restore puts this one back. The tests that call
 * the vendors, by hand only (`*.live.test.ts`), go through.
 */
import { afterAll, afterEach, expect } from "vite-plus/test";

const reached: string[] = [];

if (expect.getState().testPath?.endsWith(".live.test.ts") !== true) {
  globalThis.fetch = async (input, init) => {
    const { method, url } = new Request(input, init);
    reached.push(`${method} ${url}`);
    return await Promise.reject(new Error(`No fake serves ${method} ${url}`));
  };
}

const refuseReached = (): void => {
  const requests = reached.splice(0);
  if (requests.length > 0) {
    throw new Error(`Reached what no fake served:\n- ${requests.join("\n- ")}`);
  }
};

afterEach(refuseReached);
// What came after the file's last test.
afterAll(refuseReached);
