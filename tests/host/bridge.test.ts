import { afterEach, describe, expect, it, vi } from "vitest";
import { connectHost, startHost } from "../../src/host/bridge.js";
import { createCompileTokenProvider } from "../../src/host/compile-token.js";
import { allowedParentOrigin } from "../../src/host/config.js";
import { envelope } from "../../src/host/protocol.js";
import { blankSketch } from "../../src/sketch/model.js";
import { sketchToZip, zipToSketch } from "../../src/sketch/zip.js";

const origin = "https://camp.example";
const sketch = blankSketch("zz_Blink");
const input = (id: string, project: ArrayBuffer | null = null) => ({
  requestId: id, project, token: "valid", project_type: "classwork", readonly: false, preserveView: true,
});
function setup() {
  const parent = { postMessage: vi.fn() };
  const handlers = {
    loadProject: vi.fn(), snapshot: vi.fn(() => sketch), setReadonly: vi.fn(),
    saveState: vi.fn(), setVisible: vi.fn(),
  };
  let receive!: (event: Pick<MessageEvent, "source" | "origin" | "data">) => void;
  const bridge = connectHost(handlers, {
    origin, parent, verify: async token => token === "valid" ? "valid" : "invalid",
    listen(handle) { receive = handle; },
  });
  function send(type: string, payload: object, protocolVersion = "1.3") {
    receive({ source: parent as unknown as Window, origin, data: { protocolVersion, type, payload } });
  }
  function posts(type: string) {
    return parent.postMessage.mock.calls.filter(([m]) => m.type === type).map(([m]) => m.payload);
  }
  return { handlers, parent, send, receive, posts, bridge };
}
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("編輯器與父頁協定", () => {
  it("直接開網址與未授權嵌入", async () => {
    const { handlers, bridge } = setup();
    expect(bridge.parentOriginRejected).toBe(false);
    const self = {} as Window;
    Object.defineProperty(self, "parent", { value: self, configurable: true });
    vi.stubGlobal("window", self);
    const standalone = startHost(handlers);
    expect(standalone.embedded).toBe(false);
    expect(standalone.parentOriginRejected).toBe(false);
    await expect(standalone.compileToken()).rejects.toThrow();
    Object.defineProperty(self, "parent", { value: {} });
    vi.stubGlobal("location", { ancestorOrigins: ["https://untrusted.invalid"] });
    vi.stubGlobal("document", { referrer: "" });
    const embedded = startHost(handlers);
    expect(embedded.embedded).toBe(true);
    expect(embedded.parentOriginRejected).toBe(true);
    await expect(embedded.compileToken()).rejects.toThrow();
    expect(allowedParentOrigin(undefined, origin + "/lesson", origin)).toBe(origin);
    expect(allowedParentOrigin(["https://else.invalid"], origin, origin)).toBeNull();
    expect(allowedParentOrigin(["null"], "", "null")).toBeNull();
  });

  it("來源及視窗均須符合，拒絕錯誤版本與格式，保留 requestId", async () => {
    vi.useFakeTimers();
    const { parent, receive, send, posts, handlers } = setup();
    expect(parent.postMessage.mock.calls[0]).toEqual([envelope("READY", {
      protocolVersion: "1.3", editorVersion: expect.any(String),
    }), { targetOrigin: origin, transfer: [] }]);
    const data = envelope("LOAD_PROJECT", input("foreign"));
    receive({ source: null, origin, data });
    receive({ source: parent as unknown as Window, origin: "https://other.invalid", data });
    send("LOAD_PROJECT", input("old"), "2.0");
    send("LOAD_PROJECT", { ...input("bad"), project: "text" });
    send("REQUEST_SNAPSHOT", { requestId: "before", project_type: "classwork", reason: "manual" });
    send("SET_VISIBLE", { visible: true, requestId: "unexpected" });
    send("UNKNOWN", { requestId: "unknown" });
    await flush();
    expect(handlers.loadProject).not.toHaveBeenCalled();
    expect(posts("ERROR").map(p => [p.requestId, p.code])).toEqual(expect.arrayContaining([
      ["old", "PROTOCOL_MISMATCH"], ["bad", "INVALID_MESSAGE"], ["before", "SNAPSHOT_FAILED"],
      ["unexpected", "INVALID_MESSAGE"], ["unknown", "INVALID_MESSAGE"],
    ]));
    expect(posts("ERROR")).toHaveLength(5);
  });

  it("每次載入都有成功或失敗回應，最新載入生效；快照為 zip 且可轉移", async () => {
    vi.useFakeTimers();
    const { handlers, send, posts, parent, bridge } = setup();
    send("LOAD_PROJECT", input("first"));
    send("LOAD_PROJECT", input("second", Uint8Array.from(sketchToZip(sketch)).buffer), "1.2");
    send("REQUEST_SNAPSHOT", { requestId: "snap", project_type: "classwork", reason: "autosave" });
    await flush();
    expect(posts("ERROR")[0]).toMatchObject({ requestId: "first", code: "LOAD_FAILED" });
    expect(posts("PROJECT_LOADED")).toEqual([{ requestId: "second", project_type: "classwork" }]);
    expect(handlers.loadProject).toHaveBeenCalledWith(sketch, { readonly: false, preserveView: true });
    const [snap] = posts("SNAPSHOT_RESULT");
    expect(snap).toEqual({ requestId: "snap", ok: true, sizeBytes: snap.project.byteLength, project: snap.project, project_type: "classwork" });
    expect(zipToSketch(new Uint8Array(snap.project))).toEqual(sketch);
    expect(parent.postMessage.mock.lastCall![1].transfer).toEqual([snap.project]);
    send("LOAD_PROJECT", { ...input("denied"), token: "invalid" });
    await flush();
    expect(posts("ERROR").at(-1)).toMatchObject({ code: "INVALID_TOKEN", requestId: "denied" });
    expect(handlers.loadProject).toHaveBeenLastCalledWith(null, { readonly: true, preserveView: false });
    await expect(bridge.compileToken()).rejects.toThrow();
    send("LOAD_PROJECT", input("broken", new ArrayBuffer(0)));
    await flush();
    expect(posts("ERROR").at(-1)).toMatchObject({ code: "LOAD_FAILED", requestId: "broken" });
  });

  it("唯讀、可見性、存檔狀態與 Ctrl+S；變更節流且切換草稿取消尾端通知", async () => {
    vi.useFakeTimers();
    const { send, bridge, handlers, posts } = setup();
    bridge.notifyChanged();
    send("LOAD_PROJECT", input("start"));
    await flush();
    bridge.requestSave();
    bridge.notifyChanged();
    bridge.notifyChanged();
    await vi.advanceTimersByTimeAsync(999);
    expect(posts("PROJECT_CHANGED")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(posts("PROJECT_CHANGED")).toHaveLength(2);
    expect(posts("REQUEST_SAVE")).toEqual([{}]);
    bridge.notifyChanged();
    send("SET_READONLY", { readonly: true });
    send("SAVE_STATE", { state: "error", at: "now", message: "未儲存" });
    send("SET_VISIBLE", { visible: false });
    await flush();
    expect(handlers.setReadonly).toHaveBeenLastCalledWith(true);
    expect(handlers.saveState).toHaveBeenCalledWith({ state: "error", at: "now", message: "未儲存" });
    expect(handlers.setVisible).toHaveBeenCalledWith(false);
    bridge.requestSave();
    bridge.notifyChanged();
    await vi.advanceTimersByTimeAsync(1100);
    expect(posts("PROJECT_CHANGED")).toHaveLength(2);
    expect(posts("REQUEST_SAVE")).toHaveLength(1);
    send("SET_READONLY", { readonly: false });
    await flush();
    bridge.notifyChanged();
    bridge.notifyChanged();
    send("LOAD_PROJECT", input("next"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(posts("PROJECT_CHANGED")).toHaveLength(3);
  });

  it("快照先送出還沒通知的變更；重新整理同一份草稿不中斷等待中的編譯權杖", async () => {
    vi.useFakeTimers();
    const { send, bridge, parent, posts } = setup();
    send("LOAD_PROJECT", input("start"));
    await flush();
    bridge.notifyChanged();
    bridge.notifyChanged();
    send("REQUEST_SNAPSHOT", { requestId: "snap", project_type: "classwork", reason: "manual" });
    await vi.advanceTimersByTimeAsync(1100);
    expect(parent.postMessage.mock.calls.map(([m]) => m.type).slice(-3)).toEqual(["PROJECT_CHANGED", "PROJECT_CHANGED", "SNAPSHOT_RESULT"]);

    const waiting = bridge.compileToken();
    send("LOAD_PROJECT", input("refresh"));
    const during = bridge.compileToken();
    await flush();
    send("COMPILE_TOKEN", { requestId: posts("REQUEST_COMPILE_TOKEN").at(-1).requestId, ok: true, expiresAt: Date.now() + 120_000, token: "A" });
    expect((await waiting).token).toBe("A");
    expect((await during).token).toBe("A");
    const dropped = expect(bridge.compileToken().then(() => { throw new Error("cached"); })).rejects.toThrow("cached");
    await dropped;
    send("LOAD_PROJECT", { ...input("other"), preserveView: false });
    await flush();
    const next = expect(bridge.compileToken()).rejects.toThrow("重新載入");
    send("LOAD_PROJECT", { ...input("third"), preserveView: false });
    await next;
  });

  it("編譯權杖共用請求、60 秒更新、401 強制刷新與錯誤回應", async () => {
    vi.useFakeTimers();
    const { send, bridge, posts } = setup();
    send("LOAD_PROJECT", { ...input("start"), readonly: true });
    await flush();
    const provider = createCompileTokenProvider(bridge);
    const id = () => posts("REQUEST_COMPILE_TOKEN").at(-1).requestId;
    const first = bridge.compileToken();
    const shared = bridge.compileToken();
    expect(posts("REQUEST_COMPILE_TOKEN")).toHaveLength(1);
    const expiresAt = Date.now() + 120_000;
    send("COMPILE_TOKEN", { requestId: "unrelated", ok: false, message: "x" });
    send("COMPILE_TOKEN", { requestId: id(), ok: true, expiresAt, token: "A" });
    expect(await first).toEqual(await shared);
    expect(await provider({ refresh: false })).toBe("A");
    await vi.advanceTimersByTimeAsync(60_000);
    const renewed = provider({ refresh: false });
    expect(posts("REQUEST_COMPILE_TOKEN")).toHaveLength(2);
    send("COMPILE_TOKEN", { requestId: id(), ok: true, expiresAt: expiresAt + 60_000, token: "B" });
    expect(await renewed).toBe("B");
    const forced = provider({ refresh: true });
    expect(posts("REQUEST_COMPILE_TOKEN")).toHaveLength(3);
    send("COMPILE_TOKEN", { requestId: id(), ok: false, message: "重新登入" });
    await expect(forced).rejects.toThrow("重新登入");
    const malformed = bridge.compileToken();
    send("COMPILE_TOKEN", { requestId: id(), ok: true });
    await expect(malformed).rejects.toThrow();
    expect(posts("ERROR").at(-1).requestId).toBe(id());
    const timedOut = expect(bridge.compileToken()).rejects.toThrow("逾時");
    await vi.advanceTimersByTimeAsync(10_000);
    await timedOut;
  });
});
