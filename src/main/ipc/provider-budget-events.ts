import { BrowserWindow } from 'electron'
import { isFullTrustUIRenderer } from './ui'

export function notifyBudgetChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && isFullTrustUIRenderer(win.webContents)) {
      win.webContents.send('rateLimits:budgetsChanged')
    }
  }
}
