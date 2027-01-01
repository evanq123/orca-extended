import { constants } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { AcpHistoryProvider, CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import {
  ANTIGRAVITY_ACP_HOME,
  ANTIGRAVITY_HISTORY_ROOTS
} from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { acpHistoryFingerprint, grokTotals } from './acp-counters'
import { ANTIGRAVITY_CHAT_HOME_FOLDERS } from '../antigravity/chat/antigravity-chat-home'
import { antigravitySessionSlotRoots } from '../antigravity/sessions/antigravity-session-slot-paths'
import { isNativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'

const maxFileBytes = 64 * 1024 * 1024
const maxEvents = 250_000
const safeId = /^[a-zA-Z0-9_-]{1,128}$/
const counter = lazyZodSchema(() => z.number().int().nonnegative())
const timestamp = lazyZodSchema(() => z.iso.datetime({ offset: true }).transform(Date.parse))

const turnSchema = lazyZodSchema(() =>
  z.object({
    turnId: z.string().regex(/^[a-zA-Z0-9_:-]{1,256}$/),
    endedAt: timestamp,
    primaryModelId: z.string().optional()
  })
)
const sessionSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    turns: z.array(z.unknown()),
    session: z.object({ usageIsIncomplete: z.boolean().optional() }).optional()
  })
)
const stepSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('PLANNER_RESPONSE'),
    status: z.literal('DONE'),
    step_index: counter,
    created_at: timestamp,
    input_tokens: counter,
    output_tokens: counter,
    cache_read_tokens: counter.optional(),
    model: z.string().optional()
  })
)

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function stat(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
}

// Check each component below the configured root, including Windows junctions.
async function directory(root: string, parts: string[]) {
  let dir = root
  for (const name of ['', ...parts]) {
    dir = join(dir, name)
    const entry = await stat(dir)
    if (!entry || !entry.isDirectory() || entry.isSymbolicLink()) {
      return
    }
  }
  return dir
}

async function readFile(path: string): Promise<string | undefined> {
  const entry = await stat(path)
  if (!entry) {
    return
  }
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxFileBytes) {
    throw new Error('Unsafe usage file')
  }
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const before = await file.stat()
    if (
      !before.isFile() ||
      before.ino !== entry.ino ||
      before.dev !== entry.dev ||
      before.size !== entry.size ||
      before.nlink !== 1
    ) {
      throw new Error('Usage file changed')
    }
    const bytes = Buffer.alloc(before.size)
    let pos = 0
    while (pos < bytes.length) {
      const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) {
        throw new Error('Incomplete usage file')
      }
      pos += bytesRead
    }
    return bytes.toString('utf8')
  } finally {
    await file.close()
  }
}

type Totals = Pick<CodexEvent, 'input' | 'output' | 'cached' | 'cacheWrite' | 'reasoning' | 'model'>
type Add = (id: string, at: number, totals: Totals) => void

function grokTurns(text: string, session: string, add: Add) {
  const file = sessionSchema.safeParse(parse(text)).data
  if (!file || file.sessionId !== session || file.session?.usageIsIncomplete) {
    return false
  }
  let complete = true
  for (const raw of file.turns) {
    const turn = turnSchema.safeParse(raw).data
    const totals = turn && grokTotals(raw, turn.primaryModelId ?? null)
    if (
      !turn ||
      !totals ||
      (totals.cached ?? 0) + (totals.cacheWrite ?? 0) > totals.input ||
      (totals.reasoning ?? 0) > totals.output
    ) {
      complete = false
      continue
    }
    add(turn.turnId, turn.endedAt, totals)
  }
  return complete
}

function antigravitySteps(text: string, add: Add) {
  let complete = true
  for (const line of text.split('\n')) {
    if (!line.includes('"input_tokens"')) {
      continue
    }
    const raw = parse(line)
    if (!raw || typeof raw !== 'object') {
      complete = false
      continue
    }
    if (
      !('type' in raw) ||
      raw.type !== 'PLANNER_RESPONSE' ||
      !('status' in raw) ||
      raw.status !== 'DONE'
    ) {
      continue
    }
    const step = stepSchema.safeParse(raw).data
    if (!step) {
      complete = false
      continue
    }
    // CLI step cache reads may exceed input. Never add them to the reported token total.
    add(`step-${step.step_index}`, step.created_at, {
      input: step.input_tokens,
      output: step.output_tokens,
      cached: step.cache_read_tokens ?? null,
      cacheWrite: null,
      reasoning: null,
      model: step.model ?? null
    })
  }
  return complete
}

