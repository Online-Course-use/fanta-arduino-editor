import type { LineEnding, MonitorSession } from "../serial/monitor.js";
import { accessible, button, element, label } from "./dom.js";
import { isMessageKey, onLocaleChange, t } from "../i18n/index.js";

const maxLineLength = 4096;
interface LogLine { text: string; stamp: string; ended: boolean }

export function createLineBuffer(limit = 10_000) {
  const lines: LogLine[] = [];
  let first = 0;
  let end = 0;
  let partial: LogLine | undefined;
  let length = 0;
  let afterCR = false;

  function current(stamp: string) {
    if (!partial) {
      partial = { text: "", stamp, ended: false };
      lines[end % limit] = partial;
      end++;
      first = Math.max(first, end - limit);
    }
    return partial;
  }
  function finish(stamp: string, tail: string) {
    const line = current(stamp);
    line.text += tail;
    line.ended = true;
    partial = undefined;
    length = 0;
  }
  function formatLine(id: number, timestamps: boolean) {
    const line = lines[id % limit];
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
          if (length === maxLineLength) {
            finish(stamp, chunk.slice(start, offset));
            start = offset;
          }
          current(stamp);
          length++;
        }
        afterCR = ch === "\r";
        offset += ch.length;
      }
      if (partial) partial.text += chunk.slice(start);
    },
    clear() { lines.length = 0; first = end; partial = undefined; length = 0; afterCR = false; },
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
  function schedule() { frame ??= requestAnimationFrame(render); }
  const offData = session.onData(text => { buffer.append(text, new Date().toLocaleTimeString()); schedule(); });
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
  controls.append(toggleButton, baud, scroll.group, time.group, button("serial.clear", () => { buffer.clear(); schedule(); }), status);
  const form = element("form", "monitor-send");
  const input = element("input");
  accessible(input, "serial.input");
  const send = element("button");
  send.type = "submit";
  label(send, "serial.send");
  form.append(input, ending, send);
  let sending = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending || state !== "running") return;
    const text = input.value;
    sending = true;
    refresh();
    try {
      await session.send(text, ending.value as LineEnding);
      if (input.value === text) input.value = "";
    } catch (error) { report(error); }
    finally { sending = false; refresh(); }
  };
  function refresh() {
    label(toggleButton, state === "running" || state === "paused" ? "serial.stop" : "serial.start");
    status.textContent = t(`serial.${state}`) + (detail ? " · " + (isMessageKey(detail) ? t(detail) : detail) : "");
    input.placeholder = t("serial.input");
    send.disabled = state !== "running" || sending;
    input.disabled = state !== "running";
    toggleButton.disabled = switching;
    baud.disabled = switching || state === "paused";
  }
  const offState = session.onState((next, reason) => { state = next; detail = reason; refresh(); });
  const offLocale = onLocaleChange(refresh);
  panel.append(controls, log, form);
  refresh();
  return { panel, open() { if (state === "stopped" || state === "error") void toggle(); },
    dispose() { offState(); offData(); offLocale(); if (frame !== undefined) cancelAnimationFrame(frame); } };
}
