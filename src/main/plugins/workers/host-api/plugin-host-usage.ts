import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import { publishBudget, readActivity } from '../../../agent-usage/plugin-budgets'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

export const PLUGIN_USAGE_HANDLERS = {
  'usage.publishBudget': bind(
    PLUGIN_HOST_API['usage.publishBudget'],
    async (view, { pluginId, scope, services }) => {
      scope.assertActive()
      if (!services.statusBar || !publishBudget(pluginId, view)) {
        throw new PluginHostCallError(
          'unavailable',
          'Desktop budget provider unavailable or already in use'
        )
      }
      return { ok: true as const }
    }
  ),
  'usage.readActivity': bind(
    PLUGIN_HOST_API['usage.readActivity'],
    async ({ provider, after }, { pluginId, scope, services }) => {
      scope.assertActive()
      const result = services.statusBar && readActivity(pluginId, provider, after)
      if (!result) {
        throw new PluginHostCallError('unavailable', 'Publish a budget first')
      }
      return result
    }
  )
}
