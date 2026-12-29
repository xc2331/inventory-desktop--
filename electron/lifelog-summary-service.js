'use strict'

// LifeLog AI 总结服务（任务10-B）
//
// 流程：
//   generate / generateForPeriod  生成持久化草稿
//   edit                          人工编辑草稿正文
//   regenerate                    用同一份聚合数据重新生成草稿
//   confirm                       人工确认后写入 lifelog_summaries（新版本，不覆盖旧记录）
//   history / get / delete        查询与删除已确认记录
//
// 约束：
//  - 未确认草稿保存在本地数据库，并按需同步到内存；
//  - 已确认记录按周期递增 version，重新生成不会改动它们；
//  - 不修改采集器、UI；供 Electron IPC / 测试直接调用。

const crypto = require('crypto')
const { LifeLogAggregator } = require('./lifelog-aggregator')
const { LifeLogSummaryStore } = require('./lifelog-summary-store')
const {
  generateActivitySummary,
  formatSummaryText,
  normalizeNarrative,
  validateNarrativeNumbers
} = require('./lifelog-ai-summary')

const EDITABLE_FIELDS = [
  'headline',
  'mainWork',
  'projects',
  'timeDistribution',
  'uncertainties',
  'suggestions'
]

function newDraftId(now) {
  return `draft-${now}-${crypto.randomBytes(3).toString('hex')}`
}

function reviewReasonsOf(numberCheck) {
  return numberCheck.issues.map(
    (item) => `${item.field} 写了「${item.text}」，与 09-B 聚合结果不一致`
  )
}

class LifeLogSummaryService {
  /**
   * @param {object} options
   * @param {Function} [options.getDb]
   * @param {object} [options.aggregator] 09-B 聚合器（默认自动创建）
   * @param {object} [options.store] 已确认总结存储（默认自动创建）
   * @param {object} [options.settings] AI 设置
   * @param {object} [options.provider] 指定 AI 供应商
   * @param {object} [options.summaryOptions] 生成参数（超时/重试等）
   * @param {Function} [options.chat] 注入模型对话函数（测试用）
   * @param {Function} [options.now]
   * @param {object} [options.logger]
   */
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.logger = options.logger || console
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.settings = options.settings || null
    this.provider = options.provider || null
    this.summaryOptions = options.summaryOptions || {}
    this.chat = options.chat || null

    this.store =
      options.store ||
      new LifeLogSummaryStore({
        getDb: () => this._db(),
        now: this.now,
        logger: this.logger
      })
    this.aggregator =
      options.aggregator ||
      new LifeLogAggregator({
        getDb: () => this._db(),
        logger: this.logger,
        now: this.now
      })

