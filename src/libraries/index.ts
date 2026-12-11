import imageLibraries from "./catalog.json";

export interface Library {
  name: string;
  version: string;
  header: string;
  dependencies: string[];
  boards?: readonly string[];
  description: { en: string; "zh-TW": string };
  builtin?: boolean;
}
function core(name: string, version: string, en: string, zh: string): Library {
  return { name, version, header: name + ".h", dependencies: [], builtin: true, description: { en, "zh-TW": zh } };
}

export const libraries: readonly Library[] = [
  ...imageLibraries,
  core("Wire", "1.0", "Communicate with I²C sensors and peripherals.", "透過 I²C 與感測器及周邊通訊。"),
  core("SPI", "1.0", "Exchange data with SPI peripherals.", "透過 SPI 與周邊交換資料。"),
  core("EEPROM", "2.0", "Store data across power cycles in EEPROM.", "把資料存入 EEPROM，斷電後仍可讀取。"),
  core("SoftwareSerial", "1.0", "Use digital pins as a software serial port.", "使用數位腳位建立軟體序列埠。"),
];
export const findLibrary = (name: string) => libraries.find(lib => lib.name.toLowerCase() === name.toLowerCase());
