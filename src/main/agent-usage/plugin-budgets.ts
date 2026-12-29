import type { PluginBudget, UsageEvent } from '#shared/plugins/workers/plugin-host-api-usage'

type Publisher = {
  pluginId: string
  view: PluginBudget
  from?: number
  until?: number
  epoch?: number
}
const publishers = new Map<string, Publisher>()
const history = new Map<string, { seq: number; event: UsageEvent }[]>()
let epoch = 0
let revision = 0
let cursor = 0
let notify = () => {}
export function observeBudgets(onChange: () => void) {
  notify = onChange
}
export function budgetSnapshots() {
  return Array.from(publishers.values(), ({ view, pluginId }) => ({ ...view, pluginId }))
}
function remove(provider: string) {
  publishers.delete(provider)
  history.delete(provider)
  notify()
}
export function clearPluginBudgets(pluginId: string) {
  for (const [key, state] of publishers) {
    if (state.pluginId === pluginId) {
      remove(key)
    }
  }
}
export function publishBudget(pluginId: string, view: PluginBudget) {
  const previous = publishers.get(view.provider)
  if (previous && previous.pluginId !== pluginId) {
    return false
  }
  if (view.status === 'off') {
    if (previous) {
      remove(view.provider)
    }
    return true
  }
  if (!previous && publishers.size >= 32) {
    return false
  }
  publishers.set(view.provider, { ...previous, pluginId, view })
  if (JSON.stringify(previous?.view) !== JSON.stringify(view)) {
    notify()
  }
  return true
}
export function invalidateActivitySource() {
  revision++
  history.clear()
  for (const p of publishers.values()) {
    delete p.from
    delete p.until
    delete p.epoch
  }
}
export function trackingRevision(provider: string) {
  const state = publishers.get(provider)
  return state && state.until && state.until > Date.now() ? state.epoch : undefined
}
export function observeUsage(provider: string, event: UsageEvent) {
  if (trackingRevision(provider) === undefined) {
    return
  }
  const rows = history.get(provider) ?? []
  rows.push({ seq: ++cursor, event })
  if (rows.length > 256) {
    rows.shift()
  }
  history.set(provider, rows)
}
export function readActivity(pluginId: string, provider: string, after: number) {
  const p = publishers.get(provider)
  if (!p || p.pluginId !== pluginId) {
    return null
  }
  if (!p.until || p.until <= Date.now()) {
    p.epoch = ++epoch
    p.from = cursor
    history.delete(provider)
  }
  p.until = Date.now() + 120000
  const rows = (history.get(provider) ?? [])
    .filter((r) => r.seq > Math.max(after, p.from ?? 0))
    .slice(0, 32)
  return { cursor: rows.at(-1)?.seq ?? cursor, revision, events: rows.map((r) => r.event) }
}
