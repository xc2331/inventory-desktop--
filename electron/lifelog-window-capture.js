'use strict'
const path = require('path')
const { BrowserWindow, desktopCapturer, nativeImage } = require('electron')

class WindowCapture {
  constructor() { this.window = null }
  async capture(windowId, valid = () => true) {
    // Zero-sized thumbnails enumerate identifiers without capturing other windows.
    let sourceTimer
    let sources
    try {
      sources = await Promise.race([
        desktopCapturer.getSources({ types:['window'], thumbnailSize:{width:0,height:0}, fetchWindowIcons:false }),
        new Promise((_, reject) => { sourceTimer = setTimeout(() => reject(new Error('窗口列表超时')), 8000) })
      ])
    } finally { clearTimeout(sourceTimer) }
    if (!valid()) return null
    const source = sources.find(s => s.id.startsWith(`window:${windowId}:`))
    if (!source) return null
    if (!this.window || this.window.isDestroyed()) {
      this.window = new BrowserWindow({ show:false, webPreferences:{ nodeIntegration:false, contextIsolation:true, sandbox:false, backgroundThrottling:false } })
      await this.window.loadFile(path.join(__dirname, '..', 'lifelog', 'vision', 'capture.html'))
    }
    if (!valid()) return null
    const window = this.window
    let timer
    let data
    try {
      data = await Promise.race([
        window.webContents.executeJavaScript(`window.captureLifeLogFrame(${JSON.stringify(source.id)})`),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('窗口截图超时')), 8000) })
      ])
    } catch (e) { if (this.window === window) this.close(); throw e }
    finally { clearTimeout(timer) }
    if (!valid() || !/^data:image\/jpeg;base64,/.test(data || '')) return null
    const image = nativeImage.createFromDataURL(data)
    return image.isEmpty() ? null : image
  }
  close() { if (this.window && !this.window.isDestroyed()) this.window.destroy(); this.window = null }
}
module.exports = { WindowCapture }
