import { useMemo } from 'react'
import {
  AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_NAME_FROM_CONVERSATION_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { MobileNativeChatStructuredComposer } from '../native-chat/composer/commands/mobile-native-chat-structured-composer'

export function useMobileChatRename(
  controller: Pick<
    MobileSessionGroups,
    'connection' | 'selection' | 'sheets' | 'closeActions' | 'feedback'
  >,
  composer: MobileNativeChatStructuredComposer | null
): MobileNativeChatStructuredComposer | null {
  const { client } = controller.connection
  const t = useMobileTranslation()
  const tab = controller.selection.activeSessionTab
  const { setRenameTarget } = controller.sheets
  const { handleRename } = controller.closeActions
  const { showToast } = controller.feedback
  const rename = useOptionalRouteCapability(AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY)
  const auto = useOptionalRouteCapability(
    STRUCTURED_AGENT_SESSION_NAME_FROM_CONVERSATION_CAPABILITY
  )
  return useMemo<MobileNativeChatStructuredComposer | null>(() => {
    if (!composer || !rename || !client || tab?.type !== 'agent-session') {
      return composer
    }
    const target = { sessionId: tab.sessionId, title: tab.title }
    const failed = () =>
      showToast(
        t(
          'components.native-chat.rename.failed',
          'Could not rename this chat. Check your connection and try again.'
        ),
        3500
      )
    return {
      ...composer,
      rename(command) {
        switch (command.kind) {
          case 'empty':
            return t('components.native-chat.rename.empty', 'Enter a chat name.')
          case 'edit':
            setRenameTarget(target)
            break
          case 'name':
            void handleRename(command.name, undefined, target).catch(failed)
            break
          case 'auto':
            if (!auto) {
              return t(
                'components.native-chat.rename.update',
                'Update the chat host to use /rename auto.'
              )
            }
            void callAgentSession(client, 'agentSession.regenerateName', {
              sessionId: target.sessionId,
              conversation: true
            }).then((reply) => {
              if (!reply.accepted) {
                failed()
              }
            }, failed)
            break
        }
        return null
      }
    }
  }, [auto, client, composer, handleRename, rename, setRenameTarget, showToast, t, tab])
}
