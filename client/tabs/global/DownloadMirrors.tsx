import React from '../../core/ui/react.ts'
import { Btn, Card, Row, Select, Switch } from '../../core/ui/ui.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import {
  customMirrorProblem, GITHUB_MIRRORS, MAX_CUSTOM_MIRRORS, proxyOptions, type CustomMirror,
} from '../../../src/core/config/github-mirrors.ts'

const routes = [...GITHUB_MIRRORS, { id: 'apifox', label: 'Apifox' }]
const scopes: Array<{ value: CustomMirror['scope']; label: string }> = [
  { value: 'all', label: '全部下载' },
  { value: 'github', label: '仅 GitHub' },
  { value: 'notrainmeow', label: '仅内置协议端' },
]

export function DownloadMirrors({ draft, setDraft }) {
  const options = proxyOptions(draft.github)
  const rows: CustomMirror[] = draft.github?.custom ?? []
  const update = (patch) => setDraft({ ...draft, github: { ...draft.github, ...patch } })
  const edit = (index: number, patch: Partial<CustomMirror>) =>
    update({ custom: rows.map((row, i) => i === index ? { ...row, ...patch } : row) })
  return (
    <Card title="下载镜像" collapsible defaultOpen={false}>
      <Row label="GitHub 下载和内置协议端使用镜像" hint="V2 框架更新使用 npm，不经过 GitHub 镜像。插件下载共用下方线路，由所在分组的 Clash「GitHub 镜像加速」单独控制。">
        <Switch on={options.proxyEnabled} onChange={proxyEnabled => update({ proxyEnabled })} />
      </Row>
      <div className="ab-flex ab-download-routes">
        {routes.map(({ id, label }) => (
          <label key={id}>
            <input type="checkbox" checked={options.proxies.includes(id)}
              onChange={e => update({ proxies: e.target.checked
                ? [...options.proxies, id] : options.proxies.filter(value => value !== id) })} />
            {label}
          </label>
        ))}
      </div>
      <Row label="自定义镜像" hint="只添加可信的 HTTPS 服务。填写代理前缀，或用 {url} 代表完整地址、{path} 代表文件路径。最多 8 条。">
        <Btn small disabled={rows.length >= MAX_CUSTOM_MIRRORS}
          onClick={() => update({ custom: [...rows, { url: '', scope: 'all' }] })}>添加镜像</Btn>
      </Row>
      {rows.map((row, i) => {
        const error = customMirrorProblem(row.url)
        return (
          <div key={i} className="ab-download-mirror">
            <FieldControl className="ab-input" aria-label={`镜像地址 ${i + 1}`} spellCheck={false}
              placeholder="https://mirror.example/{url}" value={row.url}
              onChange={e => edit(i, { url: e.target.value })} />
            <Select ariaLabel={`镜像用途 ${i + 1}`} options={scopes} value={row.scope}
              onChange={scope => edit(i, { scope })} />
            <Btn small onClick={() => update({ custom: rows.filter((_, j) => j !== i) })}>移除</Btn>
            {error && row.url && <small role="alert">{error}，保存时将忽略此项。</small>}
          </div>
        )
      })}
      {options.proxyEnabled && !options.proxies.length && !options.custom?.some(m => m.scope !== 'notrainmeow') && (
        <p className="ab-muted ab-small" role="alert">没有可用的 GitHub 镜像。请选择线路或关闭镜像以直连。</p>
      )}
    </Card>
  )
}
