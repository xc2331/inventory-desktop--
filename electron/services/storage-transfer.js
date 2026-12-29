'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const Database = require('better-sqlite3')

// A single SQLite read snapshot includes committed WAL pages. Do not copy
// database, WAL and SHM independently while another process can write.
function snapshot(db, file) {
  if (fs.existsSync(file)) throw Error('快照已存在')
  db.prepare('VACUUM INTO ?').run(file)
  const check = new Database(file, { fileMustExist:true, readonly:true })
  try {
    if (check.pragma('quick_check',{simple:true}) !== 'ok') throw Error('数据库快照校验失败')
  } finally { check.close() }
}

const contents = ['inventory.db', 'inventory.db-wal', 'inventory.db-shm', 'inventory.db-journal', 'photos', 'floor-plans.json']
function existing(target) {
  return contents.filter(name => fs.existsSync(path.join(target,name)))
}
function validateTarget(source,target,reset) {
  if (!path.isAbsolute(target)) throw Error('请选择完整的本地目录')
  fs.mkdirSync(target,{recursive:true})
  const from = fs.realpathSync.native(source), to = fs.realpathSync.native(target)
  if (!path.relative(from,to)) return false
  const photoDir = path.relative(path.join(from,'photos'),to)
  if (!photoDir || (!path.isAbsolute(photoDir) && !photoDir.startsWith('..'+path.sep) && photoDir !== '..')) {
    throw Error('不能将资料库放在原照片目录内')
  }
  const sourceRelative = path.relative(path.join(to,'photos'),from)
  if (!sourceRelative || (!path.isAbsolute(sourceRelative) && !sourceRelative.startsWith('..'+path.sep) && sourceRelative !== '..')) {
    throw Error('目标照片目录包含原资料库，请改用其他位置')
  }
  if (!reset && existing(to).length) throw Error('目标已有数据库、照片或地图，请选择一个空目录。原数据未变动。')
  return true
}

// Only application-owned names are moved. Preserve the previous default
// library as a separate folder when the user explicitly chooses to return.
function stageTransfer(db,source,target,reset) {
  const staging = fs.mkdtempSync(path.join(target,'.inventory-stage-'))
  const previous = path.join(target,'原资料库-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomUUID().slice(0,6))
  const published = [], archived = []
  function rollback() {
    // Remove only sidecars of our new, already-closed copy before restoring a previous library.
    if (published.includes('inventory.db')) {
      for (const name of ['inventory.db-wal','inventory.db-shm','inventory.db-journal']) {
        if (!published.includes(name) && fs.existsSync(path.join(target,name))) {
          fs.renameSync(path.join(target,name),path.join(staging,name))
        }
      }
    }
    for (const name of [...published].reverse()) fs.renameSync(path.join(target,name),path.join(staging,name))
    for (const name of archived) fs.renameSync(path.join(previous,name),path.join(target,name))
    if (archived.length) fs.rmdirSync(previous)
    fs.rmSync(staging,{recursive:true,force:true})
  }
  try {
    snapshot(db,path.join(staging,'inventory.db'))
    for (const name of ['photos','floor-plans.json']) {
      const src = path.join(source,name)
      if (fs.existsSync(src)) fs.cpSync(src,path.join(staging,name),{
        recursive:true,force:false,errorOnExist:true,
        filter(file) {
          if (fs.lstatSync(file).isSymbolicLink()) throw Error('资料中有链接，请先检查照片及地图目录')
          return true
        }
      })
    }
    const occupied = existing(target)
    if (occupied.length) {
      if (!reset) throw Error('目标目录已有资料，迁移已取消')
      fs.mkdirSync(previous)
      for (const name of occupied) {
        fs.renameSync(path.join(target,name),path.join(previous,name))
        archived.push(name)
      }
    }
    for (const name of fs.readdirSync(staging)) {
      if (fs.existsSync(path.join(target,name))) throw Error('目标文件已被占用')
      fs.renameSync(path.join(staging,name),path.join(target,name))
      published.push(name)
    }
    return {
      previous:archived.length ? previous : null,
      rollback,
      commit() { try {fs.rmdirSync(staging)} catch {} }
    }
  } catch (e) { rollback(); throw e }
}

module.exports = {snapshot,existing,validateTarget,stageTransfer}
