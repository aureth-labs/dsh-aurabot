import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { API_VERSION, PKG, DOC, DOC_SRC, TYPES, TYPES_SRC } from '../loader.ts'

export interface CreateDocsOptions {
  userDir: () => string
  version: string
}

export function createDocs({ userDir, version }: CreateDocsOptions) {
  function installDocs(): void {
    try {
      mkdirSync(userDir(), { recursive: true })
      const doc = readFileSync(join(PKG, DOC_SRC), 'utf8')
        .replaceAll('{{VERSION}}', version)
        .replaceAll('{{API}}', String(API_VERSION))
      const dest = join(userDir(), DOC)
      if (!existsSync(dest) || readFileSync(dest, 'utf8') !== doc) writeFileSync(dest, doc, 'utf8')

      const guide = join(userDir(), 'LLM.txt')
      if (!existsSync(guide)) writeFileSync(guide, '请先阅读同目录的 API.md。按当前版本的接口创建单文件 JS 插件。默认单实例，只有声明 export const reusable = true 才允许多开。新插件通过控制台的「添加插件」启用。\n')
      const source = join(PKG, TYPES_SRC).replace(/\.d\.ts$/, '.js')
      let specifier = relative(userDir(), source).split(sep).join('/')
      if (!specifier.startsWith('.') && !specifier.includes(':')) specifier = './' + specifier
      const types = 'export * from ' + JSON.stringify(specifier) + '\n'
      const tdest = join(userDir(), TYPES)
      if (!existsSync(tdest) || readFileSync(tdest, 'utf8') !== types)
        writeFileSync(tdest, types, 'utf8')
    } catch (error) {}
  }

  function promptFor(id?: string): string {
    const dir = id ? join(userDir(), id) : userDir()
    return (
      `帮我开发 AuraBot V2（接口 v${API_VERSION}）的单文件 JS 脚本插件（写入 ${join(userDir(), (id || '<id>') + '.js')}）或完整模块（${dir}）：\n` +
      `先完整读一遍「${join(userDir(), DOC)}」核对当前版本的接口，再参考 https://aureth-labs.github.io/dsh-aurabot-qq-docs/llms.txt 中的文件布局、开发与打包步骤。我的需求如下：\n` +
      '优先写单文件 ESM JS 脚本（data/modules/<id>.js，无需 package.json），使用 aurabot、具名导出 name/description/usage/config/apply(ctx, config) 和 ctx.command 注册指令；按当前平台、机器人与会话寻址，配置用 Schema 描述。\n' +
      '【这里写你想让她多会什么、改成什么样】\n' +
      `只改 ${userDir()} 里的文件，不要动插件本身的代码；已有实例保存后自动重载。新脚本会自动发现，到目标分组「添加插件」后才能启用。`
    )
  }

  return { installDocs, promptFor }
}
