/**
 * 现场简报的共享发布记录。
 *
 * 编辑器页（desk.html）是纯 JavaScript，交接材料等 Vue 页面也会读取同一份记录，
 * 因此这里只依赖 localStorage，不依赖任何框架。
 *
 * 存储布局：
 * - `field-bulletin:state`：只放当前发布版和发布历史，写入时用版本号收敛；
 * - `field-bulletin:attempt:<id>`：每次保存尝试独占一个键，谁也不能覆盖别人的；
 * - `field-bulletin:draft:<编辑席>`：每个标签页的未发布草稿独占一个键；
 * - `field-bulletin`：仍保存最新已发布正文，兼容旧数据与只读脚本。
 *
 * 这样可以避免多个标签页同时写同一个键时“后写整份覆盖先写”的问题：
 * 一次保存的尝试和草稿不会因为另一页同时保存而消失。
 */

export const bulletinStateKey = 'field-bulletin:state'
export const legacyBulletinKey = 'field-bulletin'
export const attemptKeyPrefix = 'field-bulletin:attempt:'
export const draftKeyPrefix = 'field-bulletin:draft:'
export const defaultBulletinBody = '<p>北岭十点集合</p>'

export const attemptKey = (id: string) => `${attemptKeyPrefix}${id}`
export const draftKey = (editorId: string) => `${draftKeyPrefix}${encodeURIComponent(editorId)}`

/** storage 事件里与简报相关的键（含各标签页自己的尝试/草稿键）。 */
export function isBulletinStorageKey(key: string | null): boolean {
  if (key === null) return true
  return key === bulletinStateKey || key === legacyBulletinKey
    || key.startsWith(attemptKeyPrefix) || key.startsWith(draftKeyPrefix)
}

export type AttemptState = 'pending' | 'published' | 'conflict' | 'interrupted'

export type PublishedBulletin = {
  version: number
  body: string
  publishedAt: string
  attemptId?: string
}

export type BulletinAttempt = {
  id: string
  editorId: string
  editorLabel: string
  baseVersion: number
  body: string
  createdAt: string
  state: AttemptState
  settledAt?: string
  publishedVersion?: number
  message?: string
}

export type BulletinDraft = {
  editorId: string
  editorLabel: string
  body: string
  baseVersion: number
  updatedAt: string
}

export type BulletinStore = {
  version: 1
  published: PublishedBulletin
  history: PublishedBulletin[]
  attempts: BulletinAttempt[]
  drafts: BulletinDraft[]
}

type StoredState = { version: 1; published: PublishedBulletin; history: PublishedBulletin[] }

export type StartPublishInput = {
  editorId: string
  editorLabel: string
  body: string
  baseVersion: number
}

export type StartPublishResult = {
  state: BulletinStore
  attempt: BulletinAttempt
  conflict: boolean
}

export type CommitPublishResult = {
  state: BulletinStore
  attempt: BulletinAttempt
  ok: boolean
  conflict: boolean
}

const maxHistory = 50
const maxAttempts = 200

function now(): string {
  return new Date().toISOString()
}

function makeId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ? `${prefix}-${random}` : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function storage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    // 隐私模式等场景下访问 localStorage 可能抛错
  }
  return null
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeBulletin(value: unknown): PublishedBulletin | null {
  if (!isRecord(value)) return null
  const version = value.version
  const body = value.body
  const publishedAt = value.publishedAt
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return null
  if (typeof body !== 'string') return null
  return {
    version,
    body,
    publishedAt: typeof publishedAt === 'string' && Number.isFinite(Date.parse(publishedAt)) ? publishedAt : now(),
    attemptId: typeof value.attemptId === 'string' ? value.attemptId : undefined,
  }
}

