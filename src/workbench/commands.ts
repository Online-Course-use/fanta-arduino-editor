import type { MessageKey } from "../i18n/index.js";

export type Command = Extract<MessageKey, `cmd.${string}`> extends `cmd.${infer Name}`
  ? Exclude<Name, "unavailable"> : never;
export type Callbacks = Partial<Record<Command, () => void | Promise<void>>>;
export const menus = [
  ["menu.file", ["new", "open", "examples", "save", "download", "export", "settings"]],
  ["menu.edit", ["undo", "redo", "restore", "find", "replace", "comment"]],
  ["menu.sketch", ["verify", "upload", "export"]],
  ["menu.tools", ["format", "selectBoard", "choosePort", "monitor", "plotter"]],
  ["menu.help", ["about"]],
] as const satisfies ReadonlyArray<readonly [MessageKey, readonly Command[]]>;

export const shortcuts: Partial<Record<Command, string>> = {
  // Chrome and Edge keep Ctrl+N and Ctrl+T for themselves, so a page never receives them.
  format: "Shift+Alt+F",
  open: "Ctrl+O", save: "Ctrl+S", verify: "Ctrl+R", upload: "Ctrl+U",
  monitor: "Ctrl+Shift+M", settings: "Ctrl+,", undo: "Ctrl+Z", redo: "Ctrl+Shift+Z",
  find: "Ctrl+F", replace: "Ctrl+H", comment: "Ctrl+/",
};

type KeyEvent = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "key"> & { code?: string };
export function shortcutCommand(event: KeyEvent): Command | undefined {
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
    (event.key.toUpperCase() === "F" || event.code === "KeyF")) return "format";
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return;
  const chord = "Ctrl+" + (event.shiftKey ? "Shift+" : "") + event.key.toUpperCase();
  if (chord === "Ctrl+Y") return "redo";
  return (Object.entries(shortcuts) as [Command, string][]).find(([, combo]) => combo === chord)?.[0];
}
export function enabled(command: Command, locked: boolean, canRestore: boolean) {
  if (command === "restore" && !canRestore) return false;
  return !(locked && ["new", "open", "examples", "save", "restore", "undo", "redo", "replace", "comment", "format"].includes(command));
}
