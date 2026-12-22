import { expect, it, vi } from "vitest";
import { connectPlatform } from "../../src/app/platform.js";
import { blankSketch, createSketchStore } from "../../src/sketch/model.js";
import type { HostHandlers } from "../../src/host/types.js";

function setup(embedded: boolean, parentOriginRejected = false) {
  const store = createSketchStore();
  const ui = { setReadonly: store.setReadonly, setSaveState: vi.fn(), notice: vi.fn(),
    load: vi.fn((sketch: ReturnType<typeof blankSketch>) => store.replace(sketch, "load")) };
  const bridge = { embedded, parentOriginRejected, notifyChanged: vi.fn(), requestSave: vi.fn(), compileToken: vi.fn() };
  const events = { changed: vi.fn(), beforeLoad: vi.fn(), visible: vi.fn(), download: vi.fn() };
  let host!: HostHandlers;
  const connection = connectPlatform(store, ui, handlers => { host = handlers; return bridge; }, events);
  return { store, ui, host, bridge, events, connection };
}
it("loads host snapshots without echoing PROJECT_CHANGED, routes visibility, SAVE_STATE and Ctrl+S", () => {
  const { host, bridge, ui, store, connection, events } = setup(true);
  host.loadProject(null, { preserveView: false, readonly: true });
  expect(store.readonly()).toBe(true);
  const next = blankSketch("Blink");
  host.loadProject(next, { preserveView: true, readonly: false });
  expect(ui.load).toHaveBeenLastCalledWith(next, { preserveView: true });
  expect(events.beforeLoad.mock.calls).toEqual([[false], [true]]);
  expect(host.snapshot()).toEqual(next);
  expect(bridge.notifyChanged).not.toHaveBeenCalled();
  store.addFile("pins.h");
  expect(bridge.notifyChanged).toHaveBeenCalledOnce();
  host.setReadonly(true);
  expect(bridge.notifyChanged).toHaveBeenCalledOnce();
  host.setVisible(false);
  expect(events.visible).toHaveBeenCalledWith(false);
  host.saveState({ state: "error", message: "offline" });
  expect(ui.setSaveState).toHaveBeenCalledWith({ state: "error", message: "offline" });
  connection.save();
  expect(bridge.requestSave).toHaveBeenCalledOnce();
});
it("downloads locally when opened directly and locks an unauthorized embedding", () => {
  const direct = setup(false);
  direct.connection.save();
  expect(direct.store.readonly()).toBe(false);
  expect(direct.events.download).toHaveBeenCalledOnce();
  expect(direct.bridge.requestSave).not.toHaveBeenCalled();
  const rejected = setup(true, true);
  expect(rejected.store.readonly()).toBe(true);
  expect(rejected.ui.notice).toHaveBeenCalledWith("host.authorized");
});
