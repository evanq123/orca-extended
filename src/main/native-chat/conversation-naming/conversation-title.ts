import type { AgentSessionJournalReads } from '../agent-session-journal/journal-reads'
import { firstStructuredAgentSessionPrompt } from '../../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { namingMessageText } from '../../../shared/source-control/ai/naming/naming-message-text'
import { conversationNameSeed } from '../../../shared/source-control/ai/generation/conversation-name-generation'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { chatNamingFailure } from '../../../shared/text-generation/chat-naming-failure-copy'
import type { StructuredChatNameGeneration } from './structured-chat-naming-types'

// Leave room for command-line quoting, the recipe and agent arguments on Windows.
const SECTION_LIMIT = 12000

function sections(messages: string[]): string[] {
  const result: string[] = []
  let section = ''
  for (let message of messages) {
    if (section && section.length + 1 + message.length > SECTION_LIMIT) {
      result.push(section)
      section = ''
    }
    while (message.length > SECTION_LIMIT) {
      const part = sliceAtCodeUnitLimit(message, SECTION_LIMIT)
      result.push(part)
      message = message.slice(part.length)
    }
    section += (section ? '\n' : '') + message
  }
  if (section) {
    result.push(section)
  }
  return result
}

export async function readNamingConversation(
  reads: Pick<AgentSessionJournalReads, 'contextFloor' | 'cursor' | 'visitItems'>
): Promise<string[]> {
  const end = await reads.cursor()
  const floor = await reads.contextFloor()
  const messages: string[] = []
  await reads.visitItems({ kinds: ['message'] }, (_id, sequence, body, _origin, item) => {
    if (
      sequence <= (floor?.sequence ?? 0) ||
      sequence > end.sequence ||
      !isRootAgentJournalItem(item) ||
      body.kind !== 'message' ||
      body.from ||
      body.command
    ) {
      return
    }
    if (body.role === 'user') {
      const text = firstStructuredAgentSessionPrompt([item], 'conversation')
      if (text) {
        messages.push(`User: ${text}`)
      }
    } else if (body.role === 'assistant') {
      const text = body.blocks
        .flatMap((block) => (block.type === 'text' ? [namingMessageText(block.text)] : []))
        .join('\n')
        .trim()
      if (text) {
        messages.push(`Assistant: ${text}`)
      }
    }
  })
  const current = await reads.cursor()
  const boundary = await reads.contextFloor()
  if (
    end.epoch !== current.epoch ||
    floor?.sequence !== boundary?.sequence ||
    floor?.epoch !== boundary?.epoch
  ) {
    return []
  }
  return messages
}

// Some providers cannot run a one-shot naming request without creating a visible new chat.
// Prefer a user sentence sharing terms with many turns, breaking ties toward newer requests.
function localTitle(messages: string[]): string | null {
  const terms = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))
  const counts = new Map<string, number>()
  for (const message of messages) {
    for (const term of terms(message.slice(message.indexOf(':') + 2))) {
      counts.set(term, (counts.get(term) ?? 0) + 1)
    }
  }
  let best = ''
  let score = -1
  for (const message of messages) {
    if (!message.startsWith('User: ')) {
      continue
    }
    for (const sentence of message.slice(6).split(/\n+|(?<=[.!?。])\s+/u)) {
      if (!sentence.trim()) {
        continue
      }
      const words = terms(sentence)
      let weight = 0
      for (const word of words) {
        weight += ((counts.get(word) ?? 1) - 1) * Math.min(word.length, 10)
      }
      const rank = weight / Math.sqrt(1 + words.size)
      if (rank >= score) {
        best = sentence
        score = rank
      }
    }
  }
  return conversationNameSeed(best || messages.at(-1)?.replace(/^Assistant: /, '') || '')
}

export async function nameConversation(
  messages: string[],
  generate: (section: string) => Promise<StructuredChatNameGeneration>,
  stillCurrent: () => boolean
): Promise<StructuredChatNameGeneration> {
  let parts = sections(messages)
  while (parts.length > 0) {
    const titles: string[] = []
    for (const part of parts) {
      if (!stillCurrent()) {
        return null
      }
      const result = await generate(part)
      if (!stillCurrent()) {
        return null
      }
      if (!result) {
        const name = localTitle(messages)
        return name ? { name } : chatNamingFailure('noName')
      }
      if ('error' in result || parts.length === 1) {
        return result
      }
      titles.push(`Section: ${result.name}`)
    }
    parts = sections(titles)
  }
  return chatNamingFailure('noName')
}
