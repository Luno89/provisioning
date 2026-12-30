import { Fragment, useState, useRef, useCallback, useEffect, useEffectEvent, useMemo, type ReactNode } from 'react';
import { ArrowDown, AlertTriangle, FolderOpen, X } from 'lucide-react';
import { useCan } from '../../platform';
import CollapsibleHistoryList from './CollapsibleHistoryList.js';
import AgentConfigDrawer from './AgentConfigDrawer.js';
import { ModelConfigDrawer } from '../../models';
import KoalaLoading from '../../../shared/components/KoalaLoading.js';
import ChatHero from './Chat/ChatHero.js';
import { ConversationContext } from './Chat/ConversationContext.js';
import ChatComposer from './Chat/ChatComposer.js';
import ChatMessageRow from './Chat/ChatMessageRow.js';
import { noticeRepeats } from './Chat/notice-repeats.js';
import ChatNotice, { type StoryAddress } from './Chat/ChatNotice.js';
import DocumentPanel from './DocumentPanel.js';
import type { FileArtifact } from './Chat/ChatToolCallCard.js';
import { SinceLastHereLine } from './Chat/SinceLastHereLine.js';
import { SoughtLine } from './Chat/SoughtLine.js';
import { TypingLine } from './Chat/TypingLine.js';
import { catchUpAsk } from '../lib/catch-up';
import { type ConversationBinding, type SinceLastHere } from '../api/chat-pack.js';
import { DesignCard, OpenedDesign, addressOf, designAt, useProjectDesigns } from '../../projects';
import { ChatFiles } from '../../files';
import { type ChatMessageRecord } from './Chat/chat-stream.js';
import { useChatScroll } from '../hooks/useChatScroll.js';
import { useConversationTurn } from '../hooks/useConversationTurn.js';
import McpServersMenu from './Chat/McpServersMenu.js';
import { useMcpServers } from '../hooks/useMcp.js';
import { ChatHeader, type ChatPageHeading } from './Chat/ChatHeader.js';
import { ChatCardMarker, ChatCards, type CardFocus } from './Chat/ChatCards.js';
import { ChatCardBody } from './Chat/ChatCardBody.js';
import { cardMarkers, isWaiting, type ChatCard } from './Chat/chat-cards.js';
import { useCardsLayout } from '../hooks/useCardsLayout.js';
import { useChatCards } from '../hooks/useChatCards.js';
import { useChatComposer } from '../hooks/useChatComposer.js';
import { useMessageChanges } from '../hooks/useMessageChanges.js';
import { useRoomRead } from '../hooks/useRoomRead.js';
import { useSayTyping } from '../hooks/useSayTyping.js';
import { useSoughtMessage } from '../hooks/useSoughtMessage.js';
import { useStoryChats } from '../hooks/useStoryChats.js';
import { useAskedStore } from '../stores/asked';
import { channelPlaceholder } from '../lib/chat-composer';
import { nothingRead, unreadOf } from '../../../shared/lib/unread.js';
import ReadFailed from '../../../shared/components/ReadFailed.js';

export type { ChatMessageRecord };

export interface ChatSurfaceProps {
  conversationId?: string | undefined;
  sessionId?: string | undefined;
  modelId?: string | undefined;
  initialMessages?: ChatMessageRecord[] | undefined;
  hideSidebar?: boolean | undefined;
  channel?: boolean | undefined;
  pinned?: boolean | undefined;
  intro?: ReactNode | undefined;
  onConversationChange?: ((conversationId: string | null) => void) | undefined;
  onOpenTree?: ((treeId: string) => void) | undefined;
  onOpenStory?: ((story: StoryAddress) => void) | undefined;
  binding?: ConversationBinding | undefined;
  page?: ChatPageHeading | undefined;
  onOpenStoryChat?: ((address: string) => void) | undefined;
}

