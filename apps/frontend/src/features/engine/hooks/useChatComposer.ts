import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listAgents, agentKeys, type Agent } from '../api/agents';
import { chatPackKeys, type ConversationBinding } from '../api/chat-pack.js';
import { chatModelKeys, chatModelOf, type ChatModel } from '../api/engine.js';
import { listModels, providerKeys, useDefaultModel, modelOptionLabel, type ModelProvider } from '../../models';
import { useMachineChoiceLabel } from '../../machines';
import { postChannelMessage, channelAsksKoala, goesToKoala, rememberChannelAsks, listProjects, projectKeys } from '../../projects';
import { canOn } from '../../platform';
import { sentAttachment } from '../../files';
import { errorMessage } from '../../../api/client.js';
import { firstUnread, unreadOf } from '../../../shared/lib/unread.js';
import { useConversationAutoMode } from './useAutoMode.js';
import { useChatAttachments } from './useChatAttachments.js';
import type { useConversationTurn } from './useConversationTurn.js';
import type { ChatMessageRecord } from '../components/Chat/chat-stream.js';
import { chatProjectOf, composerModelLabel, packOption, sendKind } from '../lib/chat-composer';

export interface ChatComposerState {
  conv: ReturnType<typeof useConversationTurn>;
  binding?: ConversationBinding | undefined;
  channel: boolean;
  writes: boolean;
  externalConvId?: string | undefined;
  jumpToLatest: () => void;
}

export function useChatComposer({ conv, binding, channel, writes, externalConvId, jumpToLatest }: ChatComposerState) {
  const { streaming, setError } = conv;
  const qc = useQueryClient();

  const chatProjectId = binding?.projectId ?? conv.activeConversation?.projectId;
  const projects = useQuery({ queryKey: projectKeys.list(), queryFn: () => listProjects<{ id: string; name: string; can?: readonly string[] | undefined }>(), enabled: Boolean(chatProjectId) });
  const chatProject = chatProjectId ? projects.data?.find((project) => project.id === chatProjectId) : undefined;
  const asks = writes || canOn(chatProject, 'ask');
  const posts = writes || (channel ? canOn(chatProject, 'message') : asks);
  const changesMessages = writes || canOn(chatProject, 'message');
  const attachments = useChatAttachments(chatProjectId ? chatProjectOf(chatProjectId, chatProject, { pending: projects.isPending, failed: projects.isError ? errorMessage(projects.error) : undefined }) : undefined, conv.ensureConversation);

  const agentsRead = useQuery<Agent[]>({
    queryKey: agentKeys.all,
    queryFn: listAgents,
    enabled: writes,
  });
  const agents = agentsRead.data ?? [];
  const defaultRead = useDefaultModel(writes);
  const accountDefaultId = defaultRead.data?.defaultModelId ?? null;
  const modelsRead = useQuery<ModelProvider[]>({
    queryKey: providerKeys.list(),
    queryFn: listModels,
    staleTime: 5 * 60_000,
    enabled: writes,
  });
  const models = modelsRead.data ?? [];

  const runsOnRead = useQuery<ChatModel>({
    queryKey: chatModelKeys.of(conv.selectedAgentSlug, conv.pinnedModelId, accountDefaultId),
    queryFn: () => chatModelOf(conv.selectedAgentSlug, conv.pinnedModelId),
    enabled: writes,
  });
  const runsOn = runsOnRead.data;
  const runsOnId = runsOn && 'modelId' in runsOn ? runsOn.modelId : undefined;
  const cannotRun = runsOn && 'problem' in runsOn ? runsOn.problem : undefined;
  const runsOnMachine = useMachineChoiceLabel(runsOnId);
  const machineLabel = runsOnMachine.label;
  const unread = firstUnread(unreadOf({ agents: agentsRead, models: modelsRead, 'default model': defaultRead, 'chat model': runsOnRead }), runsOnMachine.unread);
  const selectedAgent = agents.find((a) => a.slug === conv.selectedAgentSlug);
  const activePack = packOption(selectedAgent);
  const effectiveModel = models.find((m) => m.id === runsOnId);
  const modelLabel = runsOn && composerModelLabel(machineLabel, effectiveModel ? modelOptionLabel(effectiveModel) : undefined, runsOnId);
  const toolCount = selectedAgent?.tools.length;

  const [askingKoala, setAskingKoala] = useState(() => Boolean(channel && externalConvId && channelAsksKoala(externalConvId)));
  const toggleAskingKoala = () => {
    const next = !askingKoala;
    setAskingKoala(next);
    if (conv.selectedConvId) rememberChannelAsks(conv.selectedConvId, next);
  };

  const askKoalaAbout = (message: ChatMessageRecord) => {
    if (streaming || !message.at) return;
    setError(null);
    jumpToLatest();
    void conv.sendConversationTurn(message.content, { asks: message.at });
  };

  const handleSend = (rawText: string) => {
    const text = rawText.trim();
    const ready = attachments.ready;
    const kind = sendKind({
      text,
      attachments: ready.length,
      streaming,
      uploading: attachments.uploading,
      held: attachments.held !== undefined,
      channel,
      conversationId: conv.selectedConvId,
      toKoala: goesToKoala(text, askingKoala),
    });
    if (kind === 'none') return;
    attachments.clear();

    setError(null);
    jumpToLatest();
    if (kind === 'post' && conv.selectedConvId) {
      const id = conv.selectedConvId;
      void postChannelMessage(id, text, ready.flatMap(sentAttachment))
        .then(() => qc.invalidateQueries({ queryKey: chatPackKeys.conversation(id) }))
        .catch((err: unknown) => setError(errorMessage(err)));
      return;
    }
    void conv.sendConversationTurn(text, { attachments: ready });
  };


  const autoMode = useConversationAutoMode(conv.selectedConvId, conv.activeConversation);
  const switchAutoMode = async (on: boolean) => {
    try {
      await autoMode.turnTo(on);
    } catch (err) {
      setError(`Auto mode could not be switched ${on ? 'on' : 'off'}: ${errorMessage(err)}`);
      return;
    }
    if (on) await Promise.all(conv.pendingApprovals.map((approval) => conv.decideApproval(approval, 'allow')));
  };

  return {
    posts,
    asks,
    changesMessages,
    approvesDesigns: canOn(chatProject, 'approve-designs'),
    attachments,
    activePack,
    modelLabel,
    runsOnId,
    cannotRun,
    toolCount,
    askingKoala,
    toggleAskingKoala,
    askKoalaAbout,
    handleSend,
    autoMode,
    switchAutoMode,
    unread,
  };
}
