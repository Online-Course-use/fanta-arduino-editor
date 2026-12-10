export interface SketchFile { path: string; content: string }   // 單層檔名，規則同 shared/sketch-rules.ts
export interface Sketch { name: string; files: SketchFile[] }    // 必含 <name>.ino；sketch.yaml 選填

export type ReplaceReason = "new" | "open" | "example" | "load";  // load = 平台 LOAD_PROJECT

export interface SketchStore {
  get(): Sketch;
  revision(): number;                        // 每次內容變動 +1
  subscribe(listener: (s: Sketch) => void): () => void;
  setContent(path: string, content: string): void;
  updateFiles(files: SketchFile[]): void;    // 驗證整批異動，一次通知（例如 YAML 與主程式）。
  addFile(path: string): void;               // 檢查規則，失敗丟 SketchError（含 code、中英訊息鍵）
  renameFile(from: string, to: string): void; // 主檔改名＝草稿改名
  removeFile(path: string): void;            // 不可刪主檔
  replace(next: Sketch, reason: ReplaceReason): void; // new/open/example 存一份「取代前」可復原；load 不存
  canUndoReplace(): boolean;
  undoReplace(): void;
  readonly(): boolean;
  setReadonly(value: boolean): void;          // 唯讀時 set/add/rename/remove 一律拒絕。setReadonly 值改變時通知訂閱者。
}
