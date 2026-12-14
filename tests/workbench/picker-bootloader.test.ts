import { afterEach, expect, it, vi } from "vitest";
import { getBoard } from "../../boards/index.js";
import { promptBootloader } from "../../src/workbench/picker.js";
import { TestElement } from "./dom.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it("剩餘秒數與按鈕顯示於對話框，點擊才要求權限，授權或逾時後清理", async () => {
  vi.useFakeTimers();
  class Node extends TestElement {
    onclick?: () => Promise<void>;
    remove = vi.fn();
    showModal = vi.fn();
    focus = vi.fn();
  }
  const nodes = new Map<string, Node[]>();
  const body = new Node();
  const root = new Node();
  body.append(root);
  vi.stubGlobal("document", {
    body,
    getElementById: (id: string) => id === "app" ? root : null,
    createElement(tag: string) {
      const node = new Node();
      nodes.set(tag, [...nodes.get(tag) ?? [], node]);
      return node;
    },
  });
  const choose = vi.fn(async () => {});
  const stop = new AbortController();
  promptBootloader({ board: getBoard("leonardo")!, deadline: performance.now() + 7000, signal: stop.signal, choose });
  const dialog = nodes.get("dialog")![0];
  const [message, clock] = nodes.get("p")!;
  expect(root.children).toContain(dialog);
  expect(body.children).toEqual([root]);
  expect(dialog.showModal).toHaveBeenCalledOnce();
  expect(message.textContent).toContain("（USB 2341:0036、2A03:0036）");
  expect(clock.textContent).toContain("7 秒");
  await vi.advanceTimersByTimeAsync(1000);
  expect(clock.textContent).toContain("6 秒");
  expect(choose).not.toHaveBeenCalled();
  await nodes.get("button")![0].onclick!();
  expect(choose).toHaveBeenCalledOnce();
  stop.abort();
  expect(dialog.remove).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
