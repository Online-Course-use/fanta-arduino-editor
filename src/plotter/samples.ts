export const pointLimits = [50, 100, 250, 500, 1000] as const;
const maxSeries = 16;
const maxLine = 4096;
const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export type Samples = [number[], ...(number | null)[][]];
export interface Trace { key: string; name?: string; position: number }

export function createSamples() {
  let capacity: number = pointLimits[0];
  let ring: number[][] = [];
  let next = 0;
  let count = 0;
  const traces: Trace[] = [];
  const indices = new Map<string, number>();
  let fragment = "";
  let dropping = false;
  let paused = false;

  function record(line: string) {
    const tokens = line.replace(/:[ \t]+/g, ":").split(/[,\s]+/).filter(Boolean);
    if (!tokens.length) return false;
    const fields = [];
    const keys = new Set<string>();
    for (const [position, token] of tokens.entries()) {
      const colon = token.indexOf(":");
      const name = colon < 0 ? undefined : token.slice(0, colon);
      const numeric = token.slice(colon + 1);
      const value = Number(numeric);
      if (name === "" || (name && name.length > 80) || !numberToken.test(numeric) || !Number.isFinite(value)) return false;
      const key = name === undefined ? "#" + position : ":" + name;
      if (keys.has(key)) return false;
      keys.add(key);
      fields.push({ key, name, position, value });
    }
    const row: number[] = [];
    for (const { key, name, position, value } of fields) {
      let index = indices.get(key);
      if (index === undefined) {
        if (traces.length === maxSeries) continue;
        index = traces.length;
        indices.set(key, index);
        traces.push({ key, name, position });
      }
      row[index] = value;
    }
    if (!row.length) return false;
    ring[next++ % capacity] = row;
    count = Math.min(count + 1, capacity);
    return true;
  }

  function append(chunk: string) {
    let changed = false;
    let start = 0;
    for (let end = 0; end <= chunk.length; end++) {
      const boundary = end < chunk.length;
      if (boundary && chunk[end] !== "\r" && chunk[end] !== "\n") continue;
      if (!dropping && end > start) {
        dropping = paused || fragment.length + end - start > maxLine;
        fragment = dropping ? "" : fragment + chunk.slice(start, end);
      }
      if (boundary) {
        if (!dropping && fragment && record(fragment)) changed = true;
        fragment = "";
        dropping = false;
      }
      start = end + 1;
    }
    return changed;
  }

  return {
    traces, append,
    get capacity() { return capacity; },
    get paused() { return paused; },
    setPaused(value: boolean) {
      if (value && fragment) { fragment = ""; dropping = true; }
      paused = value;
    },
    // A reopened port starts a new input stream; never splice readings across sessions.
    resetInput(midLine = false) { fragment = ""; dropping = midLine; },
    clear() {
      if (fragment) dropping = true;
      fragment = "";
      ring = [];
      count = next = traces.length = 0;
      indices.clear();
    },
    setCapacity(value: number) {
      if (!pointLimits.some(n => n === value) || capacity === value) return;
      const resized: number[][] = [];
      count = Math.min(count, value);
      for (let i = next - count; i < next; i++) resized[i % value] = ring[i % capacity];
      capacity = value;
      ring = resized;
    },
    snapshot(): Samples {
      const data: Samples = [[], ...traces.map((): (number | null)[] => [])];
      for (let i = next - count; i < next; i++) {
        data[0].push(i + 1);
        const row = ring[i % capacity];
        for (let col = 0; col < traces.length; col++) data[col + 1].push(row[col] ?? null);
      }
      return data;
    },
  };
}
