<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { bulletinSnapshotForHandover, changeRelease, dispatchMaterial, listSourceRecords, materialKinds, receivingDesks, registerMaterial, reviseMaterial, type Desk, type MaterialKind } from '@/handover/ledger'
import { useLedger } from '@/handover/useLedger'

const { ledger, notice, error, run } = useLedger()
const title = ref('')
const body = ref('')
const kind = ref<MaterialKind>('简报正文')
const source = ref('')
const selected = ref('')
const desk = ref<Desk>('早班')
const keyword = ref('')
const records = ref<ReturnType<typeof listSourceRecords>>([])
const materials = computed(() => ledger.value.materials.filter(r => r.title.includes(keyword.value.trim())))
const current = computed(() => ledger.value.materials.find(r => r.id === selected.value))
// 发布区记录不在 Vue 台账里：切换回本页、存储变化时重新取一次快照。
const bulletin = ref(bulletinSnapshotForHandover())
function refreshBulletin() { bulletin.value = bulletinSnapshotForHandover() }
function onStorage(event: StorageEvent) {
  if (event.key === null || event.key.startsWith('field-bulletin')) refreshBulletin()
}
onMounted(() => { window.addEventListener('focus', refreshBulletin); window.addEventListener('storage', onStorage) })
onUnmounted(() => { window.removeEventListener('focus', refreshBulletin); window.removeEventListener('storage', onStorage) })
const publications = computed(() => bulletin.value.publications)

/** 把某个已发布版本的正文带进表单；不会把未发布的稿子当作可核发正文。 */
function usePublication(version: number) {
  const item = publications.value.find(r => r.version === version)
  if (!item) return
  body.value = item.body
}

function loadRecords() {
  run(() => { records.value = listSourceRecords() }, '已读取现有工作台记录')
}

function save() {
  const record = records.value.find(r => `${r.module}:${r.row}` === source.value)
  if (current.value) {
    if (run(() => { reviseMaterial(selected.value, body.value, record); return true }, '修订已登记')) body.value = ''
  } else {
    const key = run(() => registerMaterial(title.value, kind.value, body.value, record), '材料已登记')
    if (key) { selected.value = key; title.value = ''; body.value = '' }
  }
}

function edit(key: string) {
  selected.value = key
  body.value = ''
  source.value = ''
}

</script>

<template>
  <section class="page handover-page">
    <header class="page-head">
      <div><h2>交接材料</h2><p class="page-desc">登记版本、关联审查记录并核发给接班席。</p></div>
      <RouterLink class="btn" to="/handover/desk">接班办理</RouterLink>
    </header>
    <label>筛选材料标题 <input v-model="keyword" type="search" data-testid="material-search" /></label>
    <ul class="handover-list">
      <li v-for="item in materials" :key="item.id">
        <button class="btn" type="button" @click="edit(item.id)">{{ item.title }}</button>
        <span>{{ item.kind }} · {{ item.revisions.length }} 版</span>
      </li>
      <li v-if="!materials.length">暂无匹配的交接材料</li>
    </ul>
    <button type="button" class="btn" @click="edit('')">新建材料</button>
    <form class="handover-form" @submit.prevent="save">
      <h3>{{ current ? `修订 ${current.title}` : '登记材料' }}</h3>
      <template v-if="!current">
        <label>材料标题 <input v-model="title" required maxlength="80" /></label>
        <label>材料类别 <select v-model="kind"><option v-for="name in materialKinds" :key="name">{{ name }}</option></select></label>
      </template>
      <label>材料正文 <textarea v-model="body" required rows="5" maxlength="60000" /></label>
      <details v-if="kind === '简报正文'" open>
        <summary>从发布区取已发布正文</summary>
        <p v-if="!publications.length" class="page-desc">发布区还没有可用的发布版，请先在编辑台保存一版。</p>
        <div v-else class="handover-list">
          <div v-for="item in publications" :key="item.version" class="handover-card">
            <button class="btn" type="button" :data-testid="`use-publication-${item.version}`" @click="usePublication(item.version)">
              带入发布区第 {{ item.version }} 版
            </button>
            <span class="page-desc"> {{ new Date(item.publishedAt).toLocaleString() }}</span>
            <p class="handover-body">{{ item.body }}</p>
          </div>
        </div>
        <p class="page-desc">未发布成功的保存稿不会出现在这里；核发入口只接受确实已经发布的正文。</p>
      </details>
      <details @toggle="($event.target as HTMLDetailsElement).open && loadRecords()">
        <summary>关联工作台原记录</summary>
        <label>来源记录 <select v-model="source"><option value="">无关联</option><option v-for="record in records" :key="`${record.module}:${record.row}`" :value="`${record.module}:${record.row}`">{{ record.title }} · {{ record.state }}</option></select></label>
      </details>
      <button type="submit" class="btn primary">{{ current ? '登记修订' : '登记材料' }}</button>
    </form>
    <section v-if="current" aria-label="材料版本">
      <h3>版本与送交</h3>
      <label>接班席 <select v-model="desk"><option v-for="name in receivingDesks" :key="name">{{ name }}</option></select></label>
      <article v-for="revision in current.revisions" :key="revision.number" class="handover-card">
        <h4>第 {{ revision.number }} 版 · {{ revision.state }}</h4>
        <p class="handover-body">{{ revision.body }}</p>
        <p v-if="revision.publication" class="page-desc">发布区第 {{ revision.publication.version }} 版 · {{ new Date(revision.publication.publishedAt).toLocaleString() }}</p>
        <p v-if="revision.source">来源 {{ revision.source.title }} · {{ revision.source.state }}</p>
        <button v-if="revision.state === '草稿'" class="btn" @click="run(() => changeRelease(current!.id, revision.number, '已核发'), '版本已核发')">核发材料</button>
        <template v-if="revision.state === '已核发'">
          <button class="btn" @click="run(() => dispatchMaterial(current!.id, revision.number, desk), '已送交接班席')">送交接班席</button>
          <button class="btn" @click="run(() => changeRelease(current!.id, revision.number, '已撤回'), '已撤回核发')">撤回核发</button>
        </template>
      </article>
    </section>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error" role="alert" class="error-text">{{ error }}</p>
  </section>
</template>
