import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n/index.js";
import { createOutput } from "../../src/workbench/output.js";
import { mockDocument } from "./dom.js";

afterEach(() => { setLocale("zh-TW"); vi.unstubAllGlobals(); });

it.each([
  ["zh-TW", "取消驗證", "取消上傳", "略過等候"],
  ["en", "Cancel verification", "Cancel upload", "Skip waiting"],
] as const)("shows the active cancel label and only runs its current action in %s", (locale, verify, upload, wait) => {
  setLocale(locale);
  const controls = mockDocument();
  const output = createOutput();
  const button = controls.find(node => node.dataset.label === "compile.cancel")!;
  const cancel = vi.fn(), skip = vi.fn();
  expect(button.hidden).toBe(true);

  output.setCancel(cancel, "upload.cancel");
  expect(button.hidden).toBe(false);
  expect(button.textContent).toBe(upload);
  expect(button.dataset.label).toBe("upload.cancel");
  button.dispatchEvent(new Event("click"));
  output.setCancel(skip, "upload.skipWait");
  expect(button.textContent).toBe(wait);
  expect(button.dataset.label).toBe("upload.skipWait");
  button.dispatchEvent(new Event("click"));
  expect(cancel).toHaveBeenCalledOnce();
  expect(skip).toHaveBeenCalledOnce();

  output.setCancel(null);
  expect(button.hidden).toBe(true);
  button.dispatchEvent(new Event("click"));
  expect(skip).toHaveBeenCalledOnce();
  output.setCancel(cancel);
  expect(button.textContent).toBe(verify);
  expect(button.dataset.label).toBe("compile.cancel");
});
