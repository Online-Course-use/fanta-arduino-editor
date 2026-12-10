import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { t, onLocaleChange } from "../i18n/index.js";
import { accessible, button, element, label } from "../workbench/dom.js";
import { createSamples, pointLimits, type Trace } from "./samples.js";

const colors = {
  light: ["#007386", "#b24500", "#693db0", "#26733e", "#ad275c", "#325db9", "#776000", "#58626e"],
  dark: ["#69d8e6", "#ffab74", "#c4a3ff", "#8be1a0", "#ff9fcb", "#94b8ff", "#ebd376", "#c8d1dc"],
};

export function createPlotter() {
  const samples = createSamples();
  const controls = element("div", "plot-controls");
  const pause = button("plot.pause", () => {
    samples.setPaused(!samples.paused);
    pause.setAttribute("aria-pressed", String(samples.paused));
  });
  pause.setAttribute("aria-pressed", "false");
  const clear = button("plot.clear", () => {
    samples.clear();
    labels = [];
    legend.replaceChildren();
    rebuild = true;
    schedule();
  });
  const limit = element("select");
  accessible(limit, "plot.points");
  for (const n of pointLimits) {
    const option = element("option");
    option.value = option.textContent = String(n);
    limit.append(option);
  }
  limit.value = String(samples.capacity);
  limit.onchange = () => { samples.setCapacity(Number(limit.value)); schedule(); };
  const limitLabel = element("label");
  limitLabel.append(label(element("span"), "plot.points"), limit);
  const legend = element("div", "plot-legend");
  legend.setAttribute("role", "group");
  accessible(legend, "plot.traces");
  controls.append(pause, clear, limitLabel, legend);

  const surface = element("div", "plot-surface");
  surface.setAttribute("role", "img");
  accessible(surface, "cmd.plotter");
  const empty = label(element("span", "plot-empty"), "plot.waiting");
  surface.append(empty);
  let chart: uPlot | undefined;
  let active = false;
  let rebuild = true;
  let frame: number | undefined;
  let labels: { input: HTMLInputElement; name: HTMLElement; value: HTMLElement; group: HTMLLabelElement }[] = [];
  let palette = colors.light;
  let observer: MutationObserver | undefined;

  function seriesName(trace: Trace) {
    return trace.name ?? t("plot.series", { n: trace.position + 1 });
  }
  function updateLegend() {
    for (let i = labels.length; i < samples.traces.length; i++) {
      const group = element("label", "plot-trace");
      const input = element("input");
      input.type = "checkbox";
      input.checked = true;
      input.onchange = () => { chart?.setSeries(i + 1, { show: input.checked }); schedule(); };
      const name = element("span");
      const value = element("span", "plot-value");
      group.append(input, name, value);
      labels.push({ input, name, value, group });
      legend.append(group);
    }
    labels.forEach(({ name, input, group }, i) => {
      name.textContent = seriesName(samples.traces[i]);
      input.setAttribute("aria-label", name.textContent);
      group.style.setProperty("--trace-color", palette[i % palette.length]);
    });
  }
  function render() {
    frame = undefined;
    if (!active) return;
    const width = surface.clientWidth;
    const height = surface.clientHeight;
    if (!width || !height) return;
    empty.hidden = samples.traces.length > 0;
    if (!empty.hidden) { chart?.destroy(); chart = undefined; return; }
    const data = samples.snapshot();
    if (rebuild || labels.length !== samples.traces.length || !chart) {
      palette = surface.closest("[data-theme]")?.getAttribute("data-theme") === "dark" ? colors.dark : colors.light;
      updateLegend();
      const style = getComputedStyle(surface);
      const axis = { stroke: style.getPropertyValue("--text").trim(), font: "11px sans-serif",
        grid: { stroke: style.getPropertyValue("--line").trim(), width: 1 }, ticks: { show: false } };
      chart?.destroy();
      chart = new uPlot({
        width, height, padding: [4, 8, 0, 0], legend: { show: false }, cursor: { show: false },
        scales: { x: { time: false } },
        axes: [{ ...axis, size: 22, space: 48 }, { ...axis, size: 50, space: 24 }],
        series: [{}, ...samples.traces.map((trace, i) => ({
          label: seriesName(trace), stroke: palette[i % palette.length], width: 2,
          show: labels[i].input.checked, dash: i >= palette.length ? [5, 3] : [],
        }))],
      }, data, surface);
      rebuild = false;
    } else {
      if (chart.width !== width || chart.height !== height) chart.setSize({ width, height });
      chart.setData(data);
    }
    labels.forEach(({ value }, i) => {
      const latest = String(data[i + 1].at(-1) ?? "—");
      if (value.textContent !== latest) value.textContent = latest;
    });
  }
  function schedule() {
    if (active && frame === undefined) frame = requestAnimationFrame(render);
  }
  function invalidate() { rebuild = true; schedule(); }
  const resize = new ResizeObserver(schedule);
  resize.observe(surface);
  const offLocale = onLocaleChange(invalidate);
  function setVisible(value: boolean) {
    active = value;
    controls.hidden = surface.hidden = !value;
    if (value) {
      const root = surface.closest("[data-theme]");
      if (root && !observer) {
        observer = new MutationObserver(invalidate);
        observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
      }
      schedule();
    } else if (frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  }
  return { controls, surface, setVisible, resetInput: samples.resetInput,
    append(text: string) { if (samples.append(text)) schedule(); },
    dispose() {
      setVisible(false);
      resize.disconnect();
      observer?.disconnect();
      offLocale();
      chart?.destroy();
    },
  };
}