function normalizeAttempt(value: unknown): BulletinAttempt | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.body !== 'string') return null
  const states: AttemptState[] = ['pending', 'published', 'conflict', 'interrupted']
  const state = states.includes(value.state as AttemptState) ? (value.state as AttemptState) : 'pending'
  const baseVersion = typeof value.baseVersion === 'number' && Number.isSafeInteger(value.baseVersion) ? value.baseVersion : 1
  return {
    id: value.id,
    editorId: typeof value.editorId === 'string' ? value.editorId : 'unknown',
    editorLabel: typeof value.editorLabel === 'string' ? value.editorLabel : '编辑席',
    baseVersion,
    body: value.body,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now(),
    state,
    settledAt: typeof value.settledAt === 'string' ? value.settledAt : undefined,
    publishedVersion: typeof value.publishedVersion === 'number' ? value.publishedVersion : undefined,
    message: typeof value.message === 'string' ? value.message : undefined,
  }
}

function normalizeDraft(value: unknown): BulletinDraft | null {
  if (!isRecord(value)) return null
  if (typeof value.editorId !== 'string' || typeof value.body !== 'string') return null
  return {
    editorId: value.editorId,
    editorLabel: typeof value.editorLabel === 'string' ? value.editorLabel : '编辑席',
    body: value.body,
    baseVersion: typeof value.baseVersion === 'number' && Number.isSafeInteger(value.baseVersion) ? value.baseVersion : 1,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : now(),
  }
}

function freshState(body = defaultBulletinBody, publishedAt = now()): BulletinStore {
  const published: PublishedBulletin = { version: 1, body, publishedAt }
  return { version: 1, published, history: [clone(published)], attempts: [], drafts: [] }
}

/** 两个发布版谁更“新”。版本号优先；同版本冲突时用稳定排序，保证各页结论一致。 */
function laterBulletin(left: PublishedBulletin, right: PublishedBulletin): PublishedBulletin {
  if (left.version !== right.version) return left.version > right.version ? left : right
  if (left.body === right.body) return left
  const leftKey = `${left.publishedAt}|${left.attemptId ?? ''}|${left.body}`
  const rightKey = `${right.publishedAt}|${right.attemptId ?? ''}|${right.body}`
  return leftKey <= rightKey ? left : right
}

function readStateRecord(store: Storage): StoredState | null {
  const raw = store.getItem(bulletinStateKey)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed) || parsed.version !== 1) return null
    const published = normalizeBulletin(parsed.published)
    if (!published) return null
    const history = Array.isArray(parsed.history)
      ? parsed.history.map(normalizeBulletin).filter((item): item is PublishedBulletin => item !== null)
      : []
    if (!history.some(item => item.version === published.version && item.body === published.body)) history.push(clone(published))
    return { version: 1, published, history: history.sort((a, b) => a.version - b.version).slice(-maxHistory) }
  } catch {
    return null
  }
}

function readAttempts(store: Storage): BulletinAttempt[] {
  const attempts: BulletinAttempt[] = []
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index)
    if (!key || !key.startsWith(attemptKeyPrefix)) continue
    const raw = store.getItem(key)
    if (!raw) continue
    try {
      const attempt = normalizeAttempt(JSON.parse(raw))
      if (attempt) attempts.push(attempt)
    } catch {
      // 单条尝试损坏不影响其他记录
    }
  }
  return attempts.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
}

function readDrafts(store: Storage): BulletinDraft[] {
  const drafts: BulletinDraft[] = []
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index)
    if (!key || !key.startsWith(draftKeyPrefix)) continue
    const raw = store.getItem(key)
    if (!raw) continue
    try {
      const draft = normalizeDraft(JSON.parse(raw))
      if (draft) drafts.push(draft)
    } catch {
      // 单条草稿损坏不影响其他记录
    }
  }
  return drafts
}

function readStateRecordOrLegacy(store: Storage): StoredState {
  const record = readStateRecord(store)
  if (record) return record
  // 旧数据只有 field-bulletin 一个字符串，从这里起一份初始发布记录。
  const legacy = store.getItem(legacyBulletinKey)
  const fresh = freshState(typeof legacy === 'string' && legacy.length > 0 ? legacy : defaultBulletinBody)
  return { version: 1, published: fresh.published, history: fresh.history }
}

