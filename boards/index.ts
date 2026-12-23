import unoR3 from "./uno-r3.json" with { type: "json" };
import leonardo from "./leonardo.json" with { type: "json" };
import nano from "./nano.json" with { type: "json" };

type UsbId = readonly [vendorId: string, productId: string];

export interface BoardConfig {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly fqbn: string;
  readonly chip: string;
  readonly image: string;
  readonly uploader: string;
  readonly uploadOptions: {
    readonly baud: number;
    /** Tried in order when the bootloader does not answer at `baud`. */
    readonly fallbackBauds?: readonly number[];
    readonly pageSize: number;
    readonly maxBytes: number;
    readonly signature: string;
  };
  readonly usb: readonly UsbId[];
  readonly bootloaderUsb?: readonly UsbId[];
  readonly monitorBaud: number;
  readonly verified: boolean;
}

const usbIds = (ids: string[][]): UsbId[] => ids.map(([vendorId, productId]) => [vendorId, productId]);

const boards: readonly BoardConfig[] = Object.freeze([
  { ...unoR3, usb: usbIds(unoR3.usb) },
  { ...leonardo, usb: usbIds(leonardo.usb), bootloaderUsb: usbIds(leonardo.bootloaderUsb) },
  { ...nano, usb: usbIds(nano.usb) },
]);
const verifiedBoards: readonly BoardConfig[] = Object.freeze(boards.filter(board => board.verified));

/** The boards people can choose. Unverified ones stay hidden until tested on hardware. */
export function listBoards(): readonly BoardConfig[] {
  return verifiedBoards;
}

/** Finds any registered board; callers must check `verified` before accepting it. */
export function getBoard(boardId: string): BoardConfig | undefined {
  return boards.find(board => board.id === boardId);
}

export function profileForBoard(names: readonly string[], board: BoardConfig): string | undefined {
  // The editor historically wrote "uno" for board ID "uno-r3".
  return [board.id, board.fqbn.split(":")[2]].find(name => names.includes(name));
}
