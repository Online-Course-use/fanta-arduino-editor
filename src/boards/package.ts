import { getBoard, listBoards } from "../../boards/index.js";

export const uno = getBoard("uno-r3")!;
export const avrPackage = { name: "Arduino AVR Boards", version: "1.8.8", boards: listBoards() };