function loadState(): BulletinStore {
  const store = storage()
  if (!store) return freshState()
  const record = readStateRecordOrLegacy(store)
  return { version: 1, published: record.published, history: record.history, attempts: readAttempts(store), drafts: readDrafts(store) }
}

/**
 * 把发布记录合并后写回。发布版取版本更高的一个，历史取并集，因此并行提交时
 * 不会退回到旧版本，也不会丢掉已经发出过的正文。
 */
function writeState(published: PublishedBulletin, history: PublishedBulletin[]): StoredState | null {
  const store = storage()
  if (!store) return null
  const current = readStateRecord(store) ?? readStateRecordOrLegacy(store)
  const winner = laterBulletin(current.published, published)
  const merged = new Map<number, PublishedBulletin>()
  for (const item of [...current.history, ...history, winner, clone(current.published), clone(published)]) {
    const existing = merged.get(item.version)
    merged.set(item.version, existing ? laterBulletin(existing, item) : item)
  }
  const mergedHistory = [...merged.values()].sort((a, b) => a.version - b.version).slice(-maxHistory)
  const record: StoredState = { version: 1, published: winner, history: mergedHistory }
  store.setItem(bulletinStateKey, JSON.stringify(record))
  store.setItem(legacyBulletinKey, winner.body)
  return record
}

/** 早期版本把尝试和草稿塞在发布记录里；读到这类旧数据时搬到各自的键上。 */
function migrateEmbeddedRecords(store: Storage): void {
  const raw = store.getItem(bulletinStateKey)
  if (!raw) return
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed)) return
    const attempts = Array.isArray(parsed.attempts) ? parsed.attempts.map(normalizeAttempt).filter((item): item is BulletinAttempt => item !== null) : []
    const drafts = Array.isArray(parsed.drafts) ? parsed.drafts.map(normalizeDraft).filter((item): item is BulletinDraft => item !== null) : []
    if (!attempts.length && !drafts.length) return
    for (const attempt of attempts) if (!store.getItem(attemptKey(attempt.id))) writeAttempt(attempt)
    for (const draft of drafts) if (!store.getItem(draftKey(draft.editorId))) writeDraft(draft)
    const published = normalizeBulletin(parsed.published)
    if (published) writeState(published, Array.isArray(parsed.history) ? parsed.history.map(normalizeBulletin).filter((item): item is PublishedBulletin => item !== null) : [])
  } catch {
    // 旧记录损坏时保持原样，交给读取流程自行兜底
  }
}

/**
 * 并行提交时两个标签页可能都以为自己发出了同一版本。以发布记录为准做一次校正：
 * 声称已发布、但正文并没有进入该版本的尝试，改记为冲突，这样所有页面看到的
 * “同一次发布”只有一个正文。
 */
function settlePublishedAttempts(state: BulletinStore): void {
  for (const attempt of state.attempts) {
    if (attempt.state !== 'published') continue
    const published = state.history.find(item => item.version === attempt.publishedVersion)
    if (published && published.body === attempt.body) continue
    attempt.state = 'conflict'
    attempt.publishedVersion = undefined
    attempt.message = published
      ? `同一时刻另一版已作为第 ${published.version} 版发出，本次正文未发布。`
      : '这次发布没有进入发布记录，正文未发布。'
    writeAttempt(attempt)
  }
}

export function readBulletinState(): BulletinStore {
  const store = storage()
  if (store) migrateEmbeddedRecords(store)
  const state = loadState()
  settlePublishedAttempts(state)
  // 首次访问时把发布记录补齐。
  if (store && !store.getItem(bulletinStateKey)) {
    writeState(state.published, state.history)
    if (!store.getItem(legacyBulletinKey)) store.setItem(legacyBulletinKey, state.published.body)
  }
  return state
}

