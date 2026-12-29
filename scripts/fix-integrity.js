'use strict'

// The checkout may inherit a Low integrity label. Marking only the EXEs
// leaves Chromium's GPU libraries at Low and can cause STATUS_ACCESS_DENIED.
// Apply an inheritable label only to this build's unpacked directory.

const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const output = process.argv[2] || require('../package.json').build.directories.output
if (!/^release-[\w.-]+$/.test(output)) throw new Error('Expected a project release directory name')
const releaseDir = path.join(root, output)
const unpacked = path.join(releaseDir, 'win-unpacked')
const targets = []

function walk(dir) {
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Unexpected release link: ' + dir)
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) throw new Error('Unexpected release link: ' + p)
    if (entry.isDirectory()) walk(p)
    else if (/\.(exe|dll|node)$/i.test(entry.name)) targets.push(p)
  }
}

if (fs.existsSync(releaseDir)) {
  if (fs.lstatSync(releaseDir).isSymbolicLink()) throw new Error('Unexpected release link')
  if (fs.existsSync(unpacked)) walk(unpacked)
  for (const entry of fs.readdirSync(releaseDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.exe$/i.test(entry.name)) targets.push(path.join(releaseDir, entry.name))
  }
}

if (!targets.length) throw new Error('未找到 Windows 构建产物')

function setLabel(file, label) {
  execFileSync('icacls.exe', [file, '/setintegritylevel', label], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit']
  })
}
if (fs.existsSync(unpacked)) setLabel(unpacked, '(OI)(CI)M')
// Files copied with an explicit label do not inherit from their parent.
for (const file of targets) setLabel(file, 'M')
console.log(`[integrity] 已处理 ${output} 中的 ${targets.length} 个程序和原生依赖`)
