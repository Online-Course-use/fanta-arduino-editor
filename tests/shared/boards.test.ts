import { expect, it } from "vitest";
import { getBoard } from "../../boards/index.js";

it("looks up the Arduino Uno R3 configuration from section 5.6", () => {
  expect(getBoard("uno-r3")).toEqual({
    id: "uno-r3",
    name: "Arduino Uno R3",
    platform: "arduino:avr",
    fqbn: "arduino:avr:uno",
    image: "arduino-avr",
    uploader: "stk500v1",
    uploadOptions: { baud: 115200, pageSize: 128, maxBytes: 32256, signature: "1e950f" },
    usb: [["2341", "0043"], ["2341", "0001"], ["2A03", "0043"], ["2341", "0243"], ["2341", "006A"]],
    monitorBaud: 9600,
    verified: true,
  });
});

it.each(["", "unknown", "UNO-R3", "__proto__", "constructor", "toString"])(
  "returns undefined for unknown board ID %j",
  (id) => {
    expect(getBoard(id)).toBeUndefined();
  },
);
