'use strict'

const crypto = require('node:crypto')
const { normalizeCategoryKey, ensureCategoriesFromItems, ensureLocationsFromItems } = require('../data-utils')

// Keep old phone keys readable. Only supplied fields overwrite a matching ID.
const aliases = {
  item_no:'itemNo', min_quantity:'minQuantity', expiry_date:'expiryDate',
  created_at:'createdAt', updated_at:'updatedAt', consume_rate:'consumeRate',
  consume_unit:'consumeUnit', consume_start_at:'consumeStartAt',
  photo_meta:'photoMeta', sort_order:'sortOrder'
}
const defaults = {
  name:'', item_no:'', room:'', position:'', location:'', quantity:0, min_quantity:0,
  photo:'', category:'', expiry_date:0, notes:'', consume_rate:0, consume_unit:'day',
  consume_start_at:0, photo_meta:'', tags:'[]', sort_order:0, created_at:0, updated_at:0
}
const fields = Object.keys(defaults)
const dates = new Set(['expiry_date','consume_start_at','created_at','updated_at'])

function exportItem(row) {
  const result = {id:row.id}
  for (const key of fields) {
    const value = row[key] ?? defaults[key]
    result[aliases[key] || key] = (key === 'created_at' || key === 'updated_at') && value
      ? new Date(value).toISOString() : value
  }
  return result
}
function parseInventory(text) {
  let parsed
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { throw Error('无法读取 JSON，未修改库存。') }
  const items = Array.isArray(parsed) ? parsed : parsed?.items
  if (!Array.isArray(items) || !items.length) throw Error('找不到有效的物品列表，未修改库存。')
  const seen = new Set()
  return items.map((item, index) => {
    const invalid = field => { throw Error('第 ' + (index+1) + ' 项的' + field + '无效，未修改库存。') }
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid('格式')
    if (typeof item.name !== 'string' || !item.name.trim()) invalid('名称')
    if (item.id != null && !['string','number'].includes(typeof item.id)) invalid('标识')
    const id = String(item.id ?? crypto.randomUUID()).trim()
    if (!id || seen.has(id)) invalid('标识或重复标识')
    seen.add(id)
    const row = {id}
    for (const key of fields) {
      const alt = aliases[key]
      if (!Object.hasOwn(item,key) && !(alt && Object.hasOwn(item,alt))) continue
      let value = item[key] ?? (alt && item[alt]) ?? defaults[key]
      if (typeof defaults[key] === 'number') {
        if (typeof value !== 'number' && typeof value !== 'string') invalid(key)
        if (dates.has(key) && typeof value === 'string' && value && !/^\d+$/.test(value)) {
          value = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value+'T00:00:00' : value)
        } else value = Number(value)
        if (!Number.isFinite(value) || (dates.has(key) && !Number.isFinite(+new Date(value)))) invalid(key)
        if (['quantity','min_quantity','consume_rate'].includes(key) && value < 0) invalid(key)
      } else if (key === 'tags' && Array.isArray(value)) value = JSON.stringify(value)
      else if (key === 'photo_meta' && typeof value === 'object') value = JSON.stringify(value)
      else if (typeof value === 'number' && key === 'item_no') value = String(value)
      else if (typeof value !== 'string') invalid(key)
      row[key] = value
    }
    return row
  })
}

function importInventory(db, rows, mode, backup) {
  if (!['merge','replace'].includes(mode) || !rows.length) throw Error('未选择导入方式或物品列表为空')
  if (!backup()) throw Error('导入前备份失败，已停止。请检查存储空间和目录权限。')
  return db.transaction(() => {
    const replace = mode === 'replace'
    const now = Date.now()
    if (replace) db.prepare('DELETE FROM items').run()
    const find = db.prepare('SELECT * FROM items WHERE id=?')
    const columns = ['id', ...fields]
    const write = db.prepare('INSERT INTO items ('+columns.join(',')+') VALUES ('+
      columns.map(k=>'@'+k).join(',')+') ON CONFLICT(id) DO UPDATE SET '+
      fields.map(k=>k+'=excluded.'+k).join(','))
    ensureCategoriesFromItems(db,rows)
    const categories = db.prepare('SELECT * FROM categories').all()
    let updated = 0
    const imported = rows.map(input => {
      const existing = replace ? null : find.get(input.id)
      if (existing) updated++
      const row = {...defaults, created_at:now, ...existing, updated_at:now, ...input}
      if (input.category != null) row.category = normalizeCategoryKey(row.category,categories)
      write.run(row)
      return row
    })
    ensureLocationsFromItems(db,imported)
    return {imported:rows.length,mode,updated,inserted:rows.length-updated}
  }).immediate()
}
module.exports = {exportItem,parseInventory,importInventory}
