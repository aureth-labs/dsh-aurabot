import { CATEGORY_LABEL, marketCategories, marketCategory } from './market-categories.ts'
import { updateFiles } from './update-files.ts'
import React, { useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { get, post } from '../../core/api/api.ts'
import { confirmRemoval } from '../../core/ui/dialog.ts'
import { pluginSettingsTab } from '../../core/nav.ts'
import { MarketDate, useFileOrder, MarketToolbar, MarketFilters } from './MarketToolbar.tsx'
import { MarketImport } from './MarketImport.tsx'
import { MarketCard, MarketStatus, useMarketCatalog } from './MarketStatus.tsx'
import { formatMarketUpdatedAt } from './market-time.ts'

function formatBytes(size: number) {
  if (!Number.isFinite(size) || size <= 0) return ''
  if (size < 1024) return `${size} B`
  return `${(size / 1024).toFixed(1)} KB`
}

export function ScriptMarket({ st, toast, reload, go }) {
  const [preview, setPreview] = useState(null)
  const [working, setBusy] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')

  const { data: market, setData: setMarket, load, loading } = useMarketCatalog('/modules/scripts/market', next => {
    setCategory(value => (next.scripts || []).some(item => marketCategory(item) === value) ? value : '')
    setPreview(null)
  })
  const busy = working || (loading ? 'load' : '')

  async function showPreview(item) {
    setBusy('preview:' + item.id)
    try {
      const query = new URLSearchParams({ id: item.id, sha256: item.sha256 })
      const result = await get('/modules/scripts/market/preview?' + query)
      if (result.ok) setPreview({ ...item, raw: result.raw })
      else toast(result.message || '读取脚本源码失败', 'err')
    } finally {
      setBusy('')
    }
  }

  async function install(item) {
    setBusy('install:' + item.id)
    try {
      const result = await post('/modules/scripts/market/install', {
        id: item.id,
        sha256: item.sha256,
        from: item.installedSha256,
      })
      toast(result.message || (result.ok ? '脚本已安装' : '脚本安装失败'), result.ok ? 'ok' : 'err')
      if (result.ok) {
        await load()
        await reload()
      }
    } finally {
      setBusy('')
    }
  }

  async function remove(item) {
    const purge = await confirmRemoval(item.name, '脚本文件会移到 modules/.trash 回收目录。')
    if (purge === null) return
    setBusy('remove:' + item.id)
    try {
      const result = await post('/modules/scripts/market/remove', { id: item.id, purge })
      toast(result.message || (result.ok ? '脚本已卸载' : '脚本卸载失败'), result.ok ? 'ok' : 'err')
      if (result.ok) {
        await load()
        await reload()
      }
    } finally {
      setBusy('')
    }
  }

  const updates = (market?.scripts || []).filter(item => item.update && !item.modified)
  async function updateAll() {
    if (busy || !updates.length) return
    try {
      await updateFiles('/modules/scripts/market/install', updates, toast, setBusy)
      await reload()
      await load()
    } finally { setBusy('') }
  }
  const { control, order } = useFileOrder('脚本')
  const term = search.trim().toLowerCase()
  const scripts = market?.scripts || []
  const updatedAtLabel = formatMarketUpdatedAt(market?.generatedAt)
  const visible = scripts.filter(
    (item) =>
      (!category || marketCategory(item) === category) &&
      [item.name, item.id, item.description, item.author, CATEGORY_LABEL[marketCategory(item)], ...(item.tags || [])]
        .join(' ')
        .toLowerCase()
        .includes(term),
  )

  return (
    <section className="persona-square">
      <div hidden={Boolean(preview)}>
        <MarketToolbar
          sort={control}
          loading={loading}
          disabled={Boolean(busy)}
          refresh={() => load(true)}
          search={
            <FieldControl
              type="search"
              aria-label="搜索脚本"
              placeholder="搜索名称、ID、简介或标签…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          }
        >
          <Button variant="plain" type="button" className="ps-button primary" disabled={Boolean(busy) || !updates.length} onClick={updateAll}>
            {busy.startsWith('正在更新') ? busy : `一键更新（${updates.length}）`}
          </Button>
        </MarketToolbar>
        <MarketFilters labels={CATEGORY_LABEL} groups={scripts.map(marketCategories)} value={category} onChange={setCategory} />
        <MarketStatus name="脚本" result={market} loading={loading} retry={() => load(true)} />
        {market?.ok && !scripts.length && <p>当前市场源还没有收录单文件脚本。</p>}
        {scripts.length > 0 && !visible.length && <p>没有匹配的脚本。</p>}
        <div className="ps-grid">
          <MarketImport
            kind="script"
            toast={toast}
            reload={reload}
            onImported={(id) => setMarket((current) => current?.ok ? {
              ...current,
              scripts: current.scripts.map((item) => item.id === id
                ? { ...item, installed: true, foreign: true } : item),
            } : current)}
            open={(id) => go(pluginSettingsTab(id, 'plugin', st))}
          />
          {order(visible).map((item) => (
            <MarketCard key={item.id}>
              <div className="ab-market-byline">
                <h3>
                  <Button variant="plain"
                    className="ps-title"
                    disabled={Boolean(busy)}
                    onClick={() => showPreview(item)}
                  >
                    {item.name}
                  </Button>
                </h3>
                {item.author && <span className="ab-market-author">@{String(item.author).replace(/^@/, '')}</span>}
              </div>
              {item.description && <p className="ps-desc">{item.description}</p>}
              <div className="ps-tags">
                <code className="ps-tag">{item.id}.js</code>
                {item.version && <span className="ps-tag">v{item.version}</span>}
                {item.size > 0 && <span className="ps-tag">{formatBytes(item.size)}</span>}
                <span className="ps-tag">{CATEGORY_LABEL[marketCategory(item)]}</span>
              </div>
              <MarketDate value={item.updatedAt} />
              <div className="ps-foot">
                {item.source ? (
                  <a
                    className="ps-link"
                    href={item.source}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    仓库地址 ↗
                  </a>
                ) : (
                  <span />
                )}
                <div className="ps-actions">
                  <Button variant="plain"
                    type="button"
                    className="ps-link"
                    disabled={Boolean(busy)}
                    onClick={() => showPreview(item)}
                  >
                    查看源码
                  </Button>
                  {item.foreign ? (
                    <span className="ps-status">本机已有同名脚本</span>
                  ) : item.managed ? (
                    <>
                      {item.modified && <span className="ps-status">本地已修改，已跳过更新</span>}
                      {item.update && (
                        <Button variant="plain"
                          type="button"
                          className="ps-button primary"
                          disabled={Boolean(busy)}
                          onClick={() => install(item)}
                        >
                          {busy === 'install:' + item.id ? '更新中…' : '更新'}
                        </Button>
                      )}
                      <Button variant="plain"
                        type="button"
                        className="ps-button"
                        disabled={Boolean(busy)}
                        onClick={() => go(pluginSettingsTab(item.id, 'plugin', st))}
                      >
                        前往配置
                      </Button>
                      <Button variant="plain"
                        type="button"
                        className="ps-link"
                        disabled={Boolean(busy)}
                        onClick={() => remove(item)}
                      >
                        卸载
                      </Button>
                    </>
                  ) : (
                    <Button variant="plain"
                      type="button"
                      className="ps-button primary"
                      disabled={Boolean(busy)}
                      onClick={() => install(item)}
                    >
                      {busy === 'install:' + item.id ? '安装中…' : '安装脚本'}
                    </Button>
                  )}
                </div>
              </div>
            </MarketCard>
          ))}
        </div>
        {updatedAtLabel && <p className="ab-market-info">此数据最后更新于 {updatedAtLabel}</p>}
      </div>

      {preview && (
        <section className="ps-detail" aria-labelledby="script-preview-title">
          <div className="ps-detail-bar">
            <Button variant="plain"
              type="button"
              className="ps-button ps-back-btn"
              autoFocus
              onClick={() => setPreview(null)}
            >
              ← 返回脚本市场
            </Button>
            <div className="ps-actions">
              {preview.foreign ? (
                <span className="ps-status">本机已有同名脚本</span>
              ) : preview.managed ? (
                <>
                  {preview.modified && <span className="ps-status">本地已修改，已跳过更新</span>}
                  {preview.update && (
                    <Button variant="plain"
                      type="button"
                      className="ps-button primary"
                      disabled={Boolean(busy)}
                      onClick={() => install(preview)}
                    >
                      {busy === 'install:' + preview.id ? '更新中…' : '更新脚本'}
                    </Button>
                  )}
                  <Button variant="plain"
                    type="button"
                    className="ps-button"
                    disabled={Boolean(busy)}
                    onClick={() => go(pluginSettingsTab(preview.id, 'plugin', st))}
                  >
                    前往配置
                  </Button>
                </>
              ) : (
                <Button variant="plain"
                  type="button"
                  className="ps-button primary"
                  disabled={Boolean(busy)}
                  onClick={() => install(preview)}
                >
                  {busy === 'install:' + preview.id ? '安装中…' : '安装脚本'}
                </Button>
              )}
            </div>
          </div>
          <div className="ps-structured">
            <div className="ps-detail-header">
              <div className="ps-ident">
                <h2 id="script-preview-title">{preview.name}</h2>
                <code>{preview.id}.js</code>
              </div>
            </div>
            <dl className="ps-meta-grid">
              <div className="ps-meta-item">
                <dt>简介</dt>
                <dd>{preview.description || '未填写'}</dd>
              </div>
              <div className="ps-meta-item">
                <dt>版本 / 作者</dt>
                <dd>
                  {[
                    preview.version ? `v${preview.version}` : '',
                    preview.author ? `@${preview.author}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </dd>
              </div>
              <div className="ps-meta-item">
                <dt>安装路径</dt>
                <dd>
                  <code>data/modules/{preview.id}.js</code>
                </dd>
              </div>
              <div className="ps-meta-item">
                <dt>大小 / 校验</dt>
                <dd>
                  {formatBytes(preview.size)} ·{' '}
                  <code>{String(preview.sha256 || '').slice(0, 12)}</code>
                </dd>
              </div>
            </dl>
            <div className="ps-body-card">
              <div className="ps-body-label">脚本源码</div>
              <pre className="ps-raw">{preview.raw}</pre>
            </div>
          </div>
        </section>
      )}
    </section>
  )
}
