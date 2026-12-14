import type { LineEnding, MonitorSession } from "../serial/monitor.js";
import { createPlotter } from "../plotter/panel.js";
import { accessible, button, element, label } from "./dom.js";
import { isMessageKey, onLocaleChange, t } from "../i18n/index.js";

const maxLineLength = 4096;
interface LogLine { text: string; stamp: string; ended: boolean }

// Count UTF-16 code units including line breaks (at most ~4 MiB of text).
// The independent row cap also bounds DOM nodes for a stream of empty lines.
export function createLineBuffer(limit = 10_000, charLimit = 2 * 1024 * 1024) {
  const lines: (LogLine | undefined)[] = [];
  const wrapLength = Math.min(maxLineLength, Math.max(1, Math.floor((charLimit - 1) / 2)));
  let chars = 0;
  let first = 0;
  let end = 0;
  let partial: LogLine | undefined;
  let length = 0;
  let afterCR = false;

  function evict() {
    const slot = first++ % limit;
    const line = lines[slot]!;
    chars -= line.text.length + Number(line.ended);
    lines[slot] = undefined;
  }
  function trim() {
    while (chars > charLimit && first + 1 < end) evict();
  }
  function current(stamp: string) {
    if (!partial) {
      if (end - first === limit) evict();
      partial = { text: "", stamp, ended: false };
      lines[end % limit] = partial;
      end++;
    }
    return partial;
  }
  function finish(stamp: string, tail: string) {
    const line = current(stamp);
    line.text += tail;
    line.ended = true;
    chars += tail.length + 1;
    trim();
    partial = undefined;
    length = 0;
  }
  function formatLine(id: number, timestamps: boolean) {
    const line = lines[id % limit]!;
    return (timestamps ? "[" + line.stamp + "] " : "") + line.text + (line.ended ? "\n" : "");
  }
  return {
    get first() { return first; },
    get end() { return end; },
    formatLine,
    format(timestamps: boolean) {
      const rows: string[] = [];
      for (let id = first; id < end; id++) rows.push(formatLine(id, timestamps));
      return rows.join("");
    },
    append(chunk: string, stamp: string) {
      let start = 0;
      let offset = 0;
      // Count Unicode code points and append whole slices to keep surrogate pairs intact.
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          if (ch !== "\n" || !afterCR) finish(stamp, chunk.slice(start, offset));
          start = offset + 1;
        } else {
          if (length === wrapLength) {
            finish(stamp, chunk.slice(start, offset));
            start = offset;
          }
          current(stamp);
          length++;
        }
        afterCR = ch === "\r";
        offset += ch.length;
      }
      if (partial) {
        partial.text += chunk.slice(start);
        chars += chunk.length - start;
        trim();
      }
    },
    clear() { lines.length = 0; first = end; partial = undefined; chars = length = 0; afterCR = false; },
  };
}

