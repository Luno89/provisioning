import type { ModelReach } from '@koala/harness-types';
import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listChatConversations,
  getChatConversation,
  createChatConversation,
  deleteChatConversation,
  patchChatConversation,
  chatPackKeys,
  type ChatConversation,
  type ConversationBinding,
} from '../api/chat-pack.js';
import {
  startRun,
  cancelRun,
  approveRunCall,
  type EngineEvent,
  type StartedRun,
} from '../api/engine.js';
import { readTurn, TURN_LOG_CHANNEL } from '../api/turns';
import { createTurnFollower } from '../lib/turn-follower';
import type { TurnLogEntry } from '../types/turns';
import { emptyChatRenderState, type ChatRenderState } from '../lib/chat-unified-reducer.js';
import { useLiveTurnsStore, conversationTurnKey } from '../stores/live-turns.js';
import { useSocketEvent } from '../../platform';
import { errorMessage } from '../../../api/client.js';
import { unreadOf } from '../../../shared/lib/unread.js';
import { childEventToFrame, engineEventToFrame } from '../components/Chat/engine-event-frames.js';
import { planKeys } from '../../projects';
import { sentAttachment } from '../../files';
import type { MessageAttachment } from '../../files';
import { assistantMsgFromRenderState, type ChatMessageRecord } from '../components/Chat/chat-stream.js';
import { unsavedMessages } from '../lib/unsaved-messages';

const EMPTY_MESSAGES: ChatMessageRecord[] = [];

/**
 * The koala chat surface now drives an engine run per turn: POST /engine/runs starts it, the
 * run's events arrive in its turn log (TURN_LOG_CHANNEL), and engine-event-frames.ts translates them into
 * the UnifiedFrames this render state already understands.
 */
/** The agent slug every koala-chat turn runs on by default — the seed persona. */
const DEFAULT_CHAT_AGENT = 'koala';

/**
 * In-flight runs, by runId, at module scope. This is what a turn "is": a conversation key plus
 * a live-turn key, and it must survive the surface being navigated away from mid-turn (the old
 * code had the same shape as an orphaned SSE read feeding the module-level store). A remounted
 * surface re-attaches to it and keeps receiving frames.
 */
const liveRunsByRunId = new Map<string, { convId: string; key: string; path: string[] }>();

const PROPOSING = new Set(['propose_plan', 'propose_leaf_plan']);

const follower = createTurnFollower(readTurn);

const endedTurns = new Set<string>();

const forgetTurn = (key: string): void => {
  for (const [runId, entry] of liveRunsByRunId) if (entry.key === key) liveRunsByRunId.delete(runId);
};

export type ApprovalDecision = 'allow' | 'allow-for-run' | 'allow-in-chat' | 'decline';

export interface PendingApproval {
  runId: string;
  /** The engine's warn notice explaining what is being asked. */
  reason: string;
  callId: string;
  toolName?: string | undefined;
  args?: string | undefined;
}

export interface UseConversationTurnOptions {
  externalConvId?: string | undefined;
  externalSessionId?: string | undefined;
  modelId?: string | undefined;
  initialMessages?: ChatMessageRecord[] | undefined;
  enabled: boolean;
  writes: boolean;
  onConversationChange?: ((id: string | null) => void) | undefined;
  binding?: ConversationBinding | undefined;
}

