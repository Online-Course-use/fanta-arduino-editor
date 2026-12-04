import { getBoard } from "../boards/index.js";
import type { CompileDiagnostic, CompileSuccess } from "../shared/compile-contract.js";
import { compile, compileFailureMessage } from "../src/compile/client.js";
import { BoardPorts, getWebSerial, isCh340 } from "../src/serial/index.js";
import type { SerialPort } from "../src/serial/index.js";
import { getUploader, UploadError } from "../src/upload/index.js";

const board = getBoard("uno-r3")!;
const sketch = "Blink";
const code = document.querySelector<HTMLTextAreaElement>("#code")!;
const verify = document.querySelector<HTMLButtonElement>("#verify")!;
const upload = document.querySelector<HTMLButtonElement>("#upload")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
const status = document.querySelector<HTMLElement>("#status")!;
const duration = document.querySelector<HTMLElement>("#duration")!;
const diagnostics = document.querySelector<HTMLUListElement>("#diagnostics")!;
const log = document.querySelector<HTMLElement>("#log")!;
const boardDialog = document.querySelector<HTMLDialogElement>("#board-dialog")!;
const boardHint = document.querySelector<HTMLElement>("#board-hint")!;

code.value = `void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(1000);
  digitalWrite(LED_BUILTIN, LOW);
  delay(1000);
}
`;

const serial = getWebSerial();
const boardPorts = serial && new BoardPorts(serial);
let authorized: SerialPort[] = [];
let enumeration = 0;
let compiling: AbortController | undefined;
let busy = false;
let lastCompile: { source: string; result: CompileSuccess; elapsed: number } | undefined;
let token: { value: string; validUntil: number } | undefined;

document.querySelector<HTMLElement>("#serial-help")!.hidden = Boolean(serial);
updateButtons();

async function updateAuthorizedPorts(): Promise<void> {
  const version = ++enumeration;
  const ports = await boardPorts?.authorized(board).catch(() => []);
  if (version === enumeration) authorized = ports ?? [];
}

serial?.addEventListener("connect", () => { void updateAuthorizedPorts(); });
serial?.addEventListener("disconnect", () => { void updateAuthorizedPorts(); });
void updateAuthorizedPorts();

function updateButtons(): void {
  verify.disabled = busy;
  upload.disabled = busy || !serial;
  code.readOnly = busy;
  cancel.hidden = !compiling;
}

async function getToken({ refresh, signal }: { refresh: boolean; signal?: AbortSignal }): Promise<string> {
  if (!refresh && token && Date.now() < token.validUntil) return token.value;
  const requestedAt = Date.now();
  let result: unknown;
  try {
    const response = await fetch("/api/harness-token", { method: "POST", cache: "no-store", signal });
    if (response.ok) result = await response.json();
  } catch {
    signal?.throwIfAborted();
  }
  if (typeof result !== "object" || result === null || !("token" in result) ||
      typeof result.token !== "string" || result.token.length === 0) {
    throw new Error("無法取得測試權杖，請檢查本機測試私鑰設定後再試。");
  }
  token = { value: result.token, validUntil: requestedAt + 9 * 60_000 };
  return token.value;
}

function renderDiagnostics(entries: readonly CompileDiagnostic[], text: string): void {
  diagnostics.replaceChildren(...entries.map(({ file, line, column, message, severity }) => {
    const item = document.createElement("li");
    item.dataset.severity = severity;
    item.textContent = `${file}:${line}:${column} ${message}`;
    return item;
  }));
  diagnostics.hidden = entries.length === 0;
  log.textContent = text;
  log.hidden = !text;

  const first = entries.find(entry => entry.severity === "error" && entry.file === sketch + ".ino" && entry.line > 0);
  if (!first) return;
  const lines = code.value.split("\n");
  const line = lines[first.line - 1];
  if (line === undefined) return;
  const start = lines.slice(0, first.line - 1).reduce((sum, previous) => sum + previous.length + 1, 0);
  code.setAttribute("aria-invalid", "true");
  code.focus();
  code.setSelectionRange(start, start + line.length);
}

function showDuration(elapsed: number): void {
  duration.textContent = `編譯耗時 ${(elapsed / 1000).toFixed(2)} 秒`;
}

