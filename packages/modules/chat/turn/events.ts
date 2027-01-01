import { replySenders, replyAuthor, replySnapshot } from './reply-snapshot.ts'
import { finishTurn } from './finish-turn.ts'
import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { acceptInput } from './principals.ts'
import { taskStep } from '../subagent/round.ts'
import { acceptSupplement } from './options.ts'
import { stripImageNotes } from '../media/image-notes.ts'
import { recordSessionUsage } from '../../../../src/core/llm/usage/usage.ts'
import { withChatSettings } from '../context/settings.ts'
import { sessionKey, assistantReplyText, SOURCE_KIND } from '../context/context.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import { everyStepMode as everyStepOn, mergeStepText } from './steps.ts'
import { markerApplies } from '../../../../src/chat/reply/context/reply-marker.ts'

const hostNotices = new Set([
  'agent-instructions', 'chess-context', 'compact-basic', 'compact-checkpoint',
  'model-selection', 'plan-mode', 'ptc-mode', 'repeat-tool-reminder', 'runtime-context',
  'skill-catalog', 'time-context', 'tmux-context', 'user-approval',
])
const backgroundSources = new Set(['timer', 'job', 'cron', 'automation', 'schedule', 'scheduled-task'])

export function createTurnEvents({
  notifyFailure,
  recoverInput,
  refreshQueuedTools,
  closeGroupGate,
  isDisposed,
  sessionToChat,
  store,
  findSession,
  turnState,
  getConfig,
  log,
  chainSend,
  deliver,
  slowNoticeSent,
  clearSlowNotices,
  turnGuard,
  stopTyping,
  mounted,
  release,
  conversationArchive,
  sendChain,
  hooks,
}: any) {
  const { pnow, sessionPersona } = store
  const { clearRunning } = turnGuard

  function textOf(message) {
    if (!message || !Array.isArray(message.content)) return ''
    return message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
  }

  function onSessionEvent(session, event) {
    if (isDisposed()) return
    const key = sessionKey(session && session.id)

    const found = sessionToChat.has(key) ? null : findSession(key)
    const chatId = sessionToChat.get(key) || found?.chatId
    if (!chatId || !event) return
    recordSessionUsage(key, chatId, event)
    const run = turnState.get(key)?.runTarget ?? captureTarget(chatId).run
    const dispatch = () => run(() => personaScope.run(sessionPersona.get(key) || pnow(), () =>
      withChatSettings(chatId, () => onPersonaSessionEvent(key, chatId, event)),
    ))
    const policy = turnState.get(key)?.chatPolicy
    return policy ? chatPolicy.run(policy, dispatch) : dispatch()
  }

  function onPersonaSessionEvent(key, chatId, event) {
    const st = turnState.get(key) || { lastTurn: -1, text: '', senders: new Set() }
    turnState.set(key, st)
    function recordReceipt(id: string) {
      const namespace = st.archiveNamespace
      const persona = st.archivePersona
      const contextAt = st.archiveContextAt
      const enabled =
        namespace &&
        !st.suppressDelivery &&
        !chatId.startsWith('system:') &&
        getConfig().conversationContext?.enabled === true
      const speakerId = enabled ? st.archiveSelf || '' : ''
      return async (receipt) => {
        if (enabled && receipt?.sent && getConfig().conversationContext?.enabled === true) {
          try {
            await conversationArchive(namespace).append(chatId, {
              role: 'assistant',
              personaId: persona?.id,
              personaName: persona?.name,
              text: receipt.sent,
              id: key + ':' + id,
              contextAt,
              speakerId,
            })
          } catch (error) {
            log.warn('对话记忆保存失败：', error.message)
          }
        }
        return receipt
      }
    }

    function sendInterim(text: string, receipt: string, messageId: string | undefined) {
      const options = {
        sourceUserId: replyAuthor(st),
        sourceUserIds: replySenders(st),
        own: true,
        modelReply: true,
        interim: true,
        onDelivered: st.onDelivered,
        incomingReply: Boolean(st.turnToken),
        replyToken: replySnapshot(st.turnToken, st, messageId),
        quoteIds: st.quoteIds,
      }
      return chainSend(chatId, () => deliver(chatId, text, options), '分条发送出错：')
        .then(recordReceipt(receipt))
    }

    if (event.type === 'user/message') {
      const message = event.data?.message ?? event.data
      const source = event.data?.source ?? message?.source

      if (source?.kind === SOURCE_KIND) {
        const previousSource = st.messageId
        if (!acceptInput(st, message.id)) {
          if (!st.accepted) st.accepted = new Set()
          return
        }
        const token = st.turnToken
        if (token?.steerId && message.id === token.steerId) {
          token.steerId = undefined

          // 普通补充不撤销上一条已经生成的正文。撤回和更正才使旧稿失效。
          if (token.blocked) {
            acceptSupplement(token, token.steerVersion)
            st.toolPreface = null
          } else if (st.text && !st.system && !st.suppressDelivery && !chatId.startsWith('system:')) {
            const delivery = sendInterim(st.text, 'supplement:' + message.id, previousSource)
            st.toolPreface = { turn: st.lastTurn, delivery }
          }
          st.text = st.rawReplyText = st.toolText = ''
        }
        refreshQueuedTools?.(key)
        return
      }
      const kind = source?.kind
      if (hostNotices.has(kind)) return
      const background = backgroundSources.has(kind)
      if (kind && kind !== 'user' && !background && !source.principal && st.stagedInputs?.size &&
          !st.accepted?.size && !st.directOwner) return

      if (!st.accepted?.size) st.taskSourceId = undefined
      const operator = kind === 'user' && !source.principal
      if (operator) {
        st.messageId = undefined
        st.directOwner = true
        st.toolRound = Symbol()
        refreshQueuedTools?.(key)
        if (!st.senders.size) st.speakers = []
      }
      if (!operator && !st.system && (background || !st.accepted?.size)) {
        st.accepted = new Set()
        st.taskSourceId = undefined
        st.speakers = []
        st.directOwner = false
        st.senders = new Set()
        st.authoritySenders = undefined
        st.directRequester = null
        st.messageId = undefined
        st.toolRound = undefined
        refreshQueuedTools?.(key)
      }
      const direct = textOf(message)
      if (direct) {
        if (st.lastText) st.prevText = st.lastText
        st.lastText = direct.slice(-600)
      }
      return
    }
    if (event.type === 'assistant/message') {
      const d = event.data || {}
      if (d.interrupted || st.turnToken?.superseded || st.turnToken?.blocked) return

      const hasToolCall = Boolean(
        d.message?.content?.some((b) => b && (b.type === 'tool-call' || b.type === 'tool_use')),
      )
      const internal = st.system || st.suppressDelivery || chatId.startsWith('system:')
      const requireMarker = !internal && markerApplies(getConfig(), chatId)
      const fullBody = textOf(d.message)
      if (st.imageReview && !internal && !hasToolCall) st.imageNoteRaw = fullBody
      const body = internal ? fullBody : stripImageNotes(fullBody)
      const raw = internal
        ? hasToolCall
          ? ''
          : body
        : stripImageNotes(assistantReplyText(d.message, requireMarker))
      if (!internal && !hasToolCall && body) st.rawReplyText = body
      st.toolText = !internal && hasToolCall ? raw : ''

      if (hasToolCall) {
        st.sawToolCall = true
        if (st.taskRound?.closed) {
          st.toolText = ''
          taskStep(st, mounted?.get(key)?.agent, log)
          return
        }
        if (st.turnToken) {
          st.turnToken.usedTool = true
          if (
            d.message.content.some(
              (b) =>
                (b?.type === 'tool-call' || b?.type === 'tool_use') &&
                !['aura-tool-task', 'aura-tool-load_tools'].includes(b.name),
            )
          )
            st.turnToken.working = true
        }
      }


      if (internal) {
        if (st.lastTurn !== d.turn) st.text = ''
        st.lastTurn = d.turn
        if (raw) st.text = everyStepOn(getConfig().chat?.everyStep, st) ? raw : mergeStepText(st.text, raw)
        return
      }
      if (!raw) return
      // 仅对宿主重复上报的同一步事件去重，不根据气泡文字或相似度删消息。
      const previous = st.lastTurn === d.turn ? st.text || '' : ''
      if (st.lastTurn !== d.turn) st.replyEvents = undefined
      st.lastTurn = d.turn
      const id = d.message?.id || (hasToolCall && d.message.content.find(b =>
        (b?.type === 'tool-call' || b?.type === 'tool_use') && b.id)?.id)
      if (id || d.step != null) {
        const eventKey = JSON.stringify([id, d.step, raw])
        const seen = (st.replyEvents ??= new Set())
        if (seen.has(eventKey)) return
        seen.add(eventKey)
      }
      if (hasToolCall) {
        const delivery = sendInterim(previous + raw, 'preface:' + d.turn + ':' + d.step, st.messageId)
        st.toolPreface = { turn: d.turn, delivery }
        st.text = st.toolText = ''
      } else if (previous && everyStepOn(getConfig().chat?.everyStep, st)) {
        sendInterim(previous, 'step:' + d.turn + ':' + d.step, st.messageId)
        st.text = raw
      } else {
        st.text = previous + raw
      }
      return
    }
    return finishTurn({
      event, st, hooks, chatId, slowNoticeSent, key, clearSlowNotices, release, sessionPersona, pnow,
      clearRunning, stopTyping, log, recordReceipt, refreshQueuedTools, closeGroupGate, store,
      notifyFailure, recoverInput, deliver, sendChain,
    })
  }

  return { onSessionEvent }
}
