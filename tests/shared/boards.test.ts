import { afterEach, expect, it, vi } from "vitest";
import { getBoard, listBoards } from "../../boards/index.js";
import { matchesBoard } from "../../src/serial/boards.js";
import type { SerialPort } from "../../src/serial/types.js";

afterEach(() => { vi.doUnmock("../../boards/nano.json"); vi.resetModules(); });

it("looks up the Arduino Uno R3 configuration from section 5.6", () => {
  expect(getBoard("uno-r3")).toEqual({
    id: "uno-r3",
    name: "Arduino Uno R3",
    platform: "arduino:avr",
    fqbn: "arduino:avr:uno",
    chip: "atmega328p",
    image: "arduino-avr",
    uploader: "stk500v1",
    uploadOptions: { baud: 115200, pageSize: 128, maxBytes: 32256, signature: "1e950f" },
    usb: [["2341", "0043"], ["2341", "0001"], ["2A03", "0043"], ["2341", "0243"], ["2341", "006A"]],
    monitorBaud: 9600,
    verified: true,
  });
});

it("lists Leonardo with distinct runtime and bootloader USB identities", () => {
  const board = getBoard("leonardo")!;
  expect(listBoards()).toEqual([getBoard("uno-r3"), board]);
  expect(board).toEqual({
    id: "leonardo", name: "Arduino Leonardo", platform: "arduino:avr", fqbn: "arduino:avr:leonardo",
    chip: "atmega32u4", image: "arduino-avr", uploader: "avr109",
    uploadOptions: { baud: 57600, pageSize: 128, maxBytes: 28672, signature: "1e9587" },
    usb: [["2341", "8036"], ["2A03", "8036"]], bootloaderUsb: [["2341", "0036"], ["2A03", "0036"]],
    monitorBaud: 9600, verified: true,
  });
  for (const usbVendorId of [0x2341, 0x2a03]) {
    const port = (usbProductId: number) => ({ getInfo: () => ({ usbVendorId, usbProductId }) } as SerialPort);
    expect(matchesBoard(port(0x8036), board)).toBe(true);
    expect(matchesBoard(port(0x0036), board)).toBe(false);
  }
});

it("registers the Nano without USB identities", () => {
  const nano = getBoard("nano")!;
  expect(nano).toEqual({
    id: "nano", name: "Arduino Nano", platform: "arduino:avr", fqbn: "arduino:avr:nano",
    chip: "atmega328p", image: "arduino-avr", uploader: "stk500v1",
    uploadOptions: { baud: 115200, fallbackBauds: [57600], pageSize: 128, maxBytes: 30720, signature: "1e950f" },
    usb: [], monitorBaud: 9600, verified: false,
  });
  for (const [usbVendorId, usbProductId] of [[0x1a86, 0x7523], [0x0403, 0x6001]]) {
    const port = { getInfo: () => ({ usbVendorId, usbProductId }) } as SerialPort;
    for (const id of ["uno-r3", "leonardo", "nano"]) expect(matchesBoard(port, getBoard(id)!)).toBe(false);
  }
});

it.each([
  { verified: false, listed: ["uno-r3", "leonardo"] },
  { verified: true, listed: ["uno-r3", "leonardo", "nano"] },
])("lists a registered board only once its data says it is verified ($verified)", async ({ verified, listed }) => {
  vi.resetModules();
  vi.doMock("../../boards/nano.json", async original => {
    const { default: data } = await original<{ default: object }>();
    return { default: { ...data, verified } };
  });
  const boards = await import("../../boards/index.js");
  expect(boards.listBoards().map(board => board.id)).toEqual(listed);
  expect(boards.getBoard("nano")).toMatchObject({ id: "nano", verified });
});

it.each(["", "unknown", "UNO-R3", "__proto__", "constructor", "toString"])(
  "returns undefined for unknown board ID %j",
  (id) => {
    expect(getBoard(id)).toBeUndefined();
  },
);
