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
  close() { this.open = false; this.onclose?.(); }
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
  expect(select.dispatchEvent(enter(true))).toBe(true);
  expect(dom.byTag("dialog").open).toBe(true);
  if (via === "click") accept.dispatchEvent(new Event("click"));
  else expect(select.dispatchEvent(enter())).toBe(false);
  await expect(result).resolves.toBe("leonardo");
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
  input.dispatchEvent(enter(true));
  expect(apply).not.toHaveBeenCalled();
  accept.dispatchEvent(new Event("click"));
  expect(dom.alert().textContent).toBe("duplicate name");
  expect(dialogs.dialog.open).toBe(true);
  input.value = "new.h";
  expect(input.dispatchEvent(enter())).toBe(false);
  expect(apply.mock.calls).toEqual([["used.h"], ["new.h"]]);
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

it("searches with Enter and Shift+Enter after IME composition ends", () => {
  sandboxDocument();
  const find = vi.fn(() => true);
  const search = createSearch(find, vi.fn(), vi.fn());
  search.open(false, "目標");
  function keydown(isComposing: boolean, shiftKey = false) {
    const event = Object.assign(enter(isComposing), { shiftKey });
    Object.defineProperty(event, "target", { value: search.node.children[0] });
    search.node.onkeydown!(event as KeyboardEvent);
    return event.defaultPrevented;
  }
  expect(keydown(true)).toBe(false);
  expect(find).not.toHaveBeenCalled();
  expect(keydown(false)).toBe(true);
  expect(keydown(false, true)).toBe(true);
  expect(find.mock.calls).toEqual([["目標", false], ["目標", true]]);
});
