import { expect, it, vi } from "vitest";
import { createSettings } from "../../src/settings/index.js";
import { locale } from "../../src/i18n/index.js";

it("round-trips only preferences and synchronously applies the saved language", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const settings = createSettings(storage);
  const listener = vi.fn();
  const off = settings.subscribe(listener);
  const expected = { boardId: "leonardo", theme: "dark", language: "en", warnings: "all", fontSize: 19, panelHeight: 340, liveDiagnostics: true } as const;
  settings.update(expected);
  expect(locale()).toBe("en");
  expect(listener).toHaveBeenCalledWith(expected);
  expect(createSettings(storage).get()).toEqual(expected);
  expect(JSON.parse([...values.values()][0])).toEqual(expected);
  off();
  settings.update({ language: "zh-TW" });
  expect(listener).toHaveBeenCalledTimes(1);
});

it("recovers from corrupt, partial and inaccessible browser storage", () => {
  const broken = { getItem: () => "{", setItem: () => { throw Error("denied"); } };
  const settings = createSettings(broken);
  expect(settings.get().fontSize).toBe(14);
  settings.update({ fontSize: 18 });
  settings.update({ fontSize: NaN });
  expect(settings.get().fontSize).toBe(18);
  const partial = createSettings({ ...broken, getItem: () => '{"theme":"dark","language":"es","fontSize":0,"warnings":"loud"}' });
  expect(partial.get()).toEqual({ boardId: "uno-r3", theme: "dark", language: "zh-TW", fontSize: 14, warnings: "default", liveDiagnostics: false });
  partial.update({ boardId: "__proto__" });
  expect(partial.currentBoard().id).toBe("uno-r3");
  expect(partial.get().panelHeight).toBeUndefined();
  partial.update({ panelHeight: 250 });
  for (const invalid of [-1, 0, 1.5, Infinity, NaN]) partial.update({ panelHeight: invalid });
  expect(partial.get().panelHeight).toBe(250);
});
