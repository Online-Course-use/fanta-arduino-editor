import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

// Opt-in check against npm run build, using local files and an isolated Chromium profile.
const chrome = process.env.PANEL_LAYOUT_CHROME;
it.runIf(chrome)("keeps three monitor lines visible at minimum height in the built workbench", () => {
  const dist = new URL("../../dist/", import.meta.url);
  const html = readFileSync(fileURLToPath(new URL("index.html", dist)), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "fanta-panel-layout-"));
  try {
    const fixture = join(dir, "layout.html");
    const setup = `<base href="${dist.href}"><style>html body #app { width: 480px; height: 520px; }</style>
      <script>
        const port = Object.assign(new EventTarget(), {
          getInfo: () => ({ usbVendorId: 0x2341, usbProductId: 0x0043 }),
          open: async () => {}, close: async () => {},
          readable: new ReadableStream(), writable: new WritableStream()
        });
        Object.defineProperty(navigator, "serial", { value: Object.assign(new EventTarget(), {
          getPorts: async () => [port], requestPort: async () => port
        }) });
      </script>`;
    const measure = `<script>
      window.addEventListener("load", () => {
        const divider = document.querySelector(".panel-divider");
        document.querySelector('.output header [data-label="cmd.monitor"]').click();
        for (let i = 0; i < 64; i++)
          divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        const log = document.querySelector(".monitor-log");
        const css = getComputedStyle(log);
        const content = log.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
        const controls = document.querySelector(".monitor-controls").getBoundingClientRect();
        const send = document.querySelector(".monitor-send").getBoundingClientRect();
        const lower = document.querySelector(".output").getBoundingClientRect();
        const bounds = log.getBoundingClientRect();
        const result = { rows: Math.floor(content / parseFloat(css.lineHeight)), panel: lower.height,
          editor: document.querySelector(".editing").clientHeight,
          fits: bounds.top >= Math.max(controls.bottom, send.bottom) && bounds.bottom <= lower.bottom + 1 };
        document.body.setAttribute("data-layout-result", Object.values(result).join(","));
      });
    </script>`;
    writeFileSync(fixture, html.replace("<head>", "<head>" + setup).replace("</body>", measure + "</body>"));
    const dom = execFileSync(chrome!, ["--headless", "--no-first-run", "--disable-extensions",
      "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--allow-file-access-from-files",
      "--user-data-dir=" + join(dir, "profile"), "--virtual-time-budget=2500", "--dump-dom", pathToFileURL(fixture).href],
    { encoding: "utf8", timeout: 25_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4_000_000 });
    const result = dom.match(/data-layout-result="(\d+),([\d.]+),(\d+),(true|false)"/);
    expect(result, "built workbench layout measurement").not.toBeNull();
    const [, rows, panel, editor, fits] = result!;
    expect(Number(rows)).toBeGreaterThanOrEqual(3);
    expect(Number(panel)).toBe(128);
    expect(Number(editor)).toBeGreaterThanOrEqual(120);
    expect(fits).toBe("true");
  } finally {
    if (dirname(resolve(dir)) === resolve(tmpdir()) && basename(dir).startsWith("fanta-panel-layout-")) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}, 30_000);
