import type { CompileDiagnostic } from "../../shared/compile-contract.js";
import { messageAt, type Locale } from "../i18n/index.js";

const rules = [
  [/expected ['‘];['’]/, "semicolon"],
  [/['‘](?:serial|SERIAL|Serail)['’] was not declared/, "serial"],
  [/['‘](?:high|low|input|output|led_builtin|input_pullup)['’] was not declared/i, "pin"],
  [/['‘](?:digitalwrite|digitalread|pinmode|analogread|analogwrite)['’] was not declared/i, "functionName"],
  [/was not declared in this scope/, "undeclared"],
  [/undefined reference to ['‘\x60](?:setup|loop)(?:\(\))?['’]/, "entry"],
  [/undefined reference to/, "undefined"],
  [/expected ['‘]\}['’]/, "brace"],
  [/expected ['‘]\)['’]/, "parenthesis"],
  [/expected ['‘]\]['’]/, "bracket"],
  [/missing terminating/, "quote"],
  [/No such file or directory/, "header"],
  [/invalid conversion from|cannot convert|conversion from .+ to non-scalar type/, "type"],
  [/too (?:few|many) arguments to function/, "arity"],
  [/no matching function for call/, "overload"],
  [/redefinition of|multiple definition of/, "duplicate"],
  [/text section exceeds available space|region .text. overflowed/, "flash"],
  [/data section exceeds available space|region .data. overflowed/, "ram"],
  [/has no member named/, "member"],
  [/['‘]else['’] without a previous ['‘]if['’]/, "else"],
  [/does not name a type/, "typeName"],
] as const;

export function explain(diag: CompileDiagnostic, locale: Locale): { title: string; hint: string } | null {
  for (const [pattern, id] of rules) {
    if (pattern.test(diag.message)) {
      return { title: messageAt(locale, `compile.tip.${id}.title`), hint: messageAt(locale, `compile.tip.${id}.hint`) };
    }
  }
  return null;
}