async function verifySource(source: string): Promise<CompileSuccess | undefined> {
  const controller = new AbortController();
  compiling = controller;
  updateButtons();
  status.textContent = "驗證中…";
  const start = performance.now();
  try {
    const result = await compile({
      boardId: board.id,
      boardOptions: {},
      warnings: "default",
      sketch,
      files: [{ path: sketch + ".ino", content: source }],
    }, {
      getToken,
      signal: controller.signal,
      onBusy: () => { status.textContent = "編譯繁忙，將自動重試…"; },
    });

    if (result.status === "error") {
      renderDiagnostics(result.errors, result.log);
      status.textContent = compileFailureMessage(result);
      return;
    }

    lastCompile = { source, result, elapsed: performance.now() - start };
    renderDiagnostics(result.warnings, result.log);
    status.textContent = "驗證完成。";
    return result;
  } finally {
    showDuration(performance.now() - start);
    compiling = undefined;
    updateButtons();
  }
}

async function chooseBoard(port: SerialPort): Promise<boolean> {
  if (boardPorts?.matches(port, board)) return true;
  boardHint.textContent = isCh340(port)
    ? "此序列埠使用 CH340，請選擇連接的開發板。"
    : "無法從 USB 資訊辨識開發板，請選擇連接的開發板。";
  boardDialog.returnValue = "cancel";
  const selected = new Promise<boolean>(resolve => {
    boardDialog.addEventListener("close", () => resolve(boardDialog.returnValue === board.id), { once: true });
  });
  boardDialog.showModal();
  if (!(await selected)) return false;
  boardPorts?.remember(port, board);
  void updateAuthorizedPorts();
  return true;
}

async function run(portRequest?: Promise<SerialPort | undefined>): Promise<void> {
  busy = true;
  updateButtons();
  status.textContent = portRequest ? "選擇序列埠…" : "";
  duration.textContent = "";
  code.removeAttribute("aria-invalid");
  renderDiagnostics([], "");

  try {
    const port = await portRequest;
    if (portRequest && !port) {
      status.textContent = "未選擇序列埠。若清單沒有開發板，請檢查 USB 線是否能傳輸資料，以及是否已安裝所需的驅動程式（例如 CH340）。";
      return;
    }
    if (port && !(await chooseBoard(port))) {
      status.textContent = "已取消上傳。";
      return;
    }

    const source = code.value;
    const cached = port && lastCompile?.source === source ? lastCompile : undefined;
    if (cached) {
      showDuration(cached.elapsed);
      renderDiagnostics(cached.result.warnings, cached.result.log);
    }
    const result = cached?.result ?? await verifySource(source);
    if (!port || !result) return;

    const artifacts = result.files.filter(file => file.name === sketch + ".ino.hex");
    if (artifacts.length !== 1 || result.uploader !== board.uploader) {
      throw new UploadError("INVALID_ARTIFACT");
    }
    status.textContent = "正在連接開發板…";
    await getUploader(board).upload(port, board, artifacts, (done, total, phase) => {
      const action = phase === "write" ? "正在寫入" : "正在讀回比對";
      status.textContent = `${action}… ${done} / ${total} 頁`;
    });
    status.textContent = "上傳完成，讀回比對一致。";
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      status.textContent = "已取消驗證。";
    } else if (error instanceof DOMException && error.name === "SecurityError") {
      status.textContent = new UploadError("BOARD_NOT_FOUND").message;
    } else {
      status.textContent = error instanceof Error ? error.message : "操作失敗，請再試一次。";
    }
  } finally {
    busy = false;
    updateButtons();
    if (portRequest) void updateAuthorizedPorts();
  }
}

code.addEventListener("input", () => {
  lastCompile = undefined;
  code.removeAttribute("aria-invalid");
});
cancel.addEventListener("click", () => compiling?.abort());
verify.addEventListener("click", () => { if (!busy) void run(); });
upload.addEventListener("click", () => {
  if (busy || !serial) return;
  const known = authorized.filter(port => port.connected !== false);
  // Request permission during the click if there is no uniquely identified authorized port.
  const port = known.length === 1 ? Promise.resolve(known[0]) : serial.requestPort().catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "NotFoundError") return undefined;
    throw error;
  });
  void run(port);
});
