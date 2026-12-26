import { defaultPatterns } from '../../../src/core/config/shape/outbound-patterns.ts'
import { Schema } from '../../sdk/index.ts'

export const name = '输出关键词审查'
export const description = '发送前检查消息正文和可见附件信息。命中规则时拦截回复，提示原因并告知模型。'
export const config = Schema.object({
  patterns: Schema.array(Schema.string().role('textarea', { rows: [1, 10] }))
    .role('regex')
    .title('正则表达式')
    .default(defaultPatterns)
    .description('每项一条，忽略大小写。回复权限 4 及以上用户本人的私聊时免审，群聊和转发不豁免。无效规则会暂停发送，修正并保存后恢复。'),
})
