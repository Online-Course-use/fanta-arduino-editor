import { afterEach, expect, it, vi } from "vitest";
import en from "../../src/i18n/en.js";
import zh from "../../src/i18n/zh-TW.js";
import { locale, onLocaleChange, setLocale, t } from "../../src/i18n/index.js";

afterEach(() => setLocale("zh-TW"));

it("translates every key with the same placeholders", () => {
  const tokens = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  for (const key of Object.keys(zh) as (keyof typeof zh)[]) {
    expect(en[key].trim()).not.toBe("");
    expect(tokens(en[key])).toEqual(tokens(zh[key]));
  }
});

it("switches synchronously and unsubscribes", () => {
  const listener = vi.fn();
  const off = onLocaleChange(listener);
  setLocale("en");
  expect(locale()).toBe("en");
  expect(t("status.cursor", { line: 4, column: 3 })).toBe("Ln 4, Col 3");
  setLocale("en");
  off();
  setLocale("zh-TW");
  expect(listener.mock.calls).toEqual([["en"]]);
  expect(t("cmd.download")).toBe("儲存到電腦");
});
