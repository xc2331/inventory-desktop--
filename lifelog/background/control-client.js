'use strict'

const crypto = require('crypto')
const net = require('net')
const path = require('path')

const MAX_MESSAGE_BYTES = 16 * 1024
const COMMANDS = new Set(['status', 'pause', 'resume', 'reload-config', 'show', 'shutdown', 'detach'])

/** Derive a stable local pipe name from the absolute data directory. */
function pipeNameForDataDir(dataDir) {
  if (typeof dataDir !== 'string' || !path.win32.isAbsolute(dataDir) || !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(dataDir)) throw new TypeError('fully qualified absolute data directory required')
  const normalized = path.win32.normalize(dataDir).replace(/\\+$/, '').toLowerCase()
  const digest = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 32)
  return `\\\\.\\pipe\\lifelog-${digest}`
}

/** One bounded request per connection. A caller can cancel waiting without retrying. */
function requestControl({pipeName, command, timeoutMs = 2000, signal, connect = net.createConnection} = {}) {
  if (typeof pipeName !== 'string' || !/^\\\\\.\\pipe\\lifelog-[a-f0-9]{32}$/i.test(pipeName)) return Promise.reject(new TypeError('invalid local LifeLog pipe'))
  if (!COMMANDS.has(command)) return Promise.reject(new TypeError('unsupported control command'))
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('control request cancelled'), {code:'ABORT_ERR'}))
  return new Promise((resolve,reject)=>{
    let socket, timer, buffer=Buffer.alloc(0), settled=false
    const finish = (error,value) => {
      if (settled) return
      settled=true; clearTimeout(timer); signal?.removeEventListener('abort',onAbort); socket?.destroy()
      if (error) reject(error); else resolve(value)
    }
    const onAbort = () => finish(Object.assign(new Error('control request cancelled'), {code:'ABORT_ERR'}))
    signal?.addEventListener('abort',onAbort,{once:true})
    timer=setTimeout(()=>finish(Object.assign(new Error('control request timed out'),{code:'ETIMEDOUT'})),Math.max(1,Number(timeoutMs)||2000))
    try { socket=connect(pipeName) } catch (error) { finish(error); return }
    socket.once('connect',()=>socket.write(JSON.stringify({version:1,command})+'\n'))
    socket.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk])
      if (buffer.length>MAX_MESSAGE_BYTES) return finish(new Error('control response exceeds limit'))
      const newline=buffer.indexOf(10)
      if (newline<0) return
      try {
        const response=JSON.parse(buffer.subarray(0,newline).toString('utf8'))
        if (!response || response.version!==1 || typeof response.ok!=='boolean') throw new Error('invalid control response')
        finish(null,response)
      } catch (error) { finish(error) }
    })
    socket.once('error',error=>finish(error))
    socket.once('end',()=>finish(new Error('control connection closed before response')))
  })
}
module.exports = { pipeNameForDataDir, requestControl, MAX_MESSAGE_BYTES }
