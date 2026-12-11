export const uploadMessages = {
  artifactMismatch: "編譯產物與目前選取的開發板不符。請重新驗證草稿。",
  bootTitle: "選擇 Leonardo 上傳連接埠",
  chooseBoot: "選擇 Leonardo bootloader",
  bootPrompt: (ids: string) => `第一次在這台電腦上傳 Leonardo：請按下方按鈕，選擇「Leonardo bootloader」（USB ${ids}）。`,
  countdown: (seconds: number) => `剩餘 ${seconds} 秒`,
  bootTimeout: "沒有連上 Leonardo 的上傳模式。請再按一次上傳；若仍失敗，在按上傳後立刻連按兩下板子上的 RESET 鍵。",
  programPort: "請選擇 Leonardo 的程式連接埠，上傳時會另行選擇 bootloader。",
  reselect: "找不到回來的程式連接埠。請重新選擇連接埠。",
  retryUpload: "上傳失敗，請再按一次上傳。若找不到板子，請確認 USB 連線並重新選擇連接埠。",
  waitingForApplication: "等待板子回到程式模式",
  boardSwitched: (name: string) => `已依連接的板子切換為 ${name}`,
} as const;