async function readAntigravity(session: string, add: Add) {
  const logs = await directory(session, ['.system_generated', 'logs'])
  if (!logs) {
    return true
  }
  // Each layout mirrors the same steps. Prefer the compact transcript without tool output.
  for (const name of ['transcript', 'transcript_full']) {
    const text = await readFile(join(logs, `${name}.jsonl`))
    if (text) {
      return antigravitySteps(text, add)
    }
  }
  for (const name of ['transcript', 'transcript_full']) {
    const dir = await directory(logs, ['chunks', name])
    if (!dir) {
      continue
    }
    let found = false
    let complete = true
    for await (const file of await opendir(dir)) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) {
        continue
      }
      const text = await readFile(join(dir, file.name))
      if (!text) {
        continue
      }
      found = true
      if (!antigravitySteps(text, add)) {
        complete = false
      }
    }
    if (found) {
      return complete
    }
  }
  return true
}

type UsageRoot = [root: string, parts: string[], kind?: 'slots']

export function savedUsageRoots(dir: string, provider: AcpHistoryProvider): UsageRoot[] {
  const home = homedir()
  if (provider === 'grok') {
    const grok = resolveAbsoluteDirOverride(process.env.GROK_HOME, join(home, '.grok'))
    return ['agent-host', 'agent-host-daemon'].map((name) => [grok, [name, 'sessions']])
  }
  const gemini = resolveAbsoluteDirOverride(process.env.GEMINI_HOME, join(home, '.gemini'))
  return [
    ...[...ANTIGRAVITY_HISTORY_ROOTS, ANTIGRAVITY_ACP_HOME].map((name): [string, string[]] => [
      gemini,
      [name, 'brain']
    ]),
    ...ANTIGRAVITY_CHAT_HOME_FOLDERS.map((name): UsageRoot => [
      dir,
      [name, ANTIGRAVITY_ACP_HOME, 'brain']
    ]),
    ...antigravitySessionSlotRoots(dir).map((path): UsageRoot => [
      dirname(path),
      [basename(path)],
      'slots'
    ])
  ]
}

// Enter only Orca's hashed slots and their transcript trees. Never recurse through a chat home.
async function* sessionDirectories(roots: UsageRoot[], failed: () => void): AsyncGenerator<string> {
  for (const [root, parts, kind] of roots) {
    try {
      const dir = await directory(root, parts)
      if (!dir) {
        continue
      }
      if (kind !== 'slots') {
        yield dir
        continue
      }
      for await (const slot of await opendir(dir)) {
        if (!slot.isDirectory() || !isNativeChatScratchFolderName(slot.name)) {
          continue
        }
        const brain = await directory(dir, [slot.name, 'brain']).catch(() => {
          failed()
        })
        if (brain) {
          yield brain
        }
      }
    } catch {
      failed()
    }
  }
}

export async function scanSavedUsage(
  provider: AcpHistoryProvider,
  roots: UsageRoot[],
  from: number,
  before: number,
  progress: (count: number) => void
) {
  const entries = new Map<string, CodexEvent | null>()
  let incomplete = false
  const directories = sessionDirectories(roots, () => {
    incomplete = true
  })
  for await (const dir of directories) {
    try {
      for await (const folder of await opendir(dir)) {
        if (!folder.isDirectory() || !safeId.test(folder.name)) {
          continue
        }
        const id = folder.name
        const session = acpHistoryFingerprint(provider, id)
        const add: Add = (turn, at, totals) => {
          if (
            at < from ||
            at >= before ||
            !Number.isFinite(at) ||
            !Number.isSafeInteger(totals.input + totals.output) ||
            totals.input + totals.output === 0
          ) {
            return
          }
          const key = acpHistoryFingerprint(provider, id, turn)
          const prior = entries.get(key)
          if (prior !== undefined) {
            if (
              prior &&
              (prior.at !== at ||
                prior.input !== totals.input ||
                prior.output !== totals.output ||
                prior.cached !== totals.cached ||
                prior.model !== totals.model ||
                prior.reasoning !== totals.reasoning ||
                prior.cacheWrite !== totals.cacheWrite)
            ) {
              entries.set(key, null)
              incomplete = true
            }
            return
          }
          if (entries.size >= maxEvents) {
            incomplete = true
            return
          }
          entries.set(key, {
            ...totals,
            key,
            at,
            session,
            root: session,
            project: null,
            account: null,
            tier: null,
            effort: null,
            agent: null,
            costUsd: null
          })
        }
        try {
          const path = await directory(dir, [id])
          if (!path) {
            continue
          }
          if (provider === 'grok') {
            const text = await readFile(join(path, 'usage.json'))
            if (text !== undefined && !grokTurns(text, id, add)) {
              incomplete = true
            }
          } else if (!(await readAntigravity(path, add))) {
            incomplete = true
          }
        } catch {
          incomplete = true
        } finally {
          progress(1)
        }
        if (entries.size >= maxEvents) {
          return { events: [...entries.values()].filter((e) => e !== null), incomplete: true }
        }
      }
    } catch {
      incomplete = true
    }
  }
  return { events: [...entries.values()].filter((e) => e !== null), incomplete }
}
