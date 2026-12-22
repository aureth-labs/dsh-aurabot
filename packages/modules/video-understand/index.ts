// 内置模块：视频理解（基础能力，供其他模块 / 工具复用）。
// 三条主力路线：B站字幕提取 → ASR 语音识别 → 抽帧+视觉模型描述，统一 understand/supports/estimate/status
// 接口，内置路线降级与磁盘缓存。V2 版本收敛到内核服务（ctx.ask / ctx.get('asr') / ctx.ffmpeg），不再维护第二套第三方 HTTP 通道。
//
// 其他模块用法：
//   const vu = ctx.get<VideoUnderstandService>('video-understand')
//   const r = await vu.understand('BV1xx411c7mD')            // 或本地路径 / URL / { messageId }
//   vu.supports(input) / await vu.estimate(input) / vu.status()
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { Schema } from '../../sdk/index.ts'
import { defineTool, str, bool, type ToolContentBlock } from '../../../src/tools/index.ts'
import { groupOwnerTools } from '../../../src/chat/policy/rules/access.ts'
import { createCache } from './cache.ts'
import { createEngine, normalizeInput } from './engine.ts'

export const name = '视频理解'
export const version = '2.0.0'
export const botScoped = false
export const description =
  '可复用的内容理解基础模块：B站字幕 → ASR → 抽帧+VLM 三条路线自动降级，另加抖音/小红书/小黑盒/红果短剧的网页平台路线（抖音分享页正文+图集原图+视频语音/画面，视频可优先匹配 B 站同款拿字幕），结果带磁盘缓存。其他插件通过 video-understand 服务调用 understand / supports / estimate / status。'
export const usage =
  '基础能力插件：默认开启但只在被工具或其他插件调用时工作，不主动做任何事。需要内置 **FFmpeg** 服务；ASR 路线使用内置 **语音识别** 服务，画面与图文路线使用视觉模型（ctx.ask）。抖音链接直接解析分享页，视频会先在 B 站搜索同款（命中走 B 站字幕路线），图文读图集原图；小红书/小黑盒/红果短剧以及抖音兜底需启用「网上冲浪」与内置**浏览器服务**，并在「管理平台账号」登录对应站点。'

export const config = Schema.object({
  enabled: Schema.boolean().default(true).title('启用视频理解'),
  maxDurationSec: Schema.number()
    .min(0)
    .max(86400)
    .step(1)
    .default(7200)
    .title('输入时长上限（秒，0 = 不限）'),
  maxSizeMB: Schema.number()
    .min(0)
    .max(102400)
    .step(1)
    .default(1024)
    .title('本地文件大小上限（MB，0 = 不限）'),
  preferSubtitle: Schema.boolean().default(true).title('优先 B 站字幕（零模型开销）'),
  preferAsr: Schema.boolean().default(true).title('无字幕时转写语音'),
  autoVisual: Schema.boolean().default(true).title('无文字时抽帧兜底'),
  visualKeywords: Schema.string().default('').title('自动抽帧关键词（逗号分隔，如 开箱,评测）'),
  frameCount: Schema.number().min(1).max(12).step(1).default(6).title('抽帧数'),
  frameWidth: Schema.number().min(128).max(1920).step(32).default(512).title('帧宽（像素）'),
  visualPrompt: Schema.string().default('').title('画面描述提示词（留空用内置）'),
  visualMaxTokens: Schema.number().min(100).max(8000).step(100).default(1000).title('描述最大 token'),
  visualModel: Schema.string()
    .default('')
    .title('画面描述模型（provider/model，留空跟随当前模型）')
    .description('部分经济型推理模型在带图输入时可能把 token 全部用于思考而不返回描述，可在此显式指定视觉模型。'),
  webImages: Schema.boolean().default(true).title('网页平台：读取图集/封面图片'),
  webMaxImages: Schema.number().min(1).max(12).step(1).default(6).title('网页平台：最多取几张图'),
  webVisualPrompt: Schema.string().default('').title('网页图文理解提示词（留空用内置）'),
  webVisualMaxTokens: Schema.number()
    .min(100)
    .max(8000)
    .step(100)
    .default(1200)
    .title('网页图文描述最大 token'),
  douyinMatchBilibili: Schema.boolean()
    .default(true)
    .title('抖音视频优先匹配 B 站同款（命中则走 B 站字幕路线）'),
  asrLanguage: Schema.string().default('').title('识别语言提示（如 zh，留空自动）'),
  maxAsrSeconds: Schema.number()
    .min(30)
    .max(900)
    .step(30)
    .default(900)
    .title('单次 ASR 最长音频（秒）'),
  biliCookie: Schema.string().default('').title('B 站 Cookie（可选，用于字幕 / 清晰度）'),
  cacheEnabled: Schema.boolean().default(true).title('结果缓存（同一视频同样参数直接返回）'),
  cacheTtlHours: Schema.number().min(1).max(8760).step(1).default(168).title('缓存有效期（小时）'),
  cacheMaxEntries: Schema.number().min(10).max(10000).step(10).default(200).title('缓存条数上限'),
})

