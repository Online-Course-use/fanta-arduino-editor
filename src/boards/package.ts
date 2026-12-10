import { getBoard } from "../../boards/index.js";

export const uno = getBoard("uno-r3")!;
export const avrPackage = { name: "Arduino AVR Boards", version: "1.8.8", board: uno };
