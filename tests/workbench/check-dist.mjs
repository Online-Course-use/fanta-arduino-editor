// Run after npm run build. Follow the resource URLs in the emitted HTML, CSS and ES modules.
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, resolve, relative, extname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../dist/", import.meta.url));
const pending = [resolve(root, "index.html")];
const visited = new Set();
function resource(from, specifier) {
  if (/^(data:|blob:|#)/i.test(specifier)) return;
  assert(!/^(?:[a-z][\w+.-]*:|[\\/])/i.test(specifier), `Non-local URL in ${from}: ${specifier}`);
  const path = resolve(dirname(from), decodeURIComponent(specifier.split(/[?#]/)[0]));
  const local = relative(root, path);
  assert(!local.startsWith("..") && !isAbsolute(local) && existsSync(path), `Missing asset: ${specifier}`);
  pending.push(path);
}
function scanModule(path, code) {
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) resource(path, node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const arg = node.arguments?.[0];
      const name = node.expression.getText(source);
      if (arg && ts.isStringLiteralLike(arg)) {
        // Compilation uses the same-origin runtime endpoint, not a static asset in dist.
        const runtimeEndpoint = name === "fetch" && arg.text === "/api/compile";
        if ((!runtimeEndpoint && ["import", "Worker", "SharedWorker", "importScripts", "fetch"].includes(name)) ||
          (name === "URL" && node.arguments?.[1]?.getText(source) === "import.meta.url")) resource(path, arg.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
while (pending.length) {
  const path = pending.pop();
  if (visited.has(path)) continue;
  visited.add(path);
  const ext = extname(path);
  if (![".html", ".css", ".js"].includes(ext)) continue;
  const code = readFileSync(path, "utf8");
  if (ext === ".html") {
    for (const match of code.matchAll(/<(?:script|link|img|source)\b[^>]*?\b(?:src|href)=["']([^"']+)/gi)) resource(path, match[1]);
  } else if (ext === ".css") {
    for (const match of code.matchAll(/(?:url\(\s*|@import\s+)(?:["']([^"']+)["']|([^"'\s)]+))/gi)) {
      resource(path, match[1] ?? match[2]);
    }
  } else scanModule(path, code);
}
const assets = readdirSync(resolve(root, "assets"));
assert(assets.some(name => /^editor\.worker-.*\.js$/.test(name)), "Editor worker missing");
assert(assets.some(name => /^cpp-.*\.js$/.test(name)), "C++ language chunk missing");
assert(assets.some(name => /^format-worker-.*\.js$/.test(name)), "Format worker missing");
const wasm = assets.find(name => /^clang-format-.*\.wasm$/.test(name));
assert(wasm && visited.has(resolve(root, "assets", wasm)), "Referenced clang-format WASM missing");
assert(readFileSync(resolve(root, "assets", wasm)).subarray(0, 4).equals(Buffer.from([0, 97, 115, 109])), "Invalid WASM header");
for (const name of assets) assert(visited.has(resolve(root, "assets", name)), `Unverified asset: ${name}`);
console.log(`Verified ${assets.length} local build assets, including the Monaco worker, C++ language and clang-format WASM.`);
