import { CLASSWORK, envelope, PROTOCOL_VERSION, record } from "../src/host/protocol.js";
import { downloadBlob, loadExample, sketchToZip, zipToSketch } from "../src/sketch/index.js";
import type { SaveState } from "../src/host/types.js";

const frame = document.querySelector<HTMLIFrameElement>("#editor")!;
const status = document.querySelector<HTMLElement>("#status")!;
const button = (id: string) => document.querySelector<HTMLButtonElement>("#" + id)!;
const checkbox = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
const select = (id: string) => document.querySelector<HTMLSelectElement>("#" + id)!;
const origin = location.origin;
let ready = false;
let loadId: string | undefined;
let snapshot: { name: string; bytes: Uint8Array } | undefined;
const snapshots = new Map<string, "manual" | "save">();

const controls = document.querySelector<HTMLElement>("#platform-controls")!;
const toggle = button("toggle-controls");
const collapsedKey = "fanta.arduino.harness.controlsCollapsed";
function setCollapsed(collapsed: boolean) {
  controls.hidden = collapsed;
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.title = collapsed ? "展開模擬平台工具列" : "收合模擬平台工具列";
}
try { setCollapsed(localStorage.getItem(collapsedKey) === "true"); }
catch { setCollapsed(false); }
toggle.onclick = () => {
  setCollapsed(!controls.hidden);
  try { localStorage.setItem(collapsedKey, String(controls.hidden)); }
  catch { /* Keep the current view when browser storage is unavailable. */ }
};

function post(type: string, payload: object, transfer: Transferable[] = []) {
  frame.contentWindow?.postMessage(envelope(type, payload), { targetOrigin: origin, transfer });
}
function saveState(state: SaveState["state"]) {
  post("SAVE_STATE", { state, at: new Date().toISOString() });
}
async function getToken(path: "/api/harness-token" | "/api/harness-embed-token") {
  const response = await fetch(path, { method: "POST", cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("無法簽發測試權杖，請檢查本機私鑰設定。");
  const result: unknown = await response.json();
  if (!record(result) || typeof result.token !== "string" || typeof result.expiresAt !== "number") {
    throw new Error("測試權杖回應格式錯誤。");
  }
  return { token: result.token, expiresAt: result.expiresAt };
}
async function load() {
  const requestId = crypto.randomUUID();
  loadId = requestId;
  snapshots.clear();
  snapshot = undefined;
  button("snapshot").disabled = button("download").disabled = button("send-state").disabled = true;
  status.textContent = "載入草稿中…";
  try {
    const selected = select("sketch").value;
    const { token } = await getToken("/api/harness-embed-token");
    const project = selected === "blank" ? null :
      Uint8Array.from(sketchToZip(await loadExample("01.Basics/Blink"))).buffer;
    if (requestId !== loadId) return;
    post("LOAD_PROJECT", { requestId, token, project_type: CLASSWORK, project,
      readonly: checkbox("readonly").checked, preserveView: checkbox("preserve").checked }, project ? [project] : []);
  } catch (error) {
    if (requestId === loadId) status.textContent = error instanceof Error ? error.message : "無法載入草稿。";
  }
}
function requestSnapshot(reason: "manual" | "save") {
  const requestId = crypto.randomUUID();
  snapshots.set(requestId, reason);
  if (reason === "save") saveState("saving");
  post("REQUEST_SNAPSHOT", { requestId, project_type: CLASSWORK, reason: "manual" });
}
function setVisible() {
  const visible = checkbox("visible").checked;
  frame.hidden = !visible;
  if (ready) post("SET_VISIBLE", { visible });
}

window.addEventListener("message", async event => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return;
  const message: unknown = event.data;
  if (!record(message) || typeof message.protocolVersion !== "string" ||
      message.protocolVersion.split(".")[0] !== PROTOCOL_VERSION.split(".")[0] || !record(message.payload)) return;
  const p = message.payload;
  const id = typeof p.requestId === "string" ? p.requestId : "";
  switch (message.type) {
    case "READY":
      ready = true;
      button("load").disabled = false;
      setVisible();
      await load();
      break;
    case "PROJECT_LOADED":
      if (id !== loadId) return;
      button("snapshot").disabled = button("send-state").disabled = false;
      status.textContent = "草稿已載入。";
      break;
    case "PROJECT_CHANGED":
      saveState("dirty");
      status.textContent = "草稿有變更。";
      break;
    case "REQUEST_SAVE": requestSnapshot("save"); break;
    case "SNAPSHOT_RESULT": {
      const reason = snapshots.get(id);
      if (!reason) return;
      snapshots.delete(id);
      try {
        if (p.ok !== true || !(p.project instanceof ArrayBuffer) || p.sizeBytes !== p.project.byteLength) {
          throw new Error("快照格式錯誤。");
        }
        const bytes = new Uint8Array(p.project);
        snapshot = { name: zipToSketch(bytes).name, bytes };
        button("download").disabled = false;
        status.textContent = `草稿快照：${snapshot.name}.zip，${bytes.byteLength} 位元組。`;
        if (reason === "save") saveState("saved");
      } catch {
        status.textContent = "無法讀取草稿快照。";
        if (reason === "save") saveState("error");
      }
      break;
    }
    case "ERROR":
      if (id && id !== loadId && !snapshots.has(id)) return;
      if (snapshots.get(id) === "save") saveState("error");
      snapshots.delete(id);
      status.textContent = typeof p.message === "string" ? p.message : "程式碼編輯器發生錯誤。";
      break;
    case "REQUEST_COMPILE_TOKEN":
      if (!id) return;
      try {
        post("COMPILE_TOKEN", { requestId: id, ok: true, ...await getToken("/api/harness-token") });
      } catch {
        post("COMPILE_TOKEN", { requestId: id, ok: false, message: "無法簽發測試編譯權杖。" });
      }
      break;
  }
});
button("load").onclick = () => { void load(); };
button("snapshot").onclick = () => requestSnapshot("manual");
button("download").onclick = () => {
  if (snapshot) downloadBlob(snapshot.name + ".zip", snapshot.bytes, "application/zip");
};
button("send-state").onclick = () => saveState(select("state").value as SaveState["state"]);
checkbox("readonly").onchange = () => post("SET_READONLY", { readonly: checkbox("readonly").checked });
checkbox("visible").onchange = setVisible;
frame.src = "/index.html";
