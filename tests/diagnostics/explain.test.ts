import { expect, it } from "vitest";
import { explain } from "../../src/diagnostics/index.js";

const diagnostic = { file: "Blink.ino", line: 2, column: 1, severity: "error" } as const;
it.each([
  ["expected ';' before '}' token", "缺少分號", "Missing semicolon"],
  ["expected ‘;’ before ‘}’ token", "缺少分號", "Missing semicolon"],
  ["‘serial’ was not declared in this scope", "Serial 名稱拼寫", "Serial spelling"],
  ["undefined reference to ‘loop’", "缺少 setup 或 loop", "Missing setup or loop"],
  ["expected ‘)’ before ‘;’ token", "缺少右小括號", "Missing closing parenthesis"],
  ["'serial' was not declared in this scope", "Serial 名稱拼寫", "Serial spelling"],
  ["'high' was not declared in this scope", "腳位常數拼寫", "Pin constant spelling"],
  ["'digitalwrite' was not declared in this scope", "函式名稱拼寫", "Function spelling"],
  ["'led' was not declared in this scope", "名稱尚未宣告", "Undeclared name"],
  ["undefined reference to 'loop'", "缺少 setup 或 loop", "Missing setup or loop"],
  ["undefined reference to 'Display::show(int)'", "找不到函式實作", "Missing definition"],
  ["expected '}' at end of input", "缺少右大括號", "Missing closing brace"],
  ["expected ')' before ';' token", "缺少右小括號", "Missing closing parenthesis"],
  ["expected ']' before ';' token", "缺少右中括號", "Missing closing bracket"],
  ["missing terminating \" character", "引號未成對", "Unclosed quote"],
  ["M0FixtureMissingHeader.h: No such file or directory", "找不到檔案", "File not found"],
  ["conversion from 'int' to non-scalar type 'Label' requested", "資料型別不符", "Type mismatch"],
  ["too few arguments to function 'void digitalWrite(uint8_t, uint8_t)'", "參數數量不符", "Argument count mismatch"],
  ["no matching function for call to 'Print::print()'", "找不到相符的呼叫方式", "No matching overload"],
  ["redefinition of 'void setup()'", "重複定義", "Duplicate definition"],
  ["text section exceeds available space in board", "程式空間不足", "Program storage full"],
  ["data section exceeds available space in board", "記憶體不足", "RAM limit exceeded"],
  ["'class HardwareSerial' has no member named 'Println'", "找不到物件成員", "Unknown member"],
  ["'else' without a previous 'if'", "else 找不到對應的 if", "Unmatched else"],
  ["'Servo' does not name a type", "找不到型別名稱", "Unknown type"],
])("explains %s in both languages", (message, zh, en) => {
  for (const [language, title] of [["zh-TW", zh], ["en", en]] as const) {
    expect(explain({ ...diagnostic, message }, language)).toEqual({ title, hint: expect.stringMatching(/\S/) });
  }
});
it.each([
  "unrecognized diagnostic",
  "expected ',' or ';' before '{' token",
  "expected primary-expression before ')' token",
])("leaves ambiguous or unknown diagnostics unexplained: %s", message => {
  for (const language of ["zh-TW", "en"] as const) {
    expect(explain({ ...diagnostic, message }, language)).toBeNull();
  }
});
