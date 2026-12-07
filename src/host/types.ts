import type { Sketch } from "../sketch/types.js";

export interface SaveState {
  state: "dirty" | "saving" | "saved" | "error" | "disabled";
  at?: string;
  message?: string;
}

export interface HostHandlers {
  loadProject(sketch: Sketch | null, opts: { readonly: boolean; preserveView: boolean }): void;
  snapshot(): Sketch;
  setReadonly(value: boolean): void;
  saveState(state: SaveState): void;          // { state: "dirty"|"saving"|"saved"|"error"|"disabled"; at?: string; message?: string }
  setVisible(visible: boolean): void;
}
export interface HostBridge {
  embedded: boolean;                          // false = 直接開網址（沒有父頁）
  readonly parentOriginRejected: boolean;     // 被未授權父頁嵌入時為 true，畫面顯示「請從授權的平台開啟」
  notifyChanged(): void;                      // PROJECT_CHANGED（節流由 bridge 負責）
  requestSave(): void;                        // REQUEST_SAVE
  compileToken(): Promise<{ token: string; expiresAt: number }>; // REQUEST_COMPILE_TOKEN；沒有父頁時丟錯
}
