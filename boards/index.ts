import unoR3 from "./uno-r3.json" with { type: "json" };

export interface BoardConfig {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly fqbn: string;
  readonly image: string;
  readonly uploader: string;
  readonly uploadOptions: {
    readonly baud: number;
    readonly pageSize: number;
    readonly maxBytes: number;
    readonly signature: string;
  };
  readonly usb: readonly (readonly [vendorId: string, productId: string])[];
  readonly monitorBaud: number;
  readonly verified: boolean;
}

const unoR3Board: BoardConfig = {
  ...unoR3,
  usb: unoR3.usb.map(([vendorId, productId]) => [vendorId, productId]),
};

const boards = new Map<string, BoardConfig>([[unoR3Board.id, unoR3Board]]);

export function getBoard(boardId: string): BoardConfig | undefined {
  return boards.get(boardId);
}
