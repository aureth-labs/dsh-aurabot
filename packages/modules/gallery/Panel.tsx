import React from '../../../client/core/ui/react.ts'
import { Btn, Card, Row } from '../../../client/core/ui/ui.ts'
import { post } from '../../../client/core/api/api.ts'

export function GalleryPanel({ toast, toggle }) {
  async function open() {
    const result = await post('/personas/gallery/open')
    toast(result.message, result.ok ? 'ok' : 'err')
  }
  return <Card title="机器人的文件夹">
    <Row label="允许机器人使用文件夹" hint="关闭后停止向模型提供文件工具，已保存的文件会保留。">
      <div className="ab-folder-controls">
        <Btn small onClick={open}>打开机器人文件夹目录</Btn>
        {toggle}
      </div>
    </Row>
  </Card>
}
