import zhTW from "./zh-TW.js";
import en from "./en.js";

export type Locale = "zh-TW" | "en";
export type MessageKey = keyof typeof zhTW;
const messages: Record<Locale, Record<MessageKey, string>> = { "zh-TW": zhTW, en };
const listeners = new Set<(value: Locale) => void>();
let current: Locale = "zh-TW";

export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  return messages[current][key].replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : token);
}

export const messageAt = (language: Locale, key: MessageKey): string => messages[language][key];
export const locale = () => current;
export function isMessageKey(key: unknown): key is MessageKey {
  return typeof key === "string" && Object.hasOwn(zhTW, key);
}

export function setLocale(value: Locale) {
  if (value === current) return;
  current = value;
  for (const listener of listeners) listener(value);
}

export function onLocaleChange(listener: (value: Locale) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
