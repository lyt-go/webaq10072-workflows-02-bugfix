import { renderBulletin } from './bulletin.js'
import {
  attemptStateLabel,
  isBulletinStorageKey,
  commitPublish,
  draftForEditor,
  publishedVersion,
  readBulletinState,
  reconcilePendingAttempts,
  removeBulletinDraft,
  saveBulletinDraft,
  startPublish,
  defaultBulletinBody,
} from './src/handover/bulletin.ts'

const draft = document.querySelector('#draft')
const article = document.querySelector('#published')
const publishedMeta = document.querySelector('#published-meta')
const statusText = document.querySelector('#save-status')
const baselineText = document.querySelector('#draft-baseline')
const attemptsList = document.querySelector('#attempts')
const attemptsEmpty = document.querySelector('#attempt-empty')
const editorLabel = document.querySelector('#editor-label')

function makeToken(prefix) {
  const random = globalThis.crypto?.randomUUID?.()
  return random ? `${prefix}-${random}` : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function sessionToken(prefix) {
  try {
    const existing = window.sessionStorage.getItem(`field-bulletin:${prefix}:id`)
    if (existing) return existing
    const created = makeToken(prefix)
    window.sessionStorage.setItem(`field-bulletin:${prefix}:id`, created)
    return created
  } catch {
    return makeToken(prefix)
  }
}

// 每个标签页有自己的编辑席标识：草稿单独保存，互不覆盖。
const editorId = sessionToken('editor')
const editorName = `编辑席 ${editorId.slice(-4).toUpperCase()}`
editorLabel.textContent = editorName

function formatTime(value) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toLocaleString() : ''
}

function setStatus(message, kind = '') {
  statusText.textContent = message
  statusText.className = kind
}

function renderPublished(state) {
  const published = state.published
  publishedMeta.textContent = `第 ${published.version} 版 · ${formatTime(published.publishedAt)} 发布`
  renderBulletin(article, published.body)
}

let renderedVersion = -1
function renderIfChanged(state) {
  if (state.published.version !== renderedVersion) {
    renderedVersion = state.published.version
    renderPublished(state)
  }
  renderAttempts(state)
}

// 页面上显示的“起稿依据”版本。保存成功或载入已发布正文后推进。
let baseVersion = 1
// 已经取回的草稿尝试，重渲染时不要反复提示。
let retrievedAttempt = ''

function updateBaseline() {
  const state = readBulletinState()
  baselineText.textContent = `起稿依据：已发布第 ${baseVersion} 版`
  const stale = baseVersion !== state.published.version
  document.querySelector('#draft-baseline').className = stale ? 'baseline' : 'muted'
  if (stale) baselineText.textContent += `，但当前已发布第 ${state.published.version} 版；直接保存会因版本冲突而不会覆盖。`
}

function renderAttempts(state) {
  const attempts = state.attempts.slice().reverse()
  attemptsEmpty.hidden = attempts.length > 0
  attemptsList.replaceChildren(...attempts.map(attempt => renderAttempt(state, attempt)))
}

function renderAttempt(state, attempt) {
  const card = document.createElement('div')
  card.className = 'attempt'
  card.dataset.attemptId = attempt.id
  card.dataset.state = attempt.state

  const head = document.createElement('div')
  head.className = 'attempt-head'
  const title = document.createElement('strong')
  title.textContent = `${attempt.editorLabel} · ${formatTime(attempt.createdAt)}`
  const badge = document.createElement('span')
  badge.className = `badge ${attempt.state}`
  badge.textContent = attemptStateLabel(attempt)
  head.append(title, badge)
  card.append(head)

  if (attempt.message) {
    const note = document.createElement('p')
    note.className = attempt.state === 'published' ? 'ok' : 'muted'
    note.textContent = attempt.message
    card.append(note)
  }

  const body = document.createElement('pre')
  body.className = 'attempt-body'
  body.textContent = attempt.body
  card.append(body)

  const row = document.createElement('div')
  row.className = 'row'

  const retrieve = document.createElement('button')
  retrieve.type = 'button'
  retrieve.textContent = '取回这份草稿'
  retrieve.dataset.action = 'retrieve'
  retrieve.addEventListener('click', () => {
    draft.value = attempt.body
    baseVersion = attempt.baseVersion
    retrievedAttempt = attempt.id
    updateBaseline()
    saveLocalDraft()
    setStatus('已把这次尝试的完整正文取回到编辑框。', 'ok')
  })
  row.append(retrieve)

  if (attempt.state === 'published' || attempt.state === 'conflict' || attempt.state === 'interrupted') {
    const published = publishedVersion(state, attempt)
    if (published) {
      const load = document.createElement('button')
      load.type = 'button'
      load.textContent = `载入第 ${published.version} 版已发布正文`
      load.dataset.action = 'load-published'
      load.addEventListener('click', () => {
        draft.value = published.body
        baseVersion = published.version
        updateBaseline()
        saveLocalDraft()
        setStatus(`编辑框已换成第 ${published.version} 版已发布正文。`, 'ok')
      })
      row.append(load)
    }
  }

  card.append(row)

  if (attempt.id === retrievedAttempt && attempt.state !== 'published') {
    const hint = document.createElement('p')
    hint.className = 'muted'
    hint.textContent = '这份正文尚未发布，只能作为草稿继续编辑。'
    card.append(hint)
  }

  return card
}

