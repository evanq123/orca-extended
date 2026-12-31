import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const provider = lazyZodSchema(() => z.string().regex(/^[a-z][a-z0-9-]{0,47}$/))
const count = lazyZodSchema(() => z.number().int().nonnegative())
const amount = lazyZodSchema(() => z.number().nonnegative().max(1e12))
const time = lazyZodSchema(() => count.max(8640000000000000))
const snapshot = lazyZodSchema(() =>
  z.strictObject({
    provider,
    status: z.enum(['off', 'connecting', 'waiting', 'ready', 'stale', 'error']),
    report: z
      .strictObject({
        cost: z.number().min(-1e12).max(1e12),
        target: z.number().positive().max(1e12),
        currency: z.string().regex(/^[A-Z]{3}$/),
        interval: z.iso.datetime({ offset: true }),
        published: z.iso.datetime({ offset: true }),
        received: time
      })
      .optional(),
    lastReceipt: time.optional(),
    repeat: z.boolean().optional(),
    error: z.string().max(500).optional(),
    turns: count.optional(),
    pricedTurns: count.optional(),
    estimatedUsd: amount.optional()
  })
)
const activity = lazyZodSchema(() =>
  z.object({
    cursor: count,
    revision: count,
    events: z
      .array(
        z.object({
          id: z.string().max(80),
          at: time,
          model: z.string().max(512),
          inputTokens: count.optional(),
          outputTokens: count.optional(),
          totalTokens: count.optional(),
          thoughtTokens: count.optional(),
          cachedReadTokens: count.optional(),
          steps: z
            .array(z.object({ used: count, chars: count }))
            .max(128)
            .optional()
        })
      )
      .max(32)
  })
)
export type PluginBudget = z.infer<typeof snapshot>
export type UsageEvent = z.infer<typeof activity>['events'][number]

export const PLUGIN_USAGE_API = {
  'usage.publishBudget': spec({
    since: 11,
    scope: 'desktop',
    surfaces: WORKER_ONLY,
    capability: 'usage:publish',
    mutation: false,
    summary:
      'Show a plugin-supplied monthly budget in desktop Usage. Publish off to clear it. An approved publisher runs in the background. Available on extended hosts only.',
    params: snapshot,
    result: lazyZodSchema(() => z.object({ ok: z.literal(true) }))
  }),
  'usage.readActivity': spec({
    since: 11,
    scope: 'desktop',
    surfaces: WORKER_ONLY,
    capability: 'usage:read',
    mutation: false,
    summary:
      'Poll local API usage for your active budget. Start with after 0 and advance to cursor. Stop tracking on source revision changes. No message content or raw session IDs.',
    params: lazyZodSchema(() => z.strictObject({ provider, after: count })),
    result: activity
  })
}
