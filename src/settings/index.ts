import { setLocale, type Locale } from "../i18n/index.js";
import type { CompileWarnings } from "../../shared/compile-contract.js";
import { getBoard } from "../../boards/index.js";

export interface Settings {
  boardId: string;
  theme: "light" | "dark";
  fontSize: number;
  language: Locale;
  warnings: CompileWarnings;
  liveDiagnostics?: boolean;
  panelHeight?: number; // Pixels after an explicit resize; otherwise use the responsive default.
}

const defaults: Settings = { boardId: "uno-r3", theme: "light", fontSize: 14, language: "zh-TW", warnings: "default", liveDiagnostics: false };
const storageKey = "fanta-arduino-editor.settings.v1";
export const minFontSize = 10;
export const maxFontSize = 32;

function normalize(input: Partial<Settings>, previous: Settings): Settings {
  const { theme, fontSize, language, warnings, panelHeight } = input;
  return {
    boardId: typeof input.boardId === "string" && getBoard(input.boardId)?.verified ? input.boardId : previous.boardId,
    theme: theme === "dark" || theme === "light" ? theme : previous.theme,
    language: language === "en" || language === "zh-TW" ? language : previous.language,
    fontSize: typeof fontSize === "number" && Number.isInteger(fontSize) &&
      fontSize >= minFontSize && fontSize <= maxFontSize ? fontSize : previous.fontSize,
    warnings: warnings && ["none", "default", "more", "all"].includes(warnings) ? warnings : previous.warnings,
    liveDiagnostics: typeof input.liveDiagnostics === "boolean" ? input.liveDiagnostics : previous.liveDiagnostics,
    panelHeight: typeof panelHeight === "number" && Number.isSafeInteger(panelHeight) && panelHeight > 0
      ? panelHeight : previous.panelHeight,
  };
}

type SettingsStorage = Pick<Storage, "getItem" | "setItem">;
export function createSettings(storage?: SettingsStorage) {
  let value = defaults;
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(storageKey) ?? "{}");
    if (saved && typeof saved === "object") value = normalize(saved, defaults);
  } catch { /* The classroom can still use settings in memory. */ }
  setLocale(value.language);
  const listeners = new Set<(next: Readonly<Settings>) => void>();
  return {
    get: (): Readonly<Settings> => value,
    currentBoard: () => getBoard(value.boardId)!,
    update(patch: Partial<Settings>) {
      value = normalize(patch, value);
      try { storage?.setItem(storageKey, JSON.stringify(value)); } catch { /* Storage unavailable. */ }
      setLocale(value.language);
      for (const listener of listeners) listener(value);
    },
    subscribe(listener: (next: Readonly<Settings>) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type SettingsStore = ReturnType<typeof createSettings>;