export default function ChatSurface({
  conversationId: externalConvId,
  sessionId: externalSessionId,
  modelId,
  initialMessages = [],
  hideSidebar = false,
  channel = false,
  pinned = false,
  intro,
  onConversationChange,
  onOpenTree,
  onOpenStory,
  binding,
  page,
  onOpenStoryChat,
}: ChatSurfaceProps) {
  const [showHistory, setShowHistory] = useState(false);
  const [showPersonaDrawer, setShowPersonaDrawer] = useState(false);
  const [showModelDrawer, setShowModelDrawer] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [openDocument, setOpenDocument] = useState<FileArtifact | undefined>(undefined);
  const showDocument = useCallback((file: FileArtifact) => setOpenDocument(file), []);

  const writes = useCan()('use');
  const conv = useConversationTurn({
    externalConvId,
    externalSessionId,
    modelId,
    initialMessages,
    enabled: true,
    writes,
    onConversationChange,
    binding,
  });

  const { streaming, error, setError } = conv;
  const from = useChatCards(writes ? conv.selectedConvId : null, streaming, conv.pendingApprovals);
  const { mcp, cards } = from;
  const mcpServersRead = useMcpServers(writes);
  const mcpServers = mcpServersRead.data ?? [];
  const mcpServersUnread = unreadOf({ 'MCP servers': mcpServersRead });

  const renderedMessages = conv.renderedMessages;

  const {
    scrollRef,
    bottomAnchorRef,
    isAtBottom,
    setIsAtBottom,
    scrollToBottom,
    scrollToBottomInstant,
    handleFeedScroll,
  } = useChatScroll({
    dependencies: [
      conv.activeConversation?.messages,
      conv.localMessages,
      conv.liveState.live,
      conv.liveState.liveThinking,
      conv.liveState.tools,
      streaming,
    ],
  });

  const composerState = useChatComposer({
    conv,
    binding,
    channel,
    writes,
    externalConvId,
    jumpToLatest: () => {
      setIsAtBottom(true);
      requestAnimationFrame(scrollToBottomInstant);
    },
  });
  const messageChanges = useMessageChanges(conv.selectedConvId, setError);
  const { posts, asks, changesMessages, approvesDesigns, activePack, modelLabel, runsOnId, cannotRun, toolCount, askingKoala, toggleAskingKoala, askKoalaAbout, handleSend, autoMode, switchAutoMode } = composerState;
  const since = useRoomRead({ conversation: conv.activeConversation, fetching: conv.loadingConversation, atBottom: isAtBottom, onRefused: setError });
  const sought = useSoughtMessage({
    conversationId: conv.selectedConvId,
    messages: renderedMessages,
    reading: conv.loadingConversation || conv.activeConversation?.id !== conv.selectedConvId,
  });
  const leaveBottom = useCallback(() => setIsAtBottom(false), [setIsAtBottom]);
  const [typing, setTyping] = useState(false);
  useSayTyping(posts && conv.activeConversation?.projectId ? conv.activeConversation.id : undefined, typing);
  const askKoalaHere = (text: string) => {
    setError(null);
    setIsAtBottom(true);
    void conv.sendConversationTurn(text);
  };
  const catchUp = (missed: SinceLastHere) => askKoalaHere(catchUpAsk(missed, renderedMessages.find((message) => message.id === missed.messageId)?.content ?? ''));
  const projectId = conv.activeConversation?.projectId ?? binding?.projectId;
  const shown = useProjectDesigns(projectId);
  const roomDesigns = useMemo(() => shown.designs.filter((design) => design.conversationId === conv.selectedConvId).map((design) => ({ design, at: designAt(design) })), [shown.designs, conv.selectedConvId]);
  const askedFor = useAskedStore((state) => state.asked?.conversationId);
  const askedHere = writes && !streaming && conv.selectedConvId !== null && askedFor === conv.selectedConvId ? conv.selectedConvId : undefined;
  const sendAsked = useEffectEvent((conversation: string) => {
    const text = useAskedStore.getState().take(conversation);
    if (text !== undefined) handleSend(text);
  });
  useEffect(() => {
    if (askedHere !== undefined) sendAsked(askedHere);
  }, [askedHere]);
  const chatAttachments = composerState.attachments;
  const storyChats = useStoryChats({ conversations: conv.conversations, reading: showHistory && onOpenStoryChat !== undefined });
  const unreads = [conv.conversationsUnread, composerState.unread, storyChats.unread, shown.unread, ...from.unreads].filter((unread) => unread !== undefined);
  const openPersonaDrawer = () => setShowPersonaDrawer(true);

  const isLoadingThread = conv.loadingConversation && renderedMessages.length === 0 && !streaming;
  const isConversationEmpty = renderedMessages.length === 0 && roomDesigns.length === 0 && !streaming && !isLoadingThread;

  const localFrom = renderedMessages.length - conv.localMessages.length;

  const rowRef = useRef<HTMLDivElement>(null);
  const cardsLayout = useCardsLayout(rowRef);
  const [cardsTab, setCardsTab] = useState<'chat' | 'cards'>('chat');
  const [cardFocus, setCardFocus] = useState<CardFocus | undefined>(undefined);
  const repeats = useMemo(() => noticeRepeats(renderedMessages), [renderedMessages]);
  const cardsAt = useMemo(() => cardMarkers(renderedMessages, cards), [renderedMessages, cards]);
  const designsAt = useMemo(() => cardMarkers(renderedMessages, roomDesigns), [renderedMessages, roomDesigns]);
  const [opened, setOpened] = useState<{ designId: string; optionId: string } | undefined>(undefined);
  const openedDesign = roomDesigns.find(({ design }) => design.id === opened?.designId)?.design;
  const designsAfter = (index: number): ReactNode => (designsAt.get(index) ?? []).map(({ design }) => (
    <DesignCard key={design.id} projectId={projectId!} design={design} approves={approvesDesigns} onOpen={(optionId) => setOpened({ designId: design.id, optionId })} onAsk={asks && !streaming ? askKoalaHere : undefined} />
  ));
  const waitingCards =cards.filter(isWaiting).length;
  const showing = cardsLayout === 'tab' && cards.length > 0 ? cardsTab : 'chat';
  const showCard = (id: string) => {
    setCardsTab('cards');
    setCardFocus((was) => ({ id, n: (was?.n ?? 0) + 1 }));
  };

  const renderCard = (card: ChatCard): ReactNode => (
    <ChatCardBody
      card={card}
      from={from}
      onOpenTree={onOpenTree}
      onOpenStory={onOpenStory}
      onApproval={(approval, decision) => void (decision === 'auto-chat' ? switchAutoMode(true) : conv.decideApproval(approval, decision))}
    />
  );

  const handleStop = () => conv.handleStop();

  const composer = (
    <ChatComposer
      onSend={handleSend}
      attachments={chatAttachments.attached}
      attachmentsHeld={chatAttachments.held}
      onRemoveAttachment={chatAttachments.remove}
      onAttach={chatAttachments.attach}
      onAttachLink={chatAttachments.attachLink}
      onAttachGif={(gif) => void chatAttachments.attachGif(gif)}
      onStop={handleStop}
      onTyping={setTyping}
      isStreaming={streaming}
      {...(writes ? {
        ...(activePack ? { activePack } : {}),
        onOpenPersonaDrawer: openPersonaDrawer,
        ...(toolCount !== undefined ? { toolCount } : {}),
        modelLabel,
        onOpenModelDrawer: () => setShowModelDrawer(true),
        answering: page !== undefined,
        ...(conv.selectedConvId && autoMode.on !== undefined ? { autoMode: { on: autoMode.on, switching: autoMode.switching, onToggle: () => void switchAutoMode(!autoMode.on) } } : {}),
      } : {})}
      {...(channel ? {
        placeholder: channelPlaceholder(askingKoala),
        channelAsk: { on: askingKoala, onToggle: toggleAskingKoala },
      } : {})}
    />
  );

  return (
    <div className="flex flex-col h-full min-h-0 w-full bg-[var(--bark-950,#090d0b)] text-slate-200 font-sans overflow-hidden">
      {opened && openedDesign && <OpenedDesign projectId={projectId!} design={openedDesign} optionId={opened.optionId} approves={approvesDesigns} edits={changesMessages} onClose={() => setOpened(undefined)} />}
      {(!(channel || pinned) || mcpServers.length > 0 || conv.selectedConvId) && (
      <ChatHeader
        page={page}
        hideSidebar={hideSidebar}
        showHistory={showHistory}
        onToggleHistory={() => setShowHistory(!showHistory)}
        selectedConvId={conv.selectedConvId}
        activeConversation={conv.activeConversation}
        conversations={conv.conversations}
        {...(channel || pinned ? {} : {
          onSelectConversation: (id: string) => {
            conv.setSelectedConvId(id);
            onConversationChange?.(id);
          },
        })}
        {...(channel || pinned ? {} : { onNewChat: () => conv.createMutation.mutate() })}
        isCreatingChat={conv.createMutation.isPending}
        actions={writes && conv.selectedConvId ? (
          <>
            <button
              type="button"
              aria-pressed={filesOpen}
              onClick={() => setFilesOpen((was) => !was)}
              title="Files in this chat"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-colors border cursor-pointer ${
                filesOpen
                  ? 'bg-[var(--bark-800,#1b2620)] text-emerald-300 border-emerald-500/50'
                  : 'bg-[var(--bark-950,#090d0b)] text-slate-300 border-[var(--bark-700,#24332b)] hover:text-white'
              }`}
            >
              <FolderOpen size={13} className={filesOpen ? 'text-emerald-400' : 'text-slate-400'} />
              <span className="hidden sm:inline">Files</span>
            </button>
            {mcpServersUnread && <ReadFailed unread={mcpServersUnread} />}
            {!nothingRead(mcpServersUnread) && (
              <McpServersMenu
                servers={mcpServers}
                enabled={conv.activeConversation?.mcpServers ?? []}
                busy={mcp.busy}
                onChoose={mcp.choose}
              />
            )}
          </>
        ) : undefined}
      />
      )}

      {unreads.length > 0 && (
        <div className="flex flex-col gap-1 px-4 py-2 border-b border-[var(--bark-800,#1b2620)]">
          {unreads.map((unread) => <ReadFailed key={unread.what} unread={unread} />)}
        </div>
      )}

      {cardsLayout === 'tab' && cards.length > 0 && (
        <div role="tablist" className="flex gap-1 px-3 pt-2 border-b border-[var(--bark-800,#1b2620)] bg-[var(--bark-950,#090d0b)]">
          {(['chat', 'cards'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={showing === tab}
              onClick={() => setCardsTab(tab)}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-[12px] border-b-2 -mb-px cursor-pointer ${showing === tab ? 'border-emerald-500 text-slate-100' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
            >
              {tab === 'chat' ? 'Chat' : 'Cards'}
              {tab === 'cards' && waitingCards > 0 && (
                <span className="rounded-full bg-amber-500/20 text-amber-200 px-1.5 text-[10px]" aria-label={`${waitingCards} waiting for you`}>{waitingCards}</span>
              )}
            </button>
          ))}
        </div>
      )}

      <div ref={rowRef} className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden relative">
        {!hideSidebar && (
          <CollapsibleHistoryList
            conversations={conv.conversations}
            activeId={conv.selectedConvId ?? undefined}
            isOpen={showHistory}
            onToggle={() => setShowHistory(false)}
            onSelect={(id) => {
              const place = onOpenStoryChat ? storyChats.placeOf(id) : { at: 'chat' as const };
              if (place.at === 'unknown') return;
              if (place.at === 'story') return onOpenStoryChat?.(place.address);
              conv.setSelectedConvId(id);
              onConversationChange?.(id);
            }}
            onNewChat={() => conv.createMutation.mutate()}
            onDelete={(id) => conv.deleteMutation.mutate(id)}
          />
        )}

        {showing === 'cards' && (
          <div className="flex-1 min-h-0 bg-[var(--bark-950,#090d0b)]">
            <ChatCards cards={cards} focus={cardFocus} render={renderCard} />
          </div>
        )}

        <div className={`flex-1 flex flex-col h-full min-h-0 overflow-hidden bg-[var(--bark-950,#090d0b)] relative ${showing === 'cards' ? 'hidden' : ''}`}>
          {isConversationEmpty ? (
            <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pb-6 flex flex-col justify-end items-center">
              <div className="w-full max-w-3xl space-y-6">
                {intro ? (
                  <div className="text-center space-y-2 text-slate-400" data-testid="chat-intro">{intro}</div>
                ) : channel ? (
                  <div className="text-center space-y-2 text-slate-400" data-testid="channel-empty">
                    <p className="text-[14px] text-slate-200">This is the project&apos;s channel.</p>
                    <p className="text-[12px]">What happens to the project lands here: previews to look at, releases, trees that finish.</p>
                    {posts && <p className="text-[12px]">Write here to post a note for the project; start with @koala, or turn on Ask Koala below, to ask Koala.</p>}
                  </div>
                ) : (
                  <ChatHero
                    onSelectPrompt={(p) => handleSend(p)}
                    onOpenPersona={openPersonaDrawer}
                  />
                )}
                {writes && conv.selectedConvId && <ConversationContext conversationId={conv.selectedConvId} channel={channel} />}
              </div>
            </div>
          ) : (
            <div
              ref={scrollRef}
              onScroll={handleFeedScroll}
              className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-2 relative"
            >
              <div className="max-w-4xl mx-auto w-full space-y-0 pb-36">
                {isLoadingThread && <KoalaLoading label="Fetching this conversation…" />}

                {sought && !sought.here && <SoughtLine key={sought.time} here={false} onShown={leaveBottom} />}

                {writes && conv.selectedConvId && <ConversationContext conversationId={conv.selectedConvId} channel={channel} />}

                {renderedMessages.length > 0 && (cardsAt.get(-1) ?? []).map((card) => <ChatCardMarker key={`${card.kind} ${card.id}`} card={card} onShow={showCard} />)}

                {designsAfter(-1)}

                {renderedMessages.map((msg, idx) => (
                  <Fragment key={idx}>
                    {sought?.here && msg.id === sought.messageId && <SoughtLine key={sought.time} here onShown={leaveBottom} />}
                    {since && msg.id === since.messageId &&<SinceLastHereLine since={since} busy={streaming} onCatchUp={asks ? () => catchUp(since) : undefined} />}
                    {msg.role === 'notice' && msg.notice
                      ? (repeats.get(idx) ?? 1) > 0 && <ChatNotice notice={msg.notice} at={msg.at} onOpenTree={onOpenTree} onOpenStory={onOpenStory} times={repeats.get(idx) ?? 1} onItsPage={Boolean(channel)} />
                      : (
                        <ChatMessageRow
                          message={msg}
                          conversationId={conv.selectedConvId ?? undefined}
                          packLabel={activePack?.label ?? ''}
                          onOpenDocument={showDocument}
                          {...(changesMessages && idx < localFrom ? { changes: messageChanges, own: msg.role === 'user' && msg.authorName === undefined } : {})}
                          {...(channel ? {
                            address: addressOf(msg, idx >= localFrom),
                            ...(asks && !streaming && msg.at && !msg.runId && !msg.deletedAt && idx < localFrom ? { onAskKoala: () => askKoalaAbout(msg) } : {}),
                          } : {})}
                        />
                      )}
                    {idx < renderedMessages.length - 1 && (cardsAt.get(idx) ?? []).map((card) => <ChatCardMarker key={`${card.kind} ${card.id}`} card={card} onShow={showCard} />)}
                    {designsAfter(idx)}
                  </Fragment>
                ))}

                {conv.answeringHidden && (
                  <p className="py-4 text-[13px] italic text-slate-500" data-testid="answering-hidden">Koala is answering about the project&apos;s builds, which your role does not show.</p>
                )}

                {streaming && (
                  <ChatMessageRow
                    message={{
                      role: 'assistant',
                      content: conv.liveState.live,
                      reasoning: conv.liveState.liveThinking,
                      toolCalls: conv.liveState.tools,
                    }}
                    packLabel={activePack?.label ?? ''}
                    isStreaming={true}
                    onOpenDocument={showDocument}
                  />
                )}

                {(cardsAt.get(renderedMessages.length - 1) ?? []).map((card) => <ChatCardMarker key={`${card.kind} ${card.id}`} card={card} onShow={showCard} />)}

                {error && (
                  <div className="w-full p-3 my-2 rounded-md bg-red-950/60 border border-red-500/50 text-red-300 font-sans text-xs flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AlertTriangle size={14} className="text-red-400 shrink-0" />
                      <span>{error}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setError(null)}
                      className="text-red-400 hover:text-red-200 cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                <div ref={bottomAnchorRef} className="h-4 w-full flex-none pointer-events-none" />
              </div>
            </div>
          )}

          <div className={isConversationEmpty
            ? 'flex-1 min-h-0 px-4 sm:px-6'
            : 'absolute bottom-0 left-0 right-0 pointer-events-none bg-gradient-to-t from-[var(--bark-950,#090d0b)] via-[var(--bark-950,#090d0b)]/95 to-transparent pt-8 pb-4 px-4 sm:px-8 z-20'}>
            {!isConversationEmpty && !isAtBottom && renderedMessages.length > 0 && (
              <div className="flex justify-center mb-2">
                <button
                  type="button"
                  onClick={scrollToBottom}
                  aria-label="Jump to latest"
                  className="pointer-events-auto flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--bark-900,#111814)] hover:bg-[var(--bark-800,#1b2620)] border border-slate-700 text-slate-300 text-xs shadow-md transition-colors cursor-pointer"
                >
                  <ArrowDown size={12} className="text-emerald-400" />
                  <span>Jump to latest</span>
                </button>
              </div>
            )}

            <div className={isConversationEmpty ? 'w-full max-w-3xl mx-auto' : 'max-w-4xl mx-auto pointer-events-auto'}>
              {conv.selectedConvId && <TypingLine conversationId={conv.selectedConvId} />}
              {posts && composer}
            </div>
          </div>
        </div>

        {filesOpen && conv.selectedConvId && (
          <aside
            aria-label="Files in this chat"
            className={cardsLayout === 'column'
              ? 'w-[18rem] shrink-0 order-last overflow-y-auto border-l border-[var(--bark-800,#1b2620)] bg-[var(--bark-950,#090d0b)] p-3'
              : 'max-h-64 shrink-0 order-first overflow-y-auto border-b border-[var(--bark-800,#1b2620)] bg-[var(--bark-950,#090d0b)] p-3'}
          >
            <ChatFiles conversationId={conv.selectedConvId} />
          </aside>
        )}

        {cardsLayout === 'column' && cards.length > 0 && (
          <aside className="w-[22rem] xl:w-[26rem] shrink-0 flex flex-col min-h-0 border-l border-[var(--bark-800,#1b2620)] bg-[var(--bark-950,#090d0b)]" aria-label="Cards">
            <header className="flex items-center justify-between px-4 py-2 border-b border-[var(--bark-800,#1b2620)] text-[12px] text-slate-300">
              <span>Cards</span>
              {waitingCards > 0 && <span className="text-amber-200">{waitingCards} waiting for you</span>}
            </header>
            <div className="flex-1 min-h-0">
              <ChatCards cards={cards} focus={cardFocus} render={renderCard} />
            </div>
          </aside>
        )}
      </div>

      {writes && <ModelConfigDrawer
        isOpen={showModelDrawer}
        onClose={() => setShowModelDrawer(false)}
        selectedModelId={conv.pinnedModelId}
        runsOnId={runsOnId}
        cannotRun={cannotRun}
        onSelectModel={conv.setPinnedModelId}
        reach={conv.modelReach}
        onReach={conv.setModelReach}
      />}

      {writes && <AgentConfigDrawer
        isOpen={showPersonaDrawer}
        onClose={() => setShowPersonaDrawer(false)}
        selectedAgentSlug={conv.selectedAgentSlug}
        onSelectAgent={conv.setSelectedAgentSlug}
      />}

      {openDocument && <DocumentPanel file={openDocument} onClose={() => setOpenDocument(undefined)} />}
    </div>
  );
}
