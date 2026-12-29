// Render the two vector sizes using the project's own Electron. Run at build time only.
const {app,BrowserWindow}=require('electron')
const fs=require('node:fs')
const path=require('node:path')
const dir=path.resolve(__dirname,'../build')
const iconFile=name=>path.join(dir,name)
app.setPath('userData',fs.mkdtempSync(path.join(app.getPath('temp'),'fi-icons-')))
app.whenReady().then(async ()=>{
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true}})
  await win.loadURL('data:text/html,<html></html>')
  const sizes=[16,20,24,32,40,48,64,128,256]
  const head=Buffer.alloc(6+16*sizes.length),frames=[]
  head.writeUInt16LE(1,2)
  head.writeUInt16LE(sizes.length,4)
  let offset=head.length
  for (const size of [...sizes,512]) {
    const vector=fs.readFileSync(iconFile(size<=24?'tray.svg':'logo.svg'),'base64')
    const encoded=await win.webContents.executeJavaScript(`(async()=>{
      const image=new Image()
      image.src='data:image/svg+xml;base64,${vector}'
      await image.decode()
      const c=document.createElement('canvas')
      c.width=c.height=${size}
      c.getContext('2d').drawImage(image,0,0,${size},${size})
      return c.toDataURL('image/png').split(',')[1]
    })()`)
    const png=Buffer.from(encoded,'base64')
    if(size===16)fs.writeFileSync(iconFile('tray-icon-16.png'),png)
    if(size===512){fs.writeFileSync(iconFile('icon.png'),png);break}
    const entry=6+frames.length*16
    head[entry]=head[entry+1]=size&255
    head.writeUInt16LE(1,entry+4)
    head.writeUInt16LE(32,entry+6)
    head.writeUInt32LE(png.length,entry+8)
    head.writeUInt32LE(offset,entry+12)
    offset+=png.length
    frames.push(png)
  }
  fs.writeFileSync(iconFile('icon.ico'),Buffer.concat([head,...frames]))
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
