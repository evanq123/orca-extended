import { describe, expect, it } from 'vitest'
import {
  getAgentSessionOptionCatalog,
  getAgentSessionOptionLaunchCatalog
} from '../agent-session-option-catalog'
import {
  OPENCLAUDE_SESSION_OPTION_CATALOG,
  OPENCODEX_SESSION_OPTION_CATALOG,
  externalLaunchCatalog,
  parseExternalCatalogModels
} from './agent-session-option-catalog-external'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import { externalAcpModels, parseTerminalLaunchCapabilities } from './external-model-discovery'
import { modelMenuOptions } from '../view/model-menu-options'
import { catalogModelsFromModelDiscovery } from '../../../native-chat/input/session-options/native-chat-discovered-catalog-models'
import { agentPickerModelFromCatalogModel } from '../../../agent-launch/picker/agent-launch-picker-catalog'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'

describe('external harness option catalogs', () => {
  it('keeps exact terminal arguments out of discrete ACP menus and rejects incomplete ranges', () => {
    const range = {
      min: 1,
      max: 100,
      step: 1,
      disabled: 0,
      default: 75,
      presets: { none: 0, high: 75 }
    }
    const model = {
      id: 'fixture',
      reasoning: { default: 'high', options: { none: {}, high: {} }, range }
    }
    const exact = { ...model, numeric_terminal_effort: true }
    const data = JSON.stringify({
      models: [
        exact,
        { ...model, id: 'old' },
        { ...exact, id: 'bad', reasoning: { ...model.reasoning, range: { ...range, step: 0 } } }
      ]
    })
    for (const agent of ['openclaude', 'qwen-code', 'openmuse'] as const) {
      const [row, old, bad] = externalAcpModels(agent, data)
      expect(row.terminalEffortRange?.default).toBe(75)
      expect(row.efforts.map((choice) => choice.value)).toEqual(['none', 'high'])
      expect(old.terminalEffortRange).toBeUndefined()
      expect(bad.terminalEffortRange).toBeUndefined()
      for (const effort of ['0', '37', '63', '100']) {
        const prefs = { model: 'fixture', effort }
        expect(checkAgentLaunchModelPreferences({ agent, surface: 'terminal', ...prefs })).toEqual({
          preferences: prefs
        })
        expect(resolveAgentSessionOptionLaunch(agent, prefs).args).toEqual([
          '--model',
          'fixture',
          '--effort',
          effort
        ])
        expect(
          checkAgentLaunchModelPreferences({ agent, surface: 'chat', ...prefs })
        ).toHaveProperty('refusal')
      }
      for (const effort of ['101', '-1', '1.5', '07']) {
        expect(
          checkAgentLaunchModelPreferences({ agent, surface: 'terminal', model: 'fixture', effort })
        ).toHaveProperty('refusal')
      }
    }
  })
  const sampleJson = JSON.stringify({
    selected: 'local/deepseek-v4',
    models: [
      {
        id: 'local/deepseek-v4',
        name: 'DeepSeek',
        context_window: 524288,
        available: true,
        kind: 'generation',
        reasoning: {
          default: 'high',
          options: { high: { description: 'Standard thinking' } }
        }
      },
      {
        id: 'remote/muse-1.5',
        name: 'Muse 1.5',
        context_window: 1048576,
        available: true,
        kind: 'generation',
        reasoning: {
          default: 'high',
          options: {
            low: { description: 'Low' },
            medium: { description: 'Medium' },
            high: { description: 'High' },
            xhigh: { description: 'Extra high' }
          }
        }
      },
      {
        id: 'remote/thinking-model',
        name: 'Thinking Model',
        context_window: 524288,
        available: true,
        kind: 'generation',
        reasoning: {
          default: 'thinking',
          options: {
            none: { description: 'No thinking' },
            thinking: { description: 'Thinking' }
          }
        }
      },
      {
        id: 'local/embed',
        available: true,
        kind: 'embedding'
      }
    ]
  })

  it('registers openclaude and opencodex catalogs with generic model discovery', () => {
    expect(getAgentSessionOptionCatalog('openclaude')).toBe(OPENCLAUDE_SESSION_OPTION_CATALOG)
    expect(getAgentSessionOptionCatalog('opencodex')).toBe(OPENCODEX_SESSION_OPTION_CATALOG)
    expect(getAgentSessionOptionLaunchCatalog('openclaude')?.listModels?.command).toContain(
      '--orca-models-json'
    )
    expect(getAgentSessionOptionLaunchCatalog('opencodex')?.listModels?.command).toContain(
      '--orca-models-json'
    )
  })

  it('preserves exact per-model reasoning levels and defaults in picker models', () => {
    const parsed = parseExternalCatalogModels(sampleJson)
    expect(parsed.map((m) => m.id)).toEqual([
      'local/deepseek-v4',
      'remote/muse-1.5',
      'remote/thinking-model'
    ])
    expect(parsed[0].isDefault).toBe(true)

    const discovered = catalogModelsFromModelDiscovery('openclaude', {
      success: true,
      catalogOrigin: 'probe',
      models: parsed
    })
    expect(discovered).not.toBeNull()
    const pickerRows = discovered!.map(agentPickerModelFromCatalogModel)
    expect(pickerRows[0].efforts.map((e) => e.value)).toEqual(['high'])
    expect(pickerRows[0].defaultEffort).toBe('high')
    expect(pickerRows[1].efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(pickerRows[1].defaultEffort).toBe('high')
    expect(pickerRows[2].efforts.map((e) => e.value)).toEqual(['none', 'thinking'])
    expect(pickerRows[2].defaultEffort).toBe('thinking')
  })

  it('keeps terminal flags separate from model rows and refuses incomplete or mistyped capabilities', () => {
    const flags = { model: true, effort: false }
    const parse = (terminal_launch: unknown) =>
      parseTerminalLaunchCapabilities(
        JSON.stringify({
          models: [{ id: 'item', terminal_launch: flags }],
          capabilities: { terminal_launch }
        })
      )
    expect(parse(undefined)).toBeNull()
    expect(parse({ model: true })).toBeNull()
    expect(parse({ model: true, effort: 'false' })).toBeNull()
    expect(parse(flags)).toEqual({ model: true, effort: false })
    expect(parseTerminalLaunchCapabilities('not JSON')).toBeNull()
  })

  it('keeps native Chat choices out of unverified terminal commands', () => {
    const model = '["llm","local/deepseek-v4"]'
    for (const effort of ['none', 'default']) {
      expect(
        checkAgentLaunchModelPreferences({ agent: 'dsh', surface: 'chat', model, effort })
      ).toEqual({
        preferences: { model, effort }
      })
    }
    expect(checkAgentLaunchModelPreferences({ agent: 'opencode2', effort: 'high' })).toMatchObject({
      refusal: { code: 'invalid_argument' }
    })
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'opencode2',
        model: 'llm/model',
        effort: 'default',
        surface: 'chat'
      })
    ).toEqual({ preferences: { model: 'llm/model', effort: 'default' } })
  })

  it('accepts only an explicit Fast capability on available generation models', () => {
    const listing = JSON.stringify({
      models: [
        { id: 'plain' },
        { id: 'malformed', fast_mode: 'true' },
        { id: 'disabled', available: false, fast_mode: true },
        { id: 'fast', fast_mode: true }
      ]
    })
    const models = externalAcpModels('opencodex', listing)
    expect(models.filter((row) => row.supportsFastMode).map((row) => row.id)).toEqual(['fast'])
    const choices = OPENCLAUDE_SESSION_OPTION_CATALOG.listModels!.parse(listing)
    expect(
      choices.flatMap((row) =>
        row.options.map((option) => [row.id, option.id, option.apply.launchArgs?.(true)])
      )
    ).toEqual([['fast', 'fastMode', ['--fast']]])
  })

  it('serializes CLI launch args for custom clients', () => {
    expect(OPENCLAUDE_SESSION_OPTION_CATALOG.modelApply.launchArgs?.('remote/muse-1.5')).toEqual([
      '--model',
      'remote/muse-1.5'
    ])
    expect(OPENCODEX_SESSION_OPTION_CATALOG.modelApply.launchArgs?.('remote/muse-1.5')).toEqual([
      '--model',
      'remote/muse-1.5'
    ])
    const openCodexEffort = OPENCODEX_SESSION_OPTION_CATALOG.unknownModelOptions?.[0]
    expect(openCodexEffort?.apply.launchArgs?.('xhigh')).toEqual([
      '-c',
      'model_reasoning_effort=xhigh'
    ])
    const vibeCatalog = externalLaunchCatalog('mistral-vibe')
    expect(vibeCatalog.modelApply.launchArgs?.('fixture/model')).toEqual([
      '--model',
      'fixture/model'
    ])
    expect(vibeCatalog.unknownModelOptions?.[0].apply.launchArgs?.('off')).toEqual([
      '--thinking',
      'off'
    ])
  })

  it('uses clean labels for DSH wire tuples while preserving wire ids', () => {
    const dshJson = JSON.stringify({
      selected: '["llm","local/vllm/qwen4"]',
      models: [
        {
          id: '["llm","local/vllm/qwen4"]',
          name: 'local/vllm/qwen4',
          context_window: 262144,
          available: true,
          kind: 'generation',
          reasoning: {
            default: 'high',
            options: {
              none: { description: 'Disable thinking' },
              low: { description: 'Brief thinking' },
              high: { description: 'Standard thinking' },
              xhigh: { description: 'Extended thinking' }
            }
          }
        },
        {
          id: '["llm","remote/vllm/model-b"]',
          context_window: 262144,
          available: true,
          kind: 'generation',
          reasoning: {
            default: 'thinking',
            options: {
              none: { description: 'Off' },
              medium: { description: 'Medium' },
              thinking: { description: 'Full thinking' }
            }
          }
        }
      ]
    })

    const parsed = externalAcpModels('dsh', dshJson)
    expect(parsed.map((model) => ({ id: model.id, label: model.label }))).toEqual([
      { id: '["llm","local/vllm/qwen4"]', label: 'local/vllm/qwen4' },
      { id: '["llm","remote/vllm/model-b"]', label: 'remote/vllm/model-b' }
    ])
    expect(parsed[0].efforts.map((effort) => effort.value)).toEqual(['off', 'low', 'high', 'xhigh'])
    expect(parsed[1].efforts.map((effort) => effort.value)).toEqual(['off', 'medium', 'high'])

    const unlistedMenu = modelMenuOptions(
      { origin: 'probe', fetchedAt: 0, models: parsed },
      {
        agent: 'dsh',
        surface: 'chat',
        seed: externalLaunchCatalog('dsh'),
        saved: { model: '["llm","local/retired-model"]' },
        newLaunch: true,
        seedsModel: true
      }
    )
    const modelDescriptor = unlistedMenu.descriptors.find((d) => d.id === 'model')
    const unlistedChoice =
      modelDescriptor?.kind.type === 'select'
        ? modelDescriptor.kind.choices.find(
            (choice) => choice.value === '["llm","local/retired-model"]'
          )
        : undefined
    expect(unlistedChoice?.label).toBe('local/retired-model')
  })

  it('maps wire efforts cleanly across external ACP agents and deduplicates Vibe efforts', () => {
    const matrixJson = JSON.stringify({
      models: [
        {
          id: 'fixture/thinking',
          available: true,
          kind: 'generation',
          reasoning: {
            default: 'thinking',
            options: { none: {}, off: {}, medium: {}, thinking: {} }
          }
        }
      ]
    })

    expect(externalAcpModels('qwen-code', matrixJson)[0].efforts.map((e) => e.value)).toEqual([
      'none',
      'off',
      'medium',
      'default'
    ])
    expect(externalAcpModels('mistral-vibe', matrixJson)[0].efforts.map((e) => e.value)).toEqual([
      'off',
      'medium',
      'high'
    ])
    expect(externalAcpModels('mistral-vibe', matrixJson)[0].defaultEffort).toBe('high')
    expect(externalAcpModels('openclaude', matrixJson)[0].efforts.map((e) => e.value)).toEqual([
      'none',
      'off',
      'medium',
      'thinking'
    ])
  })
})
