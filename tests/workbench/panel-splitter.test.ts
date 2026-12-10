import { afterEach, expect, it, vi } from "vitest";
import { createSettings } from "../../src/settings/index.js";
import { bindPanelSplitter } from "../../src/workbench/panel-splitter.js";
import { TestElement } from "./dom.js";

afterEach(() => vi.unstubAllGlobals());

function setup(saved?: number) {
  const stack = new TestElement();
  stack.clientHeight = 808;
  const handle = Object.assign(new TestElement(), {
    focus: vi.fn(), setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => true,
  });
  const divider = handle as unknown as HTMLElement;
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const storage = { getItem: () => JSON.stringify({ panelHeight: saved }), setItem: vi.fn() };
  const settings = createSettings(storage);
  const dispose = bindPanelSplitter(stack as unknown as HTMLElement, divider, settings);
  const height = () => Number(handle.attributes.get("aria-valuenow"));
  function key(key: string) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
    divider.onkeydown!.call(divider, event as KeyboardEvent);
    return event.defaultPrevented;
  }
  function pointer(type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
    clientY: number, pointerId = 1) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, clientY, pointerId, isPrimary: true });
    divider[`on${type}`]!.call(divider, event as PointerEvent);
  }
  return { handle, height, key, pointer, settings, storage, dispose, disconnect,
    resize(total: number) { stack.clientHeight = total; resize(); } };
}

it("starts at 35%, clamps both panes on resize and restores the saved height when room returns", () => {
  const ui = setup();
  expect(ui.handle.attributes.get("role")).toBe("separator");
  expect(ui.handle.attributes.get("aria-orientation")).toBe("horizontal");
  expect(ui.height()).toBe(280);
  ui.resize(408);
  expect(ui.height()).toBe(140);
  expect(ui.key("ArrowUp")).toBe(true);
  expect(ui.settings.get().panelHeight).toBe(156);
  ui.resize(256);
  expect(ui.height()).toBe(128);
  expect(ui.handle.attributes.get("aria-valuemax")).toBe("128");
  ui.resize(1008);
  expect(ui.height()).toBe(156);
  expect(ui.storage.setItem).toHaveBeenCalledOnce();
  ui.dispose();
  expect(ui.disconnect).toHaveBeenCalledOnce();
});

it("previews pointer travel, ignores another pointer, and commits once at the editor minimum", () => {
  const ui = setup(300);
  ui.pointer("pointerdown", 500);
  expect(ui.handle.setPointerCapture).toHaveBeenCalledWith(1);
  ui.pointer("pointermove", 400, 2);
  expect(ui.height()).toBe(300);
  ui.pointer("pointermove", 400);
  expect(ui.height()).toBe(400);
  ui.pointer("pointermove", -200);
  expect(ui.height()).toBe(680);
  expect(ui.storage.setItem).not.toHaveBeenCalled();
  ui.pointer("pointerup", -200);
  expect(ui.settings.get().panelHeight).toBe(680);
  expect(ui.storage.setItem).toHaveBeenCalledOnce();
  expect(ui.handle.releasePointerCapture).toHaveBeenCalledWith(1);
  expect(ui.key("ArrowUp")).toBe(true);
  expect(ui.height()).toBe(680);
  expect(ui.key("ArrowDown")).toBe(true);
  expect(ui.height()).toBe(664);
  ui.dispose();
});

it("Home and End commit the current accessible limits, including after a resize", () => {
  const ui = setup(300);
  expect(ui.key("Home")).toBe(true);
  expect(ui.settings.get().panelHeight).toBe(Number(ui.handle.attributes.get("aria-valuemin")));
  ui.resize(600);
  expect(ui.key("End")).toBe(true);
  expect(ui.settings.get().panelHeight).toBe(Number(ui.handle.attributes.get("aria-valuemax")));
  expect(ui.height()).toBe(472);
  ui.dispose();
});

it.each(["pointercancel", "lostpointercapture"] as const)("restores the preference on %s", cancel => {
  const ui = setup(250);
  ui.pointer("pointerdown", 200);
  ui.pointer("pointermove", 900);
  expect(ui.height()).toBe(128);
  ui.pointer(cancel, 900);
  expect(ui.height()).toBe(250);
  expect(ui.storage.setItem).not.toHaveBeenCalled();
  expect(ui.key("ArrowLeft")).toBe(false);
  ui.dispose();
});
