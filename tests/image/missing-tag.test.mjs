import { expect, it } from "vitest";
import { missingTag } from "../../.github/workflows/missing-tag.mjs";

it.each([
  ["FATA[0000] reading manifest 1.0.0: manifest unknown", true],
  ['time="test" level=fatal msg="reading manifest 1.0.0: manifest unknown"', true],
  ['level=fatal msg="reading manifest 1.0.0: name unknown"', true],
  ['level=fatal msg="reading manifest: name unknown: repository name not known to registry"', true],
  ["reading manifest: denied", false],
  ["reading manifest: unauthorized", false],
  ["reading manifest: timeout", false],
  ['level=fatal msg="denied: manifest unknown"', false],
  ["manifest unknown\nrequest timed out", false],
])("classifies registry diagnostics %s", (message, expected) => {
  expect(missingTag(message)).toBe(expected);
});
