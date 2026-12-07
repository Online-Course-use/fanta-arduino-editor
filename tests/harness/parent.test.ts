import { afterEach, expect, it, vi } from "vitest";
import parentHtml from "../../harness/index.html?raw";
import { envelope } from "../../src/host/protocol.js";
import { zipToSketch } from "../../src/sketch/zip.js";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("編輯器 iframe 允許分頁表單送出和開啟獨立的原始碼頁面", () => {
  const permissions = parentHtml.match(/<iframe\b[^>]*\bsandbox="([^"]+)"/)?.[1].split(/\s+/);
  expect(permissions).toEqual(expect.arrayContaining(["allow-forms", "allow-popups", "allow-popups-to-escape-sandbox"]));
});

async function openHarness() {
  const origin = "http://127.0.0.1:5173";
  const child = { postMessage: vi.fn() };
  const frame = { contentWindow: child, src: "", hidden: false };
  interface Control {
    value: string; checked: boolean; disabled: boolean; hidden: boolean; textContent: string;
    setAttribute: ReturnType<typeof vi.fn>; onclick?: () => void; onchange?: () => void;
  }
  const controls = new Map<string, Control>();
  function control(id: string) {
    if (!controls.has(id)) controls.set(id, {
      value: "", checked: false, disabled: false, hidden: false, textContent: "", setAttribute: vi.fn(),
    });
    return controls.get(id)!;
  }
  control("sketch").value = "Blink";
  control("visible").checked = true;
  const window = { addEventListener: vi.fn() };
  vi.stubGlobal("window", window);
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("document", { querySelector: (id: string) => id === "#editor" ? frame : control(id.slice(1)) });
  const fetch = vi.fn(async () => Response.json({ token: "test", expiresAt: Date.now() + 600_000 }));
  vi.stubGlobal("fetch", fetch);
  await import("../../harness/main.js");
  const receive = window.addEventListener.mock.calls[0][1];
  const message = (type: string, payload: object, source = child) => receive({ origin, source, data: envelope(type, payload) });
  const posts = (type: string) => child.postMessage.mock.calls.filter(([m]) => m.type === type).map(([m]) => m.payload);
  return { control, frame, message, posts, fetch };
}

it("工具列預設展開，重新載入會還原上次的收合或展開狀態", async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  for (const collapsed of [false, true, false]) {
    vi.resetModules();
    const { control, frame } = await openHarness();
    const toggle = control("toggle-controls");
    const panel = control("platform-controls");
    expect(panel.hidden).toBe(collapsed);
    expect(toggle.setAttribute).toHaveBeenLastCalledWith("aria-expanded", String(!collapsed));
    toggle.onclick!();
    expect(panel.hidden).toBe(!collapsed);
    expect(toggle.setAttribute).toHaveBeenLastCalledWith("aria-expanded", String(collapsed));
    expect(frame.hidden).toBe(false);
  }
});

it("瀏覽器封鎖本機儲存時仍可操作工具列", async () => {
  const denied = () => { throw new DOMException("Blocked", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
  const { control } = await openHarness();
  expect(control("platform-controls").hidden).toBe(false);
  control("toggle-controls").onclick!();
  expect(control("platform-controls").hidden).toBe(true);
});

it("父頁就緒後載入 Blink 或空白、接收快照、模擬存檔，逐筆回覆編譯權杖", async () => {
  const { frame, message, posts, fetch, control } = await openHarness();
  expect(frame.src).toBe("/index.html");
  await message("READY", {}, { postMessage: vi.fn() });
  expect(fetch).not.toHaveBeenCalled();
  await message("READY", {});
  const [load] = posts("LOAD_PROJECT");
  expect(zipToSketch(new Uint8Array(load.project)).name).toBe("Blink");
  await message("PROJECT_LOADED", { requestId: load.requestId, project_type: "classwork" });
  expect(control("snapshot").disabled).toBe(false);
  await message("PROJECT_CHANGED", {});
  await message("REQUEST_SAVE", {});
  const [request] = posts("REQUEST_SNAPSHOT");
  await message("SNAPSHOT_RESULT", { requestId: request.requestId, ok: true, project: load.project, sizeBytes: load.project.byteLength });
  expect(control("status").textContent).toContain(String(load.project.byteLength));
  expect(control("download").disabled).toBe(false);
  expect(posts("SAVE_STATE").map(s => s.state)).toEqual(["dirty", "saving", "saved"]);
  control("state").value = "error";
  control("send-state").onclick!();
  expect(posts("SAVE_STATE").at(-1).state).toBe("error");
  control("visible").checked = false;
  control("visible").onchange!();
  expect(posts("SET_VISIBLE").at(-1)).toEqual({ visible: false });
  expect(frame.hidden).toBe(true);
  control("readonly").checked = true;
  control("readonly").onchange!();
  expect(posts("SET_READONLY").at(-1)).toEqual({ readonly: true });
  await message("REQUEST_COMPILE_TOKEN", { requestId: "compile" });
  fetch.mockResolvedValueOnce(new Response("", { status: 500 }));
  await message("REQUEST_COMPILE_TOKEN", { requestId: "failed" });
  expect(posts("COMPILE_TOKEN")).toEqual([
    { requestId: "compile", ok: true, token: "test", expiresAt: expect.any(Number) },
    { requestId: "failed", ok: false, message: expect.any(String) },
  ]);
  control("sketch").value = "blank";
  control("load").onclick!();
  await vi.waitFor(() => expect(posts("LOAD_PROJECT").at(-1)).toMatchObject({ project: null, readonly: true }));
});
