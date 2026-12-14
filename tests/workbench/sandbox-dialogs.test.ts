import { afterEach, expect, it, vi } from "vitest";
import { createSettings } from "../../src/settings/index.js";
import { createDialogs } from "../../src/workbench/dialogs.js";
import { chooseInDialog } from "../../src/workbench/picker.js";
import { createSearch } from "../../src/workbench/search.js";
import { TestElement } from "./dom.js";

class DialogElement extends TestElement {
  constructor(readonly tag: string) { super(); }
  open = false;
  required = false;
  onclose?: () => void;
  close() {
    if (!this.open) return;
    this.open = false;
    queueMicrotask(() => this.onclose?.());
  }
  showModal() { this.open = true; }
  remove = vi.fn();
  focus = vi.fn();
  select = vi.fn();
  reportValidity() { return !this.required || !!this.value; }
}

function sandboxDocument() {
  const nodes: DialogElement[] = [];
  vi.stubGlobal("document", { createElement(tag: string) {
    const node = new DialogElement(tag);
    nodes.push(node);
    return node;
  } });
  return {
    byTag: (tag: string) => nodes.find(node => node.tag === tag)!,
    field: (key: string) => nodes.find(node => node.dataset.accessible === key)!,
    button: (key: string) => nodes.find(node => node.tag === "button" && node.dataset.label === key)!,
    alert: () => nodes.find(node => node.attributes.get("role") === "alert")!,
  };
}

const enter = (isComposing = false) => Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", isComposing });
afterEach(() => vi.unstubAllGlobals());

it.each(["click", "Enter"])("chooses Leonardo via %s without a submit event", async via => {
  const dom = sandboxDocument();
  const root = document.createElement("main");
  const result = chooseInDialog(root, "cmd.board", "serial.confirmBoard", new AbortController().signal,
    [{ id: "uno-r3", name: "Uno" }, { id: "leonardo", name: "Leonardo" }]);
  const select = dom.byTag("select");
  const accept = dom.button("form.apply");
  expect(select.focus).toHaveBeenCalledOnce();
  expect(accept).toHaveProperty("type", "button");
  select.value = "leonardo";
  if (via === "click") accept.dispatchEvent(new Event("click"));
  else expect(select.dispatchEvent(enter())).toBe(false);
  await expect(result).resolves.toBe("leonardo");
});

it.each(["abort", "Esc"])("returns null when the open picker is dismissed by %s", async reason => {
  const dom = sandboxDocument();
  const controller = new AbortController();
  const result = chooseInDialog(document.createElement("main"), "cmd.board", "serial.confirmBoard", controller.signal,
    [{ id: "leonardo", name: "Leonardo" }]);
  dom.byTag("select").value = "leonardo";
  const dialog = dom.byTag("dialog");
  expect(dialog.open).toBe(true);
  if (reason === "abort") controller.abort();
  else {
    // Esc requests cancellation. The browser closes the dialog unless a listener prevents it.
    if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
  }
  expect(dialog.open).toBe(false);
  await expect(result).resolves.toBeNull();
  expect(dialog.remove).toHaveBeenCalledOnce();
});

it("keeps the picker pending during IME Enter and resolves once on two confirm clicks", async () => {
  const dom = sandboxDocument();
  const result = chooseInDialog(document.createElement("main"), "cmd.board", "serial.confirmBoard", new AbortController().signal,
    [{ id: "leonardo", name: "Leonardo" }]);
  const settled = vi.fn();
  const observed = result.then(settled);
  const dialog = dom.byTag("dialog");
  const select = dom.byTag("select");
  select.value = "leonardo";
  expect(select.dispatchEvent(enter(true))).toBe(true);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  expect(dialog.open).toBe(true);
  const accept = dom.button("form.apply");
  accept.dispatchEvent(new Event("click"));
  accept.dispatchEvent(new Event("click"));
  await observed;
  expect(settled).toHaveBeenCalledExactlyOnceWith("leonardo");
  expect(dialog.remove).toHaveBeenCalledOnce();
});