/** 读取但不初始化，供交接材料等只读页面避免顺手写入新键。 */
export function peekBulletinState(): BulletinStore | null {
  const store = storage()
  if (!store) return null
  const record = readStateRecord(store)
  const hasAnything = record !== null || store.getItem(legacyBulletinKey) !== null
  if (!hasAnything && !readAttempts(store).length && !readDrafts(store).length) return null
  return loadState()
}

function writeAttempt(attempt: BulletinAttempt): void {
  const store = storage()
  if (!store) return
  store.setItem(attemptKey(attempt.id), JSON.stringify(attempt))
}

function readAttempt(id: string): BulletinAttempt | null {
  const store = storage()
  if (!store) return null
  const raw = store.getItem(attemptKey(id))
  if (!raw) return null
  try {
    return normalizeAttempt(JSON.parse(raw))
  } catch {
    return null
  }
}

function writeDraft(draft: BulletinDraft): void {
  const store = storage()
  if (!store) return
  store.setItem(draftKey(draft.editorId), JSON.stringify(draft))
}

function removeDraft(editorId: string): void {
  const store = storage()
  store?.removeItem(draftKey(editorId))
}

export function publishedVersion(state: BulletinStore, attempt: BulletinAttempt): PublishedBulletin | undefined {
  if (attempt.publishedVersion !== undefined) return state.history.find(item => item.version === attempt.publishedVersion)
  return state.history.find(item => item.version === attempt.baseVersion + 1 && item.body === attempt.body)
}