export function createMonitorPanel(session: MonitorSession, rates: readonly number[], defaultBaud: number,
  start: (baud: number) => Promise<void>, report: (error: unknown) => void) {
  const panel = element("section", "monitor-panel");
  accessible(panel, "cmd.monitor");
  const controls = element("div", "monitor-controls");
  const log = element("pre", "monitor-log");
  log.tabIndex = 0;
  const buffer = createLineBuffer();
  const baud = element("select");
  accessible(baud, "serial.baud");
  for (const rate of rates) {
    const option = element("option");
    option.value = String(rate);
    option.textContent = rate + " baud";
    baud.append(option);
  }
  baud.value = String(defaultBaud);
  const ending = element("select");
  accessible(ending, "serial.ending");
  for (const value of ["none", "nl", "cr", "nlcr"] as const) {
    const option = element("option");
    option.value = value;
    label(option, `serial.${value}`);
    ending.append(option);
  }
  const status = element("span");
  status.setAttribute("role", "status");
  let state: "stopped" | "running" | "paused" | "error" = "stopped";
  let detail: string | undefined;
  let switching = false;
  async function toggle() {
    if (switching) return;
    switching = true;
    refresh();
    try {
      if (state === "running" || state === "paused") await session.stop();
      else await start(Number(baud.value));
    } catch (error) { report(error); }
    finally { switching = false; refresh(); }
  }
  const toggleButton = button("serial.start", () => { void toggle(); });
  const makeCheck = (key: "serial.scroll" | "serial.time", initial: boolean) => {
    const group = element("label");
    const input = element("input");
    input.type = "checkbox";
    input.checked = initial;
    group.append(input, label(element("span"), key));
    return { group, input };
  };
  const scroll = makeCheck("serial.scroll", true);
  const time = makeCheck("serial.time", false);
  let frame: number | undefined;
  let view: "monitor" | "plotter" | null = "monitor";
  let plot: ReturnType<typeof createPlotter> | undefined;
  let midLine = false;
  let renderedFirst = 0;
  let renderedEnd = 0;
  let timestamps = time.input.checked;
  function render() {
    frame = undefined;
    if (timestamps !== time.input.checked || renderedEnd <= buffer.first) {
      log.replaceChildren();
      renderedFirst = renderedEnd = buffer.first;
      timestamps = time.input.checked;
    }
    while (renderedFirst < buffer.first) {
      log.removeChild(log.children[0]);
      renderedFirst++;
    }
    // Earlier retained lines are complete. Only the last rendered line can grow or gain a newline.
    if (renderedEnd > renderedFirst) {
      const tail = log.children[renderedEnd - renderedFirst - 1];
      const text = buffer.formatLine(renderedEnd - 1, timestamps);
      if (tail.textContent !== text) tail.textContent = text;
    }
    const added: HTMLElement[] = [];
    while (renderedEnd < buffer.end) {
      const row = element("span");
      row.textContent = buffer.formatLine(renderedEnd++, timestamps);
      added.push(row);
    }
    if (added.length) log.append(...added);
    if (scroll.input.checked) log.scrollTop = log.scrollHeight;
  }
  function schedule() { if (view === "monitor") frame ??= requestAnimationFrame(render); }
  const offData = session.onData(text => {
    if (!text) return;
    buffer.append(text, new Date().toLocaleTimeString());
    plot?.append(text);
    midLine = !/[\r\n]$/.test(text);
    schedule();
  });
  time.input.onchange = scroll.input.onchange = schedule;
  let acceptedBaud = Number(baud.value);
  baud.onchange = async () => {
    const next = Number(baud.value);
    switching = true;
    refresh();
    try {
      if (state === "running") await session.setBaud(next);
      acceptedBaud = next;
    } catch (error) { baud.value = String(acceptedBaud); report(error); }
    finally { switching = false; refresh(); }
  };
  const clearLog = button("serial.clear", () => { buffer.clear(); schedule(); });
  controls.append(toggleButton, baud, scroll.group, time.group, clearLog, status);
  const sendControls = element("div", "monitor-send");
  const input = element("input");
  accessible(input, "serial.input");
  const send = button("serial.send", sendText);
  sendControls.append(input, ending, send);
  let sending = false;
  async function sendText() {
    if (sending || state !== "running") return;
    const text = input.value;
    sending = true;
    refresh();
    try {
      await session.send(text, ending.value as LineEnding);
      if (input.value === text) input.value = "";
    } catch (error) { report(error); }
    finally { sending = false; refresh(); }
  }
  function sendOnEnter(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    void sendText();
  }
  input.addEventListener("keydown", sendOnEnter);
  ending.addEventListener("keydown", sendOnEnter);
  function refresh() {
    const prefix = view === "plotter" ? "plot" : "serial";
    label(toggleButton, `${prefix}.${state === "running" || state === "paused" ? "stop" : "start"}`);
    status.textContent = t(`${prefix}.${state}`) + (detail ? " · " + (isMessageKey(detail) ? t(detail) : detail) : "");
    input.placeholder = t("serial.input");
    send.disabled = state !== "running" || sending;
    input.disabled = state !== "running";
    toggleButton.disabled = switching;
    baud.disabled = switching || state === "paused";
  }
  const offState = session.onState((next, reason) => {
    state = next;
    detail = reason;
    midLine = false;
    plot?.resetInput();
    refresh();
  });
  const offLocale = onLocaleChange(refresh);
  panel.append(controls, log, sendControls);
  refresh();
  function open() { if (state === "stopped" || state === "error") void toggle(); }
  function setView(next: typeof view) {
    view = next;
    panel.dataset.view = next ?? "";
    const plotting = view === "plotter";
    accessible(panel, plotting ? "cmd.plotter" : "cmd.monitor");
    if (plotting && !plot) {
      plot = createPlotter();
      plot.resetInput(midLine);
      controls.append(plot.controls);
      panel.append(plot.surface);
    }
    plot?.setVisible(plotting);
    refresh();
    for (const node of [scroll.group, time.group, clearLog, log, sendControls]) node.hidden = plotting;
    if (view === "monitor") schedule();
    else if (frame !== undefined) { cancelAnimationFrame(frame); frame = undefined; }
  }
  return { panel: Object.assign(panel, { open, setView }), open,
    dispose() { plot?.dispose(); offState(); offData(); offLocale(); if (frame !== undefined) cancelAnimationFrame(frame); } };
}

export type SerialPanel = ReturnType<typeof createMonitorPanel>["panel"];
