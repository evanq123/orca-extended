import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const listingSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      modelId: z.string().trim().min(1),
      name: z.string().trim().optional(),
      description: z.string().trim().optional()
    })
  )
)

export function parseGeminiModelListing(stdout: string): AgentSessionModelOption[] {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    return []
  }
  const listing = listingSchema.safeParse(json)
  if (!listing.success) {
    return []
  }
  // The listing exposes ACP model ids, including Auto, but no configured selection.
  return listing.data.map(({ modelId, name, description }) => ({
    id: modelId,
    label: name || modelId,
    ...(description ? { description } : {}),
    isDefault: false,
    efforts: []
  }))
}