/** 供比对用的纯文本：去掉标记与多余空白，方便交接材料只抄正文。 */
export function bulletinPlainText(text: string): string {
  return String(text ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function sameBulletinBody(left: string, right: string): boolean {
  return left.trim() === right.trim() || bulletinPlainText(left) === bulletinPlainText(right)
}

export function matchPublishedBody(state: BulletinStore, body: string): PublishedBulletin | undefined {
  if (!body.trim()) return undefined
  return state.history.slice().reverse().find(item => sameBulletinBody(item.body, body))
}

export function matchUnpublishedBody(state: BulletinStore, body: string): BulletinAttempt | BulletinDraft | undefined {
  if (!body.trim()) return undefined
  return state.attempts.filter(item => item.state !== 'published').reverse().find(item => sameBulletinBody(item.body, body))
    ?? state.drafts.find(item => sameBulletinBody(item.body, body))
}

export function saveBulletinDraft(editorId: string, editorLabel: string, body: string, baseVersion: number): BulletinStore {
  const state = readBulletinState()
  if (body === state.published.body) removeDraft(editorId)
  else writeDraft({ editorId, editorLabel, body, baseVersion, updatedAt: now() })
  return readBulletinState()
}

export function removeBulletinDraft(editorId: string): BulletinStore {
  removeDraft(editorId)
  return readBulletinState()
}

export function draftForEditor(state: BulletinStore, editorId: string): BulletinDraft | undefined {
  return state.drafts.find(item => item.editorId === editorId)
}

/**
 * 记录一次保存尝试。先把尝试写进自己的键，再判断是否可以直接发布：
 * 起稿版本已经不是当前发布版时记为冲突，绝不覆盖后来已经发出的简报。
 */
export function startPublish(input: StartPublishInput): StartPublishResult {
  const current = readBulletinState().published
  const createdAt = now()
  const attempt: BulletinAttempt = {
    id: makeId('attempt'),
    editorId: input.editorId,
    editorLabel: input.editorLabel,
    baseVersion: input.baseVersion,
    body: input.body,
    createdAt,
    state: 'pending',
  }
  writeAttempt(attempt)
  writeDraft({ editorId: input.editorId, editorLabel: input.editorLabel, body: input.body, baseVersion: input.baseVersion, updatedAt: createdAt })

  if (input.baseVersion !== current.version) {
    attempt.state = 'conflict'
    attempt.settledAt = createdAt
    attempt.message = `起稿所依据的第 ${input.baseVersion} 版已被第 ${current.version} 版取代，本次正文未发布。`
    writeAttempt(attempt)
    return { state: readBulletinState(), attempt, conflict: true }
  }
  return { state: readBulletinState(), attempt, conflict: false }
}

/**
 * 提交一次尝试。提交时会重新读发布记录：期间别的编辑席已经发出新版本，
 * 或同一版本被另一条正文抢先，这次就记为冲突，不覆盖已发布内容。
 */
export function commitPublish(incoming: BulletinAttempt): CommitPublishResult {
  const stored = readAttempt(incoming.id)
  const attempt = stored ?? clone(incoming)
  // 尝试记录万一被外部清理，补回自己的键，保证这次保存的正文仍可核对、取回。
  if (!stored) writeAttempt(attempt)
  if (attempt.state !== 'pending') {
    return { state: readBulletinState(), attempt, ok: attempt.state === 'published', conflict: attempt.state === 'conflict' }
  }

  const current = readBulletinState()
  if (attempt.body === current.published.body) {
    attempt.state = 'published'
    attempt.publishedVersion = current.published.version
    attempt.settledAt = now()
    attempt.message = `这段正文已经是第 ${current.published.version} 版，无需重复发布。`
    writeAttempt(attempt)
    removeDraft(attempt.editorId)
    return { state: readBulletinState(), attempt, ok: true, conflict: false }
  }

  if (current.published.version !== attempt.baseVersion) {
    attempt.state = 'conflict'
    attempt.settledAt = now()
    attempt.message = `等待发布期间第 ${current.published.version} 版已经发出，本次正文未发布。`
    writeAttempt(attempt)
    return { state: readBulletinState(), attempt, ok: false, conflict: true }
  }

  const version = current.published.version + 1
  const publishedAt = now()
  const published: PublishedBulletin = { version, body: attempt.body, publishedAt, attemptId: attempt.id }
  const record = writeState(published, [...current.history, published])
  const winner = record?.published ?? published

  if (winner.body === attempt.body) {
    attempt.state = 'published'
    attempt.publishedVersion = winner.version
    attempt.settledAt = publishedAt
    attempt.message = ''
    writeAttempt(attempt)
    removeDraft(attempt.editorId)
    return { state: readBulletinState(), attempt, ok: true, conflict: false }
  }

  // 同一时刻另一个标签页已把这一版写成别的正文，本次保存不覆盖它。
  attempt.state = 'conflict'
  attempt.settledAt = publishedAt
  attempt.publishedVersion = undefined
  attempt.message = `同一时刻另一版已作为第 ${winner.version} 版发出，本次正文未发布。`
  writeAttempt(attempt)
  return { state: readBulletinState(), attempt, ok: false, conflict: true }
}

/**
 * 重开编辑台时核对遗留的 pending 尝试。
 * 提交发布后会把尝试写成 published；仍是 pending 的尝试说明提交没有完成，
 * 标成“保存中断、未发布”，正文继续留在尝试记录里供取回。
 */
export function reconcilePendingAttempts(): BulletinStore {
  const state = readBulletinState()
  for (const attempt of state.attempts) {
    if (attempt.state !== 'pending') continue
    if (state.published.attemptId === attempt.id) {
      attempt.state = 'published'
      attempt.publishedVersion = state.published.version
      attempt.settledAt = state.published.publishedAt
      attempt.message = ''
    } else {
      attempt.state = 'interrupted'
      attempt.settledAt = now()
      attempt.message = '保存未完成，该次正文没有发布；完整草稿仍可核对并取回。'
    }
    writeAttempt(attempt)
  }
  return readBulletinState()
}

export function attemptStateLabel(attempt: BulletinAttempt): string {
  switch (attempt.state) {
    case 'published': return `已发布 · 第 ${attempt.publishedVersion ?? attempt.baseVersion + 1} 版`
    case 'conflict': return '未发布 · 保存冲突'
    case 'interrupted': return '未发布 · 保存中断'
    default: return '待处理 · 尚未发布'
  }
}