export function useConversationTurn({
  externalConvId,
  modelId,
  initialMessages = EMPTY_MESSAGES,
  enabled,
  writes,
  onConversationChange,
  binding,
}: UseConversationTurnOptions) {
  const qc = useQueryClient();
  const [pickedConvId, setSelectedConvId] = useState<string | null>(externalConvId ?? null);
  const [seenExternalConvId, setSeenExternalConvId] = useState(externalConvId);
  if (externalConvId !== seenExternalConvId) {
    setSeenExternalConvId(externalConvId);
    setSelectedConvId(externalConvId ?? null);
  }

  const conversationsRead = useQuery<ChatConversation[]>({
    queryKey: chatPackKeys.conversations(),
    queryFn: listChatConversations,
    enabled: enabled && writes,
  });
  const conversations = useMemo(() => conversationsRead.data ?? [], [conversationsRead.data]);

  const autoConvId = enabled && !pickedConvId && !externalConvId ? conversations[0]?.id ?? null : null;
  const selectedConvId = pickedConvId ?? autoConvId;
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [localMessagesByConv, setLocalMessagesByConv] = useState<Record<string, ChatMessageRecord[]>>({});
  const keptMessages = (selectedConvId && localMessagesByConv[selectedConvId]) || EMPTY_MESSAGES;

  const appendLocalMessage = useCallback((convId: string, msg: ChatMessageRecord) => {
    setLocalMessagesByConv((prev) => ({ ...prev, [convId]: [...(prev[convId] ?? []), msg] }));
  }, []);

  const clearLocalMessages = useCallback((convId: string) => {
    setLocalMessagesByConv((prev) => {
      if (!(convId in prev)) return prev;
      const next = { ...prev };
      delete next[convId];
      return next;
    });
  }, []);

  const [unsavedModelPicks, setUnsavedModelPicks] = useState<Record<string, string | null>>({});
  // Same, per conversation, for the running agent. Absent (document) or null (picker) means the
  // default agent — 'koala'.
  const [unsavedAgentPicks, setUnsavedAgentPicks] = useState<Record<string, string | null>>({});
  const [unsavedReachPicks, setUnsavedReachPicks] = useState<Record<string, ModelReach>>({});

  // --- the in-flight engine run, and the approvals it asks for ----------------
  /** The run this instance started, so the steering buttons act on it. */
  const activeRunRef = useRef<{ runId: string; convId: string; key: string } | null>(null);
  /** Keys already settled, so a settle racing another settle (optimistic stop vs. the
   *  run.finished on its tail) cannot append the partial message twice. */
  const settledKeysRef = useRef<Set<string>>(new Set());
  /** Tool calls announced but not yet resulted — the pending-call one becomes the approval. */
  const pendingCallsRef = useRef<Map<string, { name: string; args: string }>>(new Map());
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);

  const liveTurnKey = enabled && selectedConvId ? conversationTurnKey(selectedConvId) : null;
  const currentTurn = useLiveTurnsStore((s) => (liveTurnKey ? s.turns[liveTurnKey] : undefined));
  const streaming = currentTurn?.status === 'streaming' || creatingConversation;
  const liveState: ChatRenderState = currentTurn?.renderState ?? emptyChatRenderState;

  const conversationRead = useQuery<ChatConversation | null>({
    queryKey: chatPackKeys.conversation(selectedConvId ?? ''),
    queryFn: () => (selectedConvId ? getChatConversation(selectedConvId) : null),
    enabled: enabled && Boolean(selectedConvId),
    staleTime: 30_000,
  });
  const { data: activeConversation, isFetching: loadingConversation } = conversationRead;
  const conversationsUnread = unreadOf({ conversations: conversationsRead, conversation: conversationRead });

  const localMessages = useMemo(
    () => unsavedMessages(activeConversation?.messages ?? [], keptMessages),
    [activeConversation, keptMessages],
  );

  useEffect(() => {
    if (autoConvId) onConversationChange?.(autoConvId);
  }, [autoConvId, onConversationChange]);

  const createMutation = useMutation({
    mutationFn: () => createChatConversation('New conversation', binding),
    onSuccess: (newConv) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      setSelectedConvId(newConv.id);
      setError(null);
      onConversationChange?.(newConv.id);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteChatConversation(id),
    onSuccess: (_, deletedId) => {
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      clearLocalMessages(deletedId);
      if (selectedConvId === deletedId) {
        const remaining = conversations.filter((c) => c.id !== deletedId);
        const nextId = remaining[0]?.id ?? null;
        setSelectedConvId(nextId);
        onConversationChange?.(nextId);
      }
    },
  });

  const conversationKey = activeConversation?.id ?? 'unsent';
  const pinnedModelId = conversationKey in unsavedModelPicks
    ? unsavedModelPicks[conversationKey]!
    : (activeConversation?.modelId ?? modelId ?? null);
  const setPinnedModelId = (id: string | null) =>
    setUnsavedModelPicks((prev) => ({ ...prev, [conversationKey]: id }));
  const modelReach: ModelReach = unsavedReachPicks[conversationKey] ?? activeConversation?.modelReach ?? 'handoffs';
  const setModelReach = (reach: ModelReach) =>
    setUnsavedReachPicks((prev) => ({ ...prev, [conversationKey]: reach }));
  const selectedAgentSlug = conversationKey in unsavedAgentPicks
    ? (unsavedAgentPicks[conversationKey] ?? DEFAULT_CHAT_AGENT)
    : (activeConversation?.agentSlug ?? DEFAULT_CHAT_AGENT);
  const setSelectedAgentSlug = (slug: string | null) =>
    setUnsavedAgentPicks((prev) => ({ ...prev, [conversationKey]: slug }));

  const { mutate: persistSelection, isPending: persistingSelection, isError: selectionRefused, variables: refusedSelection } = useMutation({
    mutationFn: (picks: { convId: string; modelId: string | null; agentSlug: string | null; modelReach: ModelReach }) =>
      patchChatConversation(picks.convId, { modelId: picks.modelId, agentSlug: picks.agentSlug, modelReach: picks.modelReach }),
    onSuccess: (_doc, picks) => {
      qc.setQueryData<ChatConversation | null>(chatPackKeys.conversation(picks.convId), (prev) =>
        (prev ? { ...prev, modelId: picks.modelId, agentSlug: picks.agentSlug, modelReach: picks.modelReach } : prev));
    },
    onError: (err) => setError(`Koala could not keep this chat's model and agent: ${errorMessage(err)}`),
  });
  useEffect(() => {
    const conv = activeConversation;
    if (!writes || !conv || persistingSelection) return;
    const docModel = conv.modelId ?? null;
    const localModel = pinnedModelId ?? null;
    const docAgent = conv.agentSlug ?? null;
    const localAgent = selectedAgentSlug ?? null;
    const docReach = conv.modelReach ?? 'handoffs';
    if (docModel === localModel && docAgent === localAgent && docReach === modelReach) return;
    const picks = { convId: conv.id, modelId: localModel, agentSlug: localAgent, modelReach };
    if (selectionRefused && JSON.stringify(refusedSelection) === JSON.stringify(picks)) return;
    persistSelection(picks);
  }, [writes, pinnedModelId, selectedAgentSlug, modelReach, activeConversation, persistingSelection, persistSelection, selectionRefused, refusedSelection]);

  // --- settling a turn -------------------------------------------------------
  const settleTurn = useCallback(
    (convId: string, key: string, runId: string, outcome: string, reason?: string, stoppedByUser = false) => {
      if (settledKeysRef.current.has(key)) return;
      settledKeysRef.current.add(key);

      const turn = useLiveTurnsStore.getState().turns[key];
      const state = turn?.renderState ?? emptyChatRenderState;
      const msg = assistantMsgFromRenderState(state);
      if (msg) {
        let note: string | undefined;
        if (stoppedByUser) note = 'Stopped';
        else if (outcome === 'interrupted') note = reason ?? 'The run stopped early';
        else if (outcome === 'failed') note = `Stopped early: ${reason ?? outcome}`;
        appendLocalMessage(convId, { ...msg, runId, ...(note ? { interruptedReason: note } : {}) });
      }

      useLiveTurnsStore.getState().finish(key, outcome === 'ok' || outcome === 'interrupted' ? 'done' : 'error');
      if (outcome === 'ok' || outcome === 'interrupted') setError(null);
      else setError(`Turn stopped: ${reason ?? outcome}`);

      void qc.invalidateQueries({ queryKey: chatPackKeys.conversation(convId) });
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
      setPendingApprovals([]);
    },
    [qc, appendLocalMessage],
  );

  const applyEvent = (event: EngineEvent) => {
    const active = liveRunsByRunId.get(event.runId);
    if (!active) {
      const parent = event.type === 'run.started' && event.parentRunId ? liveRunsByRunId.get(event.parentRunId) : undefined;
      if (event.type !== 'run.started' || !parent || !event.parentCallId) return;
      const path = [...parent.path, event.parentCallId];
      liveRunsByRunId.set(event.runId, { convId: parent.convId, key: parent.key, path });
      useLiveTurnsStore.getState().applyFrame(parent.key, { type: 'childStarted', payload: { path, runId: event.runId, agentId: event.agentId } });
      return;
    }

    if (event.type === 'tool.called') pendingCallsRef.current.set(event.callId, { name: event.name, args: event.args });
    if (event.type === 'tool.result') {
      if (PROPOSING.has(pendingCallsRef.current.get(event.callId)?.name ?? '')) void qc.invalidateQueries({ queryKey: planKeys.all });
      pendingCallsRef.current.delete(event.callId);
      setPendingApprovals((asking) => asking.filter((approval) => !(approval.runId === event.runId && approval.callId === event.callId)));
    }
    if (event.type === 'notice' && event.level === 'warn' && event.callId) {
      const call = pendingCallsRef.current.get(event.callId);
      const toolName = event.tool ?? call?.name;
      const approval: PendingApproval = {
        runId: event.runId,
        reason: event.message,
        callId: event.callId,
        ...(toolName ? { toolName } : {}),
        ...(call ? { args: call.args } : {}),
      };
      setPendingApprovals((asking) => [...asking.filter((other) => !(other.runId === approval.runId && other.callId === approval.callId)), approval]);
    }

    if (active.path.length > 0) {
      const mapped = childEventToFrame(event, active.path);
      if (mapped.kind === 'frame') useLiveTurnsStore.getState().applyFrame(active.key, mapped.frame);
      if (event.type === 'run.finished' || event.type === 'interrupted') liveRunsByRunId.delete(event.runId);
      return;
    }

    const mapped = engineEventToFrame(event);
    if (mapped.kind === 'frame') {
      useLiveTurnsStore.getState().applyFrame(active.key, mapped.frame);
    } else if (mapped.kind === 'ended') {
      forgetTurn(active.key);
      follower.forget(event.runId);
      endedTurns.add(event.runId);
      if (activeRunRef.current?.runId === event.runId) activeRunRef.current = null;
      settleTurn(active.convId, active.key, event.runId, mapped.outcome, mapped.reason);
    }
  };

  const applyRef = useRef<(event: EngineEvent) => void>(() => undefined);
  useEffect(() => { applyRef.current = applyEvent; });
  const apply = useCallback((entry: TurnLogEntry) => { for (const event of entry.events) applyRef.current(event); }, []);

  useSocketEvent<TurnLogEntry>(TURN_LOG_CHANNEL, (entry) => follower.receive(entry, apply));
  useSocketEvent<{ conversationId: string }>('conversation-notice', ({ conversationId }) => {
    void qc.invalidateQueries({ queryKey: chatPackKeys.conversation(conversationId) });
  });
  useSocketEvent<{ conversationId: string }>('conversation-message', ({ conversationId }) => {
    void qc.invalidateQueries({ queryKey: chatPackKeys.conversation(conversationId) });
  });

  useEffect(() => {
    for (const turnId of follower.followed()) void follower.catchUp(turnId, apply).catch((err) => setError(`Could not catch up on the turn: ${errorMessage(err)}`));
  }, [apply]);

  const liveTurnOf = activeConversation?.liveTurn?.runId;
  const liveTurnUnknown = activeConversation?.liveTurn?.unknown;
  useEffect(() => {
    const convId = activeConversation?.id;
    if (!enabled || !convId || !liveTurnOf || follower.following(liveTurnOf) || endedTurns.has(liveTurnOf)) return;
    const key = conversationTurnKey(convId);
    useLiveTurnsStore.getState().start(key);
    settledKeysRef.current.delete(key);
    pendingCallsRef.current = new Map();
    liveRunsByRunId.set(liveTurnOf, { convId, key, path: [] });
    activeRunRef.current = { runId: liveTurnOf, convId, key };
    void follower.follow(liveTurnOf, apply).catch((err) => setError(`Could not catch up on the turn: ${errorMessage(err)}`));
  }, [enabled, activeConversation?.id, liveTurnOf, apply]);

  // --- sending a turn ----------------------------------------------------------
  const madeConversationRef = useRef<Promise<string> | null>(null);
  useEffect(() => { madeConversationRef.current = null; }, [selectedConvId]);
  const ensureConversation = useCallback((): Promise<string> => {
    if (selectedConvId) return Promise.resolve(selectedConvId);
    if (madeConversationRef.current) return madeConversationRef.current;
    setCreatingConversation(true);
    const made = createChatConversation('New conversation', binding)
      .then((created) => {
        setSelectedConvId(created.id);
        onConversationChange?.(created.id);
        void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() });
        return created.id;
      })
      .catch((err: unknown) => {
        madeConversationRef.current = null;
        throw err;
      })
      .finally(() => setCreatingConversation(false));
    madeConversationRef.current = made;
    return made;
  }, [selectedConvId, binding, onConversationChange, qc]);

  const sendConversationTurn = async (text: string, options: { asks?: string | undefined; attachments?: MessageAttachment[] | undefined } = {}) => {
    let targetConvId: string;
    try {
      targetConvId = await ensureConversation();
    } catch (err) {
      setError(`Failed to create conversation: ${errorMessage(err)}`);
      return;
    }

    const key = conversationTurnKey(targetConvId);
    const messageId = crypto.randomUUID();
    const userMsg: ChatMessageRecord = {
      id: messageId,
      role: 'user',
      content: text,
      at: new Date().toISOString(),
      ...(options.attachments?.length ? { attachments: options.attachments } : {}),
    };
    if (!options.asks) appendLocalMessage(targetConvId, userMsg);
    useLiveTurnsStore.getState().start(key);
    settledKeysRef.current.delete(key);
    pendingCallsRef.current = new Map();

    let started: StartedRun;
    try {
      started = await startRun({
        agent: selectedAgentSlug,
        message: text,
        inputs: { conversationId: targetConvId },
        conversationId: targetConvId,
        ...(pinnedModelId ? { modelId: pinnedModelId, modelReach } : {}),
        ...(options.asks ? { asks: options.asks } : { messageId }),
        ...(options.attachments?.length ? { attachments: options.attachments.flatMap(sentAttachment) } : {}),
      });
      if (options.asks) void qc.invalidateQueries({ queryKey: chatPackKeys.conversation(targetConvId) });
    } catch (err) {
      const state = useLiveTurnsStore.getState().turns[key]?.renderState ?? emptyChatRenderState;
      const msg = assistantMsgFromRenderState(state);
      if (msg) appendLocalMessage(targetConvId, { ...msg, interruptedReason: `Stopped early: ${errorMessage(err)}` });
      setError(`Turn failed: ${errorMessage(err)}`);
      useLiveTurnsStore.getState().finish(key, 'error');
      void qc.invalidateQueries({ queryKey: chatPackKeys.conversation(targetConvId) });
      return;
    }

    activeRunRef.current = { runId: started.runId, convId: targetConvId, key };
    liveRunsByRunId.set(started.runId, { convId: targetConvId, key, path: [] });
    void follower.follow(started.runId, apply).catch((err) => setError(`Could not follow the turn: ${errorMessage(err)}`));
  };

  const handleStop = useCallback(() => {
    const active = activeRunRef.current;
    if (!active) return;
    activeRunRef.current = null;
    forgetTurn(active.key);
    follower.forget(active.runId);
    endedTurns.add(active.runId);
    // The run's own interrupted/run.finished events follow, but the turn is settled now so the
    // bubble stops immediately instead of waiting on the round-trip.
    settleTurn(active.convId, active.key, active.runId, 'interrupted', undefined, true);
    cancelRun(active.runId).catch((err) => setError(`Could not stop the run, unless it had already finished: ${errorMessage(err)}`));
  }, [settleTurn]);

  const decideApproval = useCallback(
    async (approval: PendingApproval, decision: ApprovalDecision) => {
      const same = (other: PendingApproval) => other.runId === approval.runId && other.callId === approval.callId;
      setPendingApprovals((asking) => asking.filter((other) => !same(other)));
      const allowed = decision !== 'decline';
      try {
        await approveRunCall(approval.runId, {
          callId: approval.callId,
          allowed,
          ...(decision === 'allow-for-run' ? { forRun: true } : {}),
          ...(decision === 'allow-in-chat' && selectedConvId && approval.toolName ? { conversationId: selectedConvId, tool: approval.toolName } : {}),
        });
      } catch (err) {
        setPendingApprovals((asking) => (asking.some(same) ? asking : [...asking, approval]));
        setError(`Approval could not be sent: ${errorMessage(err)}`);
      }
    },
    [selectedConvId],
  );

  const renderedMessages = useMemo(() => {
    if (!enabled) return EMPTY_MESSAGES;
    if (initialMessages.length > 0 && (!activeConversation || (activeConversation.messages?.length ?? 0) === 0)) {
      return [...initialMessages, ...localMessages];
    }
    const persisted = activeConversation?.messages ?? initialMessages;
    return [...persisted, ...localMessages];
  }, [enabled, activeConversation, initialMessages, localMessages]);

  return {
    selectedConvId,
    setSelectedConvId,
    conversations,
    conversationsUnread,
    activeConversation,
    loadingConversation,
    localMessages,
    renderedMessages,
    streaming,
    liveState,
    error: error ?? liveTurnUnknown ?? null,
    setError,
    pinnedModelId,
    setPinnedModelId,
    modelReach,
    setModelReach,
    selectedAgentSlug,
    setSelectedAgentSlug,
    createMutation,
    deleteMutation,
    sendConversationTurn,
    ensureConversation,
    handleStop,
    pendingApprovals,
    decideApproval,
  };
}