import { expect, it } from "vitest";
import config from "../../vercel.json" with { type: "json" };

it("applies section 5.8 security headers to all routes", () => {
  expect(config.headers).toEqual([
    {
      source: "/(.*)",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors https://camp.fantageeks.com; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'" },
        { key: "Permissions-Policy", value: "serial=(self), camera=(), microphone=()" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
      ],
    },
  ]);
});

it("sets the framework, API execution limit and region", () => {
  expect(config.framework).toBe("vite");
  expect(config.functions).toEqual({ "api/**/*.ts": { maxDuration: 120 } });
  expect(config.regions).toEqual(["hnd1"]);
});