function saveLocalDraft() {
  saveBulletinDraft(editorId, editorName, draft.value, baseVersion)
}

function adoptPublished(published, message) {
  draft.value = published.body
  baseVersion = published.version
  updateBaseline()
  saveLocalDraft()
  if (message) setStatus(message, 'ok')
}

function loadCurrentPublished() {
  const state = readBulletinState()
  adoptPublished(state.published, `已载入第 ${state.published.version} 版已发布正文。`)
}

function rebase() {
  const state = readBulletinState()
  baseVersion = state.published.version
  updateBaseline()
  saveLocalDraft()
  setStatus(`以第 ${state.published.version} 版为起稿依据，正文未改动。`, 'ok')
}

function save() {
  setStatus('正在保存…')
  const started = startPublish({ editorId, editorLabel: editorName, body: draft.value, baseVersion })
  if (started.conflict) {
    const settled = readBulletinState()
    renderIfChanged(settled)
    setStatus(started.attempt.message ?? '保存冲突：本次正文未发布。', 'error')
    return
  }
  const committed = commitPublish(started.attempt)
  renderIfChanged(committed.state)
  if (committed.ok) {
    baseVersion = committed.state.published.version
    updateBaseline()
    saveLocalDraft()
    setStatus(`已发布第 ${committed.state.published.version} 版，所有打开的发布区已同步。`, 'ok')
  } else {
    setStatus(committed.attempt.message ?? '保存未完成，本次正文未发布。', 'error')
  }
}

// ---------- 启动：核对遗留尝试、恢复本页草稿 ----------
const startupState = reconcilePendingAttempts()

if (startupState.published.version > 1 || startupState.attempts.length) {
  const interrupted = startupState.attempts.filter(item => item.state === 'interrupted')
  if (interrupted.length) {
    setStatus('上次保存未完成，保存记录里已标出未发布的正文，可核对并取回。', 'error')
  }
}

const ownDraft = draftForEditor(startupState, editorId)
if (ownDraft) {
  draft.value = ownDraft.body
  baseVersion = ownDraft.baseVersion
  setStatus('已恢复本标签页上次未发布的草稿。')
} else {
  draft.value = startupState.published.body
  baseVersion = startupState.published.version
}
updateBaseline()
renderPublished(startupState)
renderAttempts(startupState)

// 关闭页面前提交发布已经同步完成；这里只确保草稿随输入保留。
draft.addEventListener('input', () => {
  saveLocalDraft()
  updateBaseline()
})

document.querySelector('#save').addEventListener('click', save)
document.querySelector('#reload-published').addEventListener('click', loadCurrentPublished)
document.querySelector('#rebase').addEventListener('click', rebase)

// 其他标签页保存后，已经打开的发布区立即跟上。
window.addEventListener('storage', event => {
  if (!isBulletinStorageKey(event.key)) return
  const state = readBulletinState()
  const before = renderedVersion
  renderIfChanged(state)
  updateBaseline()
  if (state.published.version > before) {
    // 别的编辑席发出了新版本。本页若已跟上就不打扰；否则提示正文已落后，
    // 直接保存会因为起稿版本过期而被判为冲突，不会覆盖已发出的简报。
    if (baseVersion < state.published.version) {
      setStatus(`发布区已更新到第 ${state.published.version} 版，本页正文仍基于第 ${baseVersion} 版；如需在此基础上改稿，请先载入已发布正文或以最新版为起稿依据。`, 'error')
    } else {
      setStatus(`发布区已更新到第 ${state.published.version} 版。`, 'ok')
    }
  }
})

// 同一标签页内其他脚本改动存储时也同步（storage 事件不会发给自己）。
window.addEventListener('focus', () => {
  const state = readBulletinState()
  renderIfChanged(state)
  updateBaseline()
})

window.addEventListener('beforeunload', () => {
  saveLocalDraft()
})

// 供自动化核对使用，不依赖 DOM 文案。
export function getBulletinSnapshot() {
  const state = readBulletinState()
  return {
    editorId,
    editorLabel: editorName,
    baseVersion,
    published: { ...state.published },
    history: state.history.slice(),
    attempts: state.attempts.slice(),
    drafts: state.drafts.slice(),
  }
}

window.__bulletinDesk = { getBulletinSnapshot, readBulletinState, removeBulletinDraft, defaultBulletinBody, attemptStateLabel }
