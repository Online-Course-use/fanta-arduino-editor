import { createSymbolIndex, type SymbolRequest } from "./symbols.js";

const lookup = createSymbolIndex();
self.onmessage = ({ data }: MessageEvent<SymbolRequest>) => {
  self.postMessage({ id: data.id, symbols: lookup(data) });
};
