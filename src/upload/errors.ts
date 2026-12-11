import { uploadMessages } from "./messages.js";

const messages = {
  BOOTLOADER_TIMEOUT: uploadMessages.bootTimeout,
  BOARD_NOT_FOUND: "找不到板子。請檢查 USB 線是否能傳輸資料，以及是否已安裝驅動程式。使用 CH340 的板子請檢查 CH340 驅動程式。",
  PORT_IN_USE: "序列埠被佔用，請關閉桌面版 Arduino IDE 或其他使用序列埠的分頁。",
  CHIP_MISMATCH: "偵測到的晶片與所選板子不符。",
  UPLOAD_INTERRUPTED: "上傳中斷。請重新插上板子，再按上傳。",
  VERIFY_FAILED: "讀回比對失敗，請再按上傳。",
  BAD_HEX: "上傳產物的 Intel HEX 格式不正確。",
  TOO_LARGE: "上傳產物超過所選板子的容量。",
  INVALID_ARTIFACT: "找不到唯一可上傳的 .ino.hex 產物。",
  UNSUPPORTED_UPLOADER: "所選板子目前不支援上傳。",
} as const;

export type UploadErrorCode = keyof typeof messages;

export class UploadError extends Error {
  constructor(readonly code: UploadErrorCode, message: string = messages[code]) {
    super(message);
    this.name = "UploadError";
  }
}
