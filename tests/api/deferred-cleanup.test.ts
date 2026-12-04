import { afterEach, expect, it, vi } from "vitest";
import endpoint from "../../api/compile.js";
import { handleCompile } from "../../compiler/handler.js";

vi.mock("../../compiler/handler.js", () => ({ handleCompile: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("registers cleanup with the current Vercel request and falls back when its hook is absent", async () => {
  const work = Promise.resolve();
  vi.mocked(handleCompile).mockImplementation(async (_request, deferCleanup) => {
    deferCleanup?.(work);
    return new Response();
  });
  const waitUntil = vi.fn();
  const context = vi.fn<() => { waitUntil?: typeof waitUntil }>().mockReturnValue({ waitUntil });
  vi.stubGlobal(Symbol.for("@vercel/request-context"), { get: context });
  const request = new Request("https://example.invalid/api/compile");
  await endpoint.fetch(request);
  expect(waitUntil).toHaveBeenCalledExactlyOnceWith(work);
  context.mockReturnValue({});
  await endpoint.fetch(request);
  expect(handleCompile).toHaveBeenLastCalledWith(request, undefined);
  expect(waitUntil).toHaveBeenCalledTimes(1);
});
