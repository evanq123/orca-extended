import { isPlainRecord } from '../../validation/plain-record'

export type WorkerSelection = {
  model?: string
  effort?: string
  serviceTier?: 'fast' | 'priority'
  fastMode?: boolean
  thinking?: boolean
}
export type WorkerRuntime = WorkerSelection & { source: 'admitted' }
export type WorkerSettings = {
  requested?: WorkerSelection
  configured?: WorkerSelection
  runtime?: WorkerRuntime
}

export function workerSelection(
  value: unknown,
  omit?: WorkerSelection
): WorkerSelection | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const { model, effort } = value
  const selection: WorkerSelection = {}
  if (
    typeof model === 'string' &&
    model !== omit?.model &&
    /^[a-zA-Z0-9_./:@#+[\]-]{1,256}$/.test(model)
  ) {
    selection.model = model
  }
  if (
    typeof effort === 'string' &&
    effort !== omit?.effort &&
    /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(effort)
  ) {
    selection.effort = effort
  }
  if (
    (value.serviceTier === 'fast' || value.serviceTier === 'priority') &&
    value.serviceTier !== omit?.serviceTier
  ) {
    selection.serviceTier = value.serviceTier
  }
  for (const key of ['fastMode', 'thinking'] as const) {
    const raw = value[key]
    const choice = raw === 'true' ? true : raw === 'false' ? false : raw
    if (typeof choice === 'boolean' && choice !== omit?.[key]) {
      selection[key] = choice
    }
  }
  return Object.keys(selection).length ? selection : undefined
}

export function workerSettings(startOptions: unknown): WorkerSettings | undefined {
  if (!isPlainRecord(startOptions)) {
    return undefined
  }
  const launch = isPlainRecord(startOptions.launch) ? startOptions.launch : {}
  const configured = workerSelection(launch.effective)
  const requested = workerSelection(launch.requested, configured)
  const runtime = startOptions.runtime
  const ran =
    isPlainRecord(runtime) && runtime.source === 'admitted' ? workerSelection(runtime) : undefined
  if (!configured && !requested && !ran) {
    return undefined
  }
  return { requested, configured, runtime: ran ? { source: 'admitted', ...ran } : undefined }
}
