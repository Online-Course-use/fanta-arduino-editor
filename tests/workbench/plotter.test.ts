import { afterEach, expect, it, vi } from "vitest";
import type uPlot from "uplot";
import { createMonitor, createPortManager } from "../../src/serial/index.js";
import { createMonitorPanel } from "../../src/workbench/monitor.js";
import { createWorkbench } from "../../src/workbench/index.js";
import { createSketchStore } from "../../src/sketch/model.js";
import { createSettings } from "../../src/settings/index.js";
import { getBoard } from "../../boards/index.js";
import { setLocale } from "../../src/i18n/index.js";
import { TestPort } from "../serial/test-port.js";
import { TestSerial } from "../serial/test-serial.js";
import { mockDocument, TestElement } from "./dom.js";

const chart = vi.hoisted(() => ({ create: vi.fn(), setData: vi.fn(), setSeries: vi.fn(), destroy: vi.fn(), setSize: vi.fn() }));
vi.mock("uplot", () => ({ default: class {
  width = 500; height = 160;
  constructor(options: uPlot.Options, data: uPlot.AlignedData) { chart.create(options, data); }
  setData = chart.setData; setSeries = chart.setSeries; destroy = chart.destroy; setSize = chart.setSize;
} }));
vi.mock("../../src/editor/index.js", () => ({ createCodeEditor: () => ({
  sync: vi.fn(), configure: vi.fn(), dispose: vi.fn(),
}) }));
afterEach(() => { setLocale("zh-TW"); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("opens from the toolbar, shares one reader and baud across views, and resumes after upload", async () => {
  const controls = mockDocument();
  const create = document.createElement.bind(document);
  let theme = "light";
  const themedRoot = { getAttribute: () => theme };
  vi.spyOn(document, "createElement").mockImplementation(tag => Object.assign(create(tag), {
    clientWidth: 500, clientHeight: 160, closest: () => themedRoot,
  }));
  let themeChanged!: () => void;
  vi.stubGlobal("MutationObserver", class {
    constructor(fn: () => void) { themeChanged = fn; }
    observe() {} disconnect() {}
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#445566" }));
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; });
  vi.stubGlobal("cancelAnimationFrame", (n: number) => frames.delete(n));
  const flush = () => { const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(0)); };

  const port = new TestPort();
  const opened = vi.spyOn(port, "open");
  const ports = createPortManager(new TestSerial([port]), [getBoard("uno-r3")!]);
  await ports.choose();
  const monitor = createMonitor(ports);
  const ui = createWorkbench(new TestElement() as unknown as HTMLElement, createSketchStore(), createSettings());
  const report = vi.fn();
  const panel = createMonitorPanel(monitor, [9600, 115200], 9600, baud => monitor.start(baud), report);
  ui.output.installMonitor(panel.panel, () => { ui.output.show("monitor"); panel.open(); });
  const toolbar = controls.find(c => c.dataset.accessible === "cmd.plotter")!;
  const byLabel = (key: string) => controls.find(c => c.dataset.label === key)!;
  const receive = async (s: string) => {
    const next = new Promise<void>(resolve => { const off = monitor.onData(() => { off(); resolve(); }); });
    port.receive(...new TextEncoder().encode(s));
    await next;
  };
  try {
    toolbar.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(byLabel("plot.stop").disabled).toBe(false));
    expect(panel.panel.dataset.view).toBe("plotter");
    expect(opened).toHaveBeenCalledTimes(1);
    await receive("temp:21,light:4\n");
    await receive("light:5 temp:22\r\n");
    expect(frames.size).toBe(1);
    flush();
    expect(chart.create.mock.lastCall![1]).toEqual([[1, 2], [21, 22], [4, 5]]);

    const legend = controls.find(c => c.dataset.accessible === "plot.traces")!;
    const checkbox = legend.children[0].children[0] as unknown as HTMLInputElement;
    checkbox.checked = false;
    checkbox.onchange!(new Event("change"));
    expect(chart.setSeries).toHaveBeenCalledWith(1, { show: false });
    const pause = byLabel("plot.pause");
    pause.dispatchEvent(new Event("click"));
    await receive("temp:99\n");
    flush();
    expect(chart.setData.mock.lastCall![0][0]).toHaveLength(2);
    expect(pause.attributes.get("aria-pressed")).toBe("true");
    pause.dispatchEvent(new Event("click"));

    byLabel("cmd.monitor").dispatchEvent(new Event("click"));
    flush();
    expect(Array.from(panel.panel.children[1].children).map(c => c.textContent).join("")).toContain("temp:99\n");
    expect(opened).toHaveBeenCalledTimes(1);
    const baud = controls.find(c => c.dataset.accessible === "serial.baud") as unknown as HTMLSelectElement;
    baud.value = "115200";
    await baud.onchange!(new Event("change"));
    toolbar.dispatchEvent(new Event("click"));
    expect(baud.value).toBe("115200");
    await receive("temp:2");
    const upload = await ports.acquire("upload");
    expect(baud.disabled).toBe(true);
    expect(port.readable).toBeNull();
    await upload.release();
    expect(opened).toHaveBeenCalledTimes(3);
    expect(opened).toHaveBeenLastCalledWith({ baudRate: 115200, bufferSize: 4096 });
    await receive("temp:7\n");
    flush();
    expect(chart.setData.mock.lastCall![0][1]).toEqual([21, 22, 7]);

    const light = chart.create.mock.lastCall![0].series[1].stroke;
    theme = "dark"; themeChanged(); flush();
    expect(chart.create.mock.lastCall![0].series[1].stroke).not.toBe(light);
    expect(chart.create.mock.lastCall![0].series[1].show).toBe(false);
    byLabel("plot.clear").dispatchEvent(new Event("click"));
    flush();
    expect(legend.children).toHaveLength(0);
    expect(byLabel("plot.waiting").hidden).toBe(false);
    const points = controls.find(c => c.dataset.accessible === "plot.points") as unknown as HTMLSelectElement;
    points.value = "100";
    points.onchange!(new Event("change"));
    await receive(Array.from({ length: 250 }, (_, n) => n + "\n").join(""));
    setLocale("en");
    expect(frames.size).toBe(1);
    flush();
    expect(chart.create.mock.lastCall![1][1]).toEqual(Array.from({ length: 100 }, (_, i) => 150 + i));
    expect(legend.children[0].children[0].attributes.get("aria-label")).toBe("Series 1");
    expect(report).not.toHaveBeenCalled();
  } finally { await monitor.stop(); panel.dispose(); ui.dispose(); }
});
