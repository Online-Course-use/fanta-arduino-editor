import { expect, it } from "vitest";
import { enabled, menus, shortcutCommand } from "../../src/workbench/commands.js";
import { createPreviewStore } from "../../src/workbench/preview-store.js";

it("matches exact IDE chords, supports Command on macOS and leaves plain typing alone", () => {
  const key = { key: "s", ctrlKey: true, shiftKey: false, metaKey: false, altKey: false };
  expect(shortcutCommand(key)).toBe("save");
  expect(shortcutCommand({ ...key, ctrlKey: false, metaKey: true, key: "r" })).toBe("verify");
  expect(shortcutCommand({ ...key, key: "M", shiftKey: true })).toBe("monitor");
  expect(shortcutCommand({ ...key, key: "/" })).toBe("comment");
  // The browser keeps these two; the menu must not promise them.
  for (const reserved of ["t", "n"]) expect(shortcutCommand({ ...key, key: reserved })).toBeUndefined();
  expect(shortcutCommand({ ...key, key: "F", ctrlKey: false, shiftKey: true, altKey: true })).toBe("format");
  expect(shortcutCommand({ ...key, key: "Ï", code: "KeyF", ctrlKey: false, shiftKey: true, altKey: true })).toBe("format");
  expect(shortcutCommand({ ...key, key: "F", shiftKey: true, altKey: true })).toBeUndefined();
  expect(shortcutCommand({ ...key, altKey: true })).toBeUndefined();
  expect(shortcutCommand({ ...key, ctrlKey: false })).toBeUndefined();
});

it("keeps read-only board operations available and protects mutations in both menu and store", () => {
  expect(menus.map(m => m[0])).toEqual(["menu.file", "menu.edit", "menu.sketch", "menu.tools", "menu.help"]);
  for (const command of ["verify", "upload", "monitor", "download", "selectBoard"] as const) expect(enabled(command, true, false)).toBe(true);
  for (const command of ["new", "open", "examples", "undo", "replace", "comment"] as const) expect(enabled(command, true, true)).toBe(false);
  expect(enabled("plotter", true, false)).toBe(true);
  expect(menus.find(([name]) => name === "menu.tools")?.[1]).toContain("format");
  expect(menus.find(([name]) => name === "menu.tools")?.[1]).toContain("selectBoard");
  expect(enabled("format", false, false)).toBe(true);
  expect(enabled("format", true, false)).toBe(false);
  const store = createPreviewStore();
  store.addFile("helper.h");
  store.setContent("helper.h", "int x;");
  store.renameFile("helper.h", "pins.h");
  store.renameFile("sketch.ino", "Blink.ino");
  expect(store.get().name).toBe("Blink");
  expect(store.get().files[1]).toEqual({ path: "pins.h", content: "int x;" });
  expect(() => store.addFile("PINS.h")).toThrow();
  expect(() => store.removeFile("Blink.ino")).toThrow();
  store.setReadonly(true);
  expect(() => store.setContent("pins.h", "")).toThrow();
  expect(() => store.addFile("more.h")).toThrow();
  expect(() => store.renameFile("pins.h", "x.h")).toThrow();
  expect(() => store.removeFile("pins.h")).toThrow();
  expect(store.revision()).toBe(4);
  store.setReadonly(false);
  store.removeFile("pins.h");
  expect(store.get().files.map(f => f.path)).toEqual(["Blink.ino"]);
});