function isLocalSource(source: string): boolean {
  try {
    return normalizeInput(source).kind === 'local'
  } catch {
    return false
  }
}

/** 与 chat-tools 的 mayReadFile 保持同一套会话授权：主人私聊 / 主人发起的回合 / 群主人工具成员模式。 */
function mayReadLocalMedia(ctx: PluginContext, where: any): boolean {
  if (!where) return false
  if (where.level === 'full' || ctx.turnFromOwner?.(where.sessionId)) return true
  const chat = where.chat
  if (!chat || chat.kind !== 'group') return false
  const group = {
    ...chat,
    groupId: chat.groupId || (where.target?.type === 'group' ? where.target?.id : ''),
  }
  return groupOwnerTools(ctx.root.config, group) === 'members'
}

export function apply(ctx: PluginContext) {
  const cache = createCache({ dir: ctx.dataDir('cache'), log: (m) => ctx.logger.warn(m) })
  const engine = createEngine({ ctx, log: (m) => ctx.logger.info(m), cache })

  ctx.server.get(
    '/video-understand/status',
    () => ({ ok: true, status: engine.status() }),
    { access: 'panel' },
  )
  ctx.server.post('/video-understand/clear-cache', () => engine.clearCache(), { access: 'panel' })

  ctx.toolSummary?.('理解视频与图文内容：B 站字幕 / 语音转写 / 抽帧画面，以及抖音、小红书等链接的正文、语音与图片。')
  ctx.tool(
    (where) => {
      if (!['private', 'group'].includes(where.target?.type || '')) return []
      return [
        defineTool({
          name: 'video_understand',
          summary: '理解视频或图文内容（B站字幕 / 语音转写 / 抽帧画面；抖音、小红书等网页链接与图文）。',
          description:
            '理解用户发来的视频或图文链接的内容，用于 @机器人 + 链接时看懂并讨论。' +
            '支持 B 站 BV 号/链接（优先字幕）、本地视频文件路径、http(s) 视频链接，' +
            '以及抖音/小红书/小黑盒/红果短剧的链接或短链（含抖音图文、小红书笔记）：' +
            '抖音链接直接解析分享页，视频会先在 B 站搜索同款（命中走 B 站字幕路线），未命中则下载后转写语音并抽帧；图文读取正文与图集原图交给视觉模型。' +
            '其他网页平台复用「网上冲浪」已登录的浏览器读取正文、热评与图片。' +
            'B 站视频可自动转写语音并在没有文字时抽帧概括画面。',
          properties: {
            source: str('内容输入：B 站 BV 号或链接 / 抖音·小红书等网页链接或短链 / 本地文件路径 / http(s) 链接'),
            needsVisual: bool('即使拿到字幕或转写文字，也额外抽帧让视觉模型看画面'),
            saveFrames: bool('是否把抽取的帧图片保存到数据目录'),
          },
          required: ['source'],
          slow: '正在理解这个视频…',
          render: (_args, value) => {
            const val = (value ?? {}) as { ok?: boolean; message?: string }
            return [
              {
                type: 'text',
                text: val.ok === false ? '✗ ' + (val.message || '视频理解失败') : val.message || '✓ 已理解视频',
              },
            ] as ToolContentBlock[]
          },
          execute: async ({ source, needsVisual, saveFrames }) => {
            const target = String(source || '').trim()
            if (!target) return { ok: false, message: '请提供视频来源（BV 号 / 链接 / 本地路径）' }
            if (isLocalSource(target) && !mayReadLocalMedia(ctx, where)) {
              return { ok: false, message: '当前会话没有读取本地文件的权限' }
            }
            try {
              const r = await engine.understand(target, {
                needsVisual: needsVisual === true,
                saveFrames: saveFrames === true,
              })
              const lines: string[] = []
              const title = r?.meta?.title ? `《${r.meta.title}》` : ''
              const dur = r?.meta?.durationSec ? `（${Math.round(r.meta.durationSec)} 秒）` : ''
              lines.push(`内容${title}${dur}，路线: ${r?.route?.chosen || 'none'}`)
              if (r?.transcript?.text) {
                const src = r.transcript.source
                const label =
                  src === 'subtitle'
                    ? '字幕'
                    : src === 'webpage'
                      ? '页面正文与热评'
                      : src === 'douyin'
                        ? '抖音正文与语音转写'
                        : '语音转写'
                lines.push(`【${label}】\n${String(r.transcript.text).slice(0, 4000)}`)
              }
              if (r?.visual?.description) lines.push(`【画面描述】\n${r.visual.description}`)
              return { ok: true, message: lines.join('\n'), result: r }
            } catch (e: any) {
              return { ok: false, message: e?.message || '视频理解失败' }
            }
          },
        }),
      ]
    },
    ['video_understand'],
  )

  ctx.provide('video-understand', engine)
  return engine
}