it.each([["form.cancel", null], ["form.apply", "ok"]] as const)("handles %s in the picker without choices", async (key, expected) => {
  const dom = sandboxDocument();
  const result = chooseInDialog(document.createElement("main"), "cmd.examples", "sketch.replacePrompt", new AbortController().signal);
  expect(dom.button("form.cancel").focus).toHaveBeenCalledOnce();
  dom.button(key).dispatchEvent(new Event("click"));
  await expect(result).resolves.toBe(expected);
});

it.each(["add", "rename"] as const)("validates %s and retries on click or Enter without a submit event", action => {
  const dom = sandboxDocument();
  const dialogs = createDialogs(createSettings());
  const apply = vi.fn((name: string) => name === "used.h" ? "duplicate name" : undefined);
  dialogs.file(action, "old.h", apply);
  const input = dom.byTag("input");
  const accept = dom.button("form.apply");
  expect(accept).toHaveProperty("type", "button");
  expect(input.focus).toHaveBeenCalledOnce();
  expect(input.select).toHaveBeenCalledOnce();
  expect(input.value).toBe(action === "rename" ? "old.h" : "");
  input.value = "";
  accept.dispatchEvent(new Event("click"));
  expect(apply).not.toHaveBeenCalled();
  input.value = "used.h";
  expect(input.dispatchEvent(enter(true))).toBe(true);
  expect(dialogs.dialog.open).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  accept.dispatchEvent(new Event("click"));
  expect(dom.alert().textContent).toBe("duplicate name");
  expect(dialogs.dialog.open).toBe(true);
  input.value = "new.h";
  expect(input.dispatchEvent(enter())).toBe(false);
  expect(apply.mock.calls).toEqual([["used.h"], ["new.h"]]);
  expect(dialogs.dialog.open).toBe(false);
});

it("applies a valid filename only once on two consecutive confirm clicks", () => {
  const dom = sandboxDocument();
  const dialogs = createDialogs(createSettings());
  const apply = vi.fn();
  dialogs.file("add", "", apply);
  dom.byTag("input").value = "pins.h";
  const accept = dom.button("form.apply");
  accept.dispatchEvent(new Event("click"));
  accept.dispatchEvent(new Event("click"));
  expect(apply).toHaveBeenCalledExactlyOnceWith("pins.h");
  expect(dialogs.dialog.open).toBe(false);
});

it.each(["sketch.remove", "form.cancel"])("handles %s for file removal with initial focus on cancel", key => {
  const dom = sandboxDocument();
  const dialogs = createDialogs(createSettings());
  const apply = vi.fn();
  dialogs.file("remove", "old.h", apply);
  expect(dom.button("form.cancel").focus).toHaveBeenCalledOnce();
  expect(dom.button("sketch.remove")).toHaveProperty("type", "button");
  dom.button(key).dispatchEvent(new Event("click"));
  expect(apply).toHaveBeenCalledTimes(key === "sketch.remove" ? 1 : 0);
  expect(dialogs.dialog.open).toBe(false);
});

it.each(["cmd.find", "search.replacement"])("searches with Enter and Shift+Enter in %s after IME composition ends", field => {
  const dom = sandboxDocument();
  const find = vi.fn(() => true);
  const replace = vi.fn(() => true);
  const search = createSearch(find, replace, vi.fn());
  search.open(true, "目標");
  dom.field("search.replacement").value = "取代文字";
  function keydown(isComposing: boolean, shiftKey = false) {
    const event = Object.assign(enter(isComposing), { shiftKey });
    Object.defineProperty(event, "target", { value: dom.field(field) });
    search.node.onkeydown!(event as KeyboardEvent);
    return event.defaultPrevented;
  }
  expect(keydown(true)).toBe(false);
  expect(find).not.toHaveBeenCalled();
  expect(keydown(false)).toBe(true);
  expect(keydown(false, true)).toBe(true);
  expect(find.mock.calls).toEqual([["目標", false], ["目標", true]]);
  expect(replace).not.toHaveBeenCalled();
});