    // 已持久化的未确认草稿在进程间按需同步。
    this._drafts = new Map()
    this._inflight = new Map()
    this._chatIds = new WeakMap()
    this._nextChatId = 0
  }

  _db() {
    return typeof this.getDb === 'function' ? this.getDb() : null
  }

  _syncDrafts() {
    const db=this._db()
    if(!db) return
    db.exec('CREATE TABLE IF NOT EXISTS lifelog_drafts (draft_id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL)')
    const rows=db.prepare('SELECT data_json FROM lifelog_drafts').all()
    this._drafts.clear()
    for(const row of rows) {
      try {const entry=JSON.parse(row.data_json);if(entry?.draftId && entry.draft && entry.report)this._drafts.set(entry.draftId,entry)} catch(e) {this.logger.warn?.('Invalid saved draft',e.message)}
    }
  }

  _saveDraft(entry) {
    const db=this._db()
    if(db) db.prepare('INSERT INTO lifelog_drafts(draft_id,data_json,updated_at) VALUES(?,?,?) ON CONFLICT(draft_id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at').run(entry.draftId,JSON.stringify(entry),entry.updatedAt)
  }

  _deleteDraft(id) {this._db()?.prepare('DELETE FROM lifelog_drafts WHERE draft_id=?').run(id)}

  init() {
    this.store.init()
    this._syncDrafts()
    return this
  }

  setSettings(settings) {
    this.settings = settings || null
    return this
  }

  setProvider(provider) {
    this.provider = provider || null
    return this
  }

  /** 按日/周/月生成聚合报告 */
  buildReport({ kind = 'day', anchor } = {}) {
    const at = Number.isFinite(anchor) ? anchor : this.now()
    if (kind === 'week') return this.aggregator.weekly(at)
    if (kind === 'month') return this.aggregator.monthly(at)
    if (kind === 'day') return this.aggregator.daily(at)
    throw new Error(`不支持的统计周期：${kind}`)
  }

  /**
   * 生成草稿（内存）。可以直接传 09-B 报告，也可以按周期现场聚合。
   */
  async generate({ report, kind = 'day', anchor, settings, provider, options = {}, chat, guardSave, draftMetadata } = {}) {
    let target = report
    if (!target) {
      try {
        target = this.buildReport({ kind, anchor })
      } catch (e) {
        return { ok: false, error: e.message || '生成聚合报告失败', attempts: 0, elapsedMs: 0 }
      }
    }

    let res
    try {
      const actualSettings = settings || this.settings
      const actualProvider = provider || this.provider
      const actualOptions = { ...this.summaryOptions, ...options }
      const actualChat = chat || this.chat
      if (actualChat && !this._chatIds.has(actualChat)) this._chatIds.set(actualChat, ++this._nextChatId)
      const selectedProvider = actualProvider || actualSettings?.aiProviders?.find(p => p.id === actualSettings.aiSelectedId) || actualSettings?.aiProviders?.[0] || null
      const key = crypto.createHash('sha256').update(JSON.stringify({ report:target, provider:selectedProvider, options:actualOptions, chatId:actualChat ? this._chatIds.get(actualChat) : 0 })).digest('hex')
      let pending = this._inflight.get(key)
      if (!pending) {
        pending = generateActivitySummary({ report:target, settings:actualSettings, provider:actualProvider, options:actualOptions, chat:actualChat })
        this._inflight.set(key, pending)
      }
      try { res = await pending }
      finally { if (this._inflight.get(key) === pending) this._inflight.delete(key) }
    } catch (e) {
      return { ok: false, error: e.message || 'AI 总结失败', attempts: 0, elapsedMs: 0 }
    }
    if (!res.ok) return res

    const draftId = newDraftId(this.now())
    const bodyText = formatSummaryText(res.draft)
    const at = this.now()
    const entry = {
      draftId,
      ...(draftMetadata ? {metadata:draftMetadata} : {}),
      draft: res.draft,
      bodyText,
      // 保留聚合输入，供重新生成使用。
      report: JSON.parse(JSON.stringify(target)),
      createdAt: at,
      updatedAt: at
    }
    const save=()=>{
      this._syncDrafts()
      if(guardSave && !guardSave(target))return false
      this._drafts.set(draftId,entry)
      this._saveDraft(entry)
      return true
    }
    const db=this._db()
    if(!(db?db.transaction(save).immediate():save()))return {ok:false,skipped:true,error:'该周期已有草稿或归档'}
    return { ...res, draftId, bodyText }
  }

  /** 便于 IPC：按 day/week/month + 时间锚点生成 */
  generateForPeriod({ kind = 'day', anchor, settings, provider, options, chat } = {}) {
    return this.generate({ kind, anchor, settings, provider, options, chat })
  }

  listDrafts() {
    this._syncDrafts()
    const drafts = [...this._drafts.values()].map((entry) => ({
      draftId: entry.draftId,
      kind: entry.draft.kind,
      label: entry.draft.label,
      needsReview: entry.draft.needsReview === true,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    }))
    return { ok: true, drafts }
  }

  getDraft(draftId) {
    this._syncDrafts()
    const entry = this._drafts.get(String(draftId))
    if (!entry) return { ok: false, error: '草稿不存在或已确认' }
    return {
      ok: true,
      draftId: entry.draftId,
      draft: entry.draft,
      bodyText: entry.bodyText,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    }
  }

  /** 从归档快照创建可编辑草稿，不修改原版本或重新读取当前统计。 */
  forkFromHistory(id) {
    this._syncDrafts()
    const row = this.store.getById(id)
    if (!row || !row.body || !row.stats) return { ok: false, error: '归档不存在或缺少快照' }
    const summary = normalizeNarrative(row.body)
    if (!summary) return { ok: false, error: '归档正文不完整' }
    const now = this.now(), draftId = newDraftId(now)
    const report = { version:1, kind:row.periodType, label:row.periodLabel, range:row.range, totals:row.stats, apps:row.stats.apps || [], projects:row.stats.projects || [], sites:row.stats.sites || null, files:row.stats.files || null, sessions:[] }
    const draft = { version:1, status:'draft', confirmed:false, needsReview:row.needsReview, reviewReasons:row.validation?.reviewReasons || [], kind:row.periodType, label:row.periodLabel, range:row.range, promptVersion:row.promptVersion, generatedAt:now, model:row.model, stats:row.stats, summary, source:{ archivedId:row.id, archivedVersion:row.version }, checks:{ statsSource:'archived snapshot', modelUsedForNarrativeOnly:true, numberConsistent:row.validation?.numberConsistent !== false, savedToDatabase:false } }
    const bodyText = formatSummaryText(draft)
    this._drafts.set(draftId, { draftId, draft, bodyText, report, createdAt:now, updatedAt:now })
    this._saveDraft(this._drafts.get(draftId))
    return { ok:true, draftId, draft, bodyText }
  }

  /**
   * 人工编辑草稿正文。只接受叙事字段（headline/mainWork/projects/timeDistribution/uncertainties/suggestions），
   * 统计快照不可改；编辑后会重新校验数字，不一致则标记待确认。
   */
  edit(draftId, patch = {}) {
    this._syncDrafts()
    const entry = this._drafts.get(String(draftId))
    if (!entry) return { ok: false, error: '草稿不存在或已确认' }
    if (!patch || typeof patch !== 'object') return { ok: false, error: '编辑内容为空' }

    const source =
      patch.summary && typeof patch.summary === 'object' ? patch.summary : patch
    if (source.workItems !== undefined && source.mainWork !== undefined) return { ok: false, error: '请分别编辑结构化工作项和正文' }
    const merged = { ...(entry.draft.summary || {}) }
    for (const key of EDITABLE_FIELDS) {
      if (source[key] !== undefined) merged[key] = source[key]
    }
    if (source.workItems !== undefined) {
      if (!Array.isArray(source.workItems)) return { ok: false, error: '工作项格式不合法' }
      if (!Array.isArray(merged.workItems)) merged.workItems = (merged.mainWork || []).map((item, index) => ({ manualId:`legacy-${index}`, theme:item.text || '活动记录', content:'', category:'其他', progress:'未知', progressStatus:'unknown', evidence:item.evidence || 'unknown', apps:[], files:[], activeMs:null, taskIds:[], evidenceRefs:[] }))
      const findKey = item => Array.isArray(item.taskIds) && item.taskIds.length ? JSON.stringify(item.taskIds.slice().sort()) : /^legacy-\d+$/.test(item.manualId || '') ? item.manualId : null
      const patches = new Map(source.workItems.map(item => [findKey(item), item]).filter(([key]) => key !== null))
      merged.workItems = merged.workItems.map((original, index) => {
        const item = patches.get(findKey(original))
        if (!item) return original
        const updated = { ...original, editedByUser:true }
        for (const field of ['theme','content','category','progress']) if (typeof item[field] === 'string') updated[field] = item[field].trim().slice(0, field === 'content' ? 350 : 200)
        if (item.progressStatus === 'completed' && item.confirmCompleted === true) {
          updated.progressStatus = 'completed'; updated.progress = '用户已确认完成'; updated.evidence = 'user_confirmed'; updated.userConfirmedAt = this.now()
          updated.evidenceRefs = [...(original.evidenceRefs || []).filter(e => e.source !== 'user_confirmation'), { source:'user_confirmation', id:`${draftId}:${index}` }]
        } else if (['ongoing','inferred','unknown'].includes(item.progressStatus)) {
          updated.progressStatus = item.progressStatus; updated.evidence = 'inferred'
          updated.evidenceRefs = (original.evidenceRefs || []).filter(e => e.source !== 'user_confirmation')
          delete updated.userConfirmedAt
        }
        return updated
      })
      merged.mainWork = merged.workItems.map(item => ({ text:`${item.theme}：${item.content}`, evidence:'inferred' }))
    }

    const summary = normalizeNarrative(merged)
    if (!summary) return { ok: false, error: '编辑后的正文不合法' }
    if (Array.isArray(summary.workItems) && source.mainWork !== undefined) {
      const prior = summary.workItems
      const used = new Set()
      summary.workItems = summary.mainWork.map((item) => {
        const candidates = prior.map((old, i) => ({ old, i })).filter(({ old, i }) => !used.has(i) && item.text.startsWith(`${old.theme}：`))
        const hit = candidates.length === 1 ? candidates[0] : candidates.find(({old}) => item.text === `${old.theme}：${old.content}`)
        const old = hit?.old
        if (!old) return { theme:'人工添加', category:'其他', content:item.text, progress:'未知', progressStatus:'unknown', project:null, apps:[], files:[], activeMs:0, taskIds:[], evidenceRefs:[], evidence:'unknown', needsReview:true, editedByUser:true }
        used.add(hit.i)
        const prefix = `${old.theme}：`
        return { ...old, content:item.text.startsWith(prefix) ? item.text.slice(prefix.length) : item.text, editedByUser:true }
      })
      const assigned = new Set(summary.workItems.flatMap(item => item.taskIds || []))
      summary.unassignedTaskIds = [...new Set([...(summary.unassignedTaskIds || []), ...prior.flatMap(item => item.taskIds || [])])].filter(id => !assigned.has(id))
    }

    const numberCheck = validateNarrativeNumbers(summary, entry.report)
    const structuredReasons = Array.isArray(summary.workItems) && summary.workItems.length ? [...(summary.validationIssues || []), '工作内容及进展需要结合证据人工核实'] : []
    entry.draft = {
      ...entry.draft,
      summary,
      edited: true,
      editedAt: this.now(),
      needsReview: !numberCheck.ok || structuredReasons.length > 0,
      reviewReasons: [...reviewReasonsOf(numberCheck), ...structuredReasons],
      checks: {
        ...(entry.draft.checks || {}),
        numberConsistent: numberCheck.ok
      }
    }
    entry.bodyText = formatSummaryText(entry.draft)
    entry.updatedAt = this.now()
    this._saveDraft(entry)

    return {
      ok: true,
      draftId: entry.draftId,
      draft: entry.draft,
      bodyText: entry.bodyText,
      warning: numberCheck.ok ? null : '编辑后的数字与聚合结果不一致，已标记待确认'
    }
  }

  /** 人工确认：写入数据库，成功后从内存移除草稿 */
  confirm(draftId, { confirmedBy = null } = {}) {
    this._syncDrafts()
    const entry = this._drafts.get(String(draftId))
    if (!entry) return { ok: false, error: '草稿不存在或已确认' }
    try {
      const save=()=>{
        if(this._db()&&!this._db().prepare('SELECT 1 FROM lifelog_drafts WHERE draft_id=?').get(String(draftId)))throw Error('草稿已被确认或删除')
        const saved=this.store.saveConfirmed({draft:entry.draft,bodyText:formatSummaryText(entry.draft,{confirmed:true}),confirmedBy})
        this._deleteDraft(String(draftId))
        return saved
      }
      const db=this._db()
      const saved=db?db.transaction(save).immediate():save()
      this._drafts.delete(String(draftId))
      return { ok: true, saved }
    } catch (e) {
      return { ok: false, error: e.message || '保存总结失败' }
    }
  }

  /** 重新生成：新草稿替换旧草稿；已确认记录完全不受影响 */
  async regenerate(draftId, { settings, provider, options = {}, chat } = {}) {
    this._syncDrafts()
    const entry = this._drafts.get(String(draftId))
    if (!entry) return { ok: false, error: '草稿不存在或已确认' }

    const res = await this.generate({
      report: entry.report,
      settings,
      provider,
      options,
      chat
    })
    if (!res.ok) return res
    this._drafts.delete(String(draftId))
    this._deleteDraft(String(draftId))
    return { ...res, replacedDraftId: entry.draftId }
  }

  history(params = {}) {
    try {
      return { ok: true, rows: params.indexOnly ? this.store.indexRows(params.periodType) : this.store.list(params) }
    } catch (e) {
      return { ok: false, error: e.message || '历史查询失败', rows: [] }
    }
  }

  get(id) {
    try {
      const row = this.store.getById(id)
      if (!row) return { ok: false, error: '未找到该总结' }
      return { ok: true, row }
    } catch (e) {
      return { ok: false, error: e.message || '查询失败' }
    }
  }

  remove(id) {
    try {
      const res = this.store.remove(id)
      if (!res.ok) return { ok: false, error: '未找到该总结' }
      return { ok: true, deleted: res.deleted }
    } catch (e) {
      return { ok: false, error: e.message || '删除失败' }
    }
  }
}

module.exports = {
  LifeLogSummaryService
}
