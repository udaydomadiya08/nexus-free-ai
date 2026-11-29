import {
  AlertTriangle,
  Download,
  GitBranch,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { MarkdownView } from '../components/MarkdownView';
import { api, streamChatRequest } from '../lib/api';
import { BootstrapPayload, Conversation, RoutingStrategy } from '../shared/types';

interface ConversationsPageProps {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
  initialPrompt?: string | null;
  onClearInitialPrompt?: () => void;
}

export function ConversationsPage({
  data,
  onRefresh,
  initialPrompt,
  onClearInitialPrompt,
}: ConversationsPageProps) {
  const [activeId, setActiveId] = useState<string | null>(data.conversations[0]?.id ?? null);
  const [input, setInput] = useState('');
  const [strategy, setStrategy] = useState<RoutingStrategy>(data.settings.defaultRoutingStrategy);
  const [preferredModelKey, setPreferredModelKey] = useState<string>('');
  const [attachments, setAttachments] = useState<
    Array<{ name: string; mimeType: string; sizeBytes: number; textPreview?: string }>
  >([]);

  const [streaming, setStreaming] = useState(false);
  const [streamBuffer, setStreamBuffer] = useState('');
  const [streamMeta, setStreamMeta] = useState<string | null>(null);
  const [resumedBanner, setResumedBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialPrompt) {
      setInput(initialPrompt);
      onClearInitialPrompt?.();
    }
  }, [initialPrompt, onClearInitialPrompt]);

  useEffect(() => {
    if (!activeId && data.conversations.length > 0) {
      setActiveId(data.conversations[0].id);
    }
  }, [activeId, data.conversations]);

  const activeConv: Conversation | undefined = data.conversations.find((c) => c.id === activeId);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConv?.messages.length, streamBuffer]);

  const handleNewConversation = async () => {
    const conv = await api.createConversation({
      title: 'New Conversation',
      strategy,
      preferredModelKey: preferredModelKey || null,
    });
    setActiveId(conv.id);
    await onRefresh();
  };

  const handleBranch = async (upToMessageId?: string) => {
    if (!activeConv) return;
    const conv = await api.createConversation({
      title: `${activeConv.title.slice(0, 32)} (Branch)`,
      branchFromId: activeConv.id,
      upToMessageId,
      strategy,
    });
    setActiveId(conv.id);
    await onRefresh();
  };

  const handleDelete = async (id: string) => {
    await api.deleteConversation(id);
    if (activeId === id) {
      const next = data.conversations.find((c) => c.id !== id);
      setActiveId(next?.id ?? null);
    }
    await onRefresh();
  };

  const handleExport = () => {
    if (!activeConv) return;
    const md = activeConv.messages
      .map(
        (m) =>
          `## ${m.role === 'user' ? 'User' : `Assistant (${m.modelDisplay ?? 'NEXUS'})`}\n\n${m.content}\n`,
      )
      .join('\n---\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeConv.title.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text().catch(() => '');
    setAttachments((prev) => [
      ...prev,
      {
        name: file.name,
        mimeType: file.type || 'text/plain',
        sizeBytes: file.size,
        textPreview: text.slice(0, 8000),
      },
    ]);
    e.target.value = '';
  };

  const sendMessage = async (opts?: { regenerateFromMessageId?: string; overrideText?: string }) => {
    const payloadText = opts?.overrideText ?? input.trim();
    if (!payloadText && !opts?.regenerateFromMessageId) return;
    if (streaming) return;

    setStreaming(true);
    setStreamBuffer('');
    setResumedBanner(null);
    setErrorMsg(null);
    setStreamMeta('Routing across eligible zero-cost models...');
    if (!opts?.regenerateFromMessageId) {
      setInput('');
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const attachedNow = [...attachments];
    setAttachments([]);

    try {
      await streamChatRequest(
        {
          conversationId: activeConv?.id,
          message: opts?.regenerateFromMessageId ? undefined : payloadText,
          strategy,
          preferredModelKey: preferredModelKey || null,
          attachments: attachedNow.length > 0 ? attachedNow : undefined,
          regenerateFromMessageId: opts?.regenerateFromMessageId,
        },
        {
          onConversation: (info) => setActiveId(info.conversationId),
          onAttemptStarted: (info) => {
            setStreamMeta(
              `${info.modelDisplay} · ${info.providerName}${
                info.attemptNumber > 1 ? ` · Fallback #${info.attemptNumber}` : ''
              }`,
            );
          },
          onPartialInterrupted: (info) => {
            setResumedBanner(
              `Stream interrupted on ${info.failedModel} after ${info.preservedChars} chars. Resuming seamlessly on next eligible endpoint...`,
            );
          },
          onDelta: (delta) => setStreamBuffer((prev) => prev + delta),
          onDone: () => {
            setStreamBuffer('');
            setStreamMeta(null);
          },
          onError: (msg) => setErrorMsg(msg),
        },
        ctrl.signal,
      );
      await onRefresh();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Stream failed');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const eligibleModels = data.models.filter((m) =>
    data.settings.strictZeroCostMode ? m.freeVerified : true,
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 h-[calc(100vh-108px)] min-h-[620px] rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-[#232A36]">
      {/* Left Conversation History */}
      <aside className="lg:col-span-3 flex flex-col min-h-0 bg-[#0F1218]">
        <div className="flex items-center justify-between border-b border-[#232A36] px-3.5 py-3">
          <span className="text-xs font-semibold text-white">Conversations</span>
          <button
            type="button"
            onClick={handleNewConversation}
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#2563EB] whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {data.conversations.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-[#64748B]">
              No conversations yet. Send a message to start.
            </p>
          ) : (
            data.conversations.map((conv) => (
              <div
                key={conv.id}
                onClick={() => setActiveId(conv.id)}
                className={`group flex items-center justify-between gap-2 rounded-md px-3 py-2 text-xs cursor-pointer transition-colors ${
                  activeId === conv.id ? 'bg-[#1D2534] text-white' : 'text-[#9AA4B2] hover:bg-[#161C26] hover:text-white'
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{conv.title}</div>
                  <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
                    {conv.messages.length} msgs · {conv.strategy.replace('_', ' ')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDelete(conv.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 text-[#64748B] hover:text-red-400"
                  title="Delete conversation"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Main Conversation Stream */}
      <div className="lg:col-span-9 flex flex-col min-h-0">
        {/* Top Model / Strategy Switcher Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232A36] bg-[#11151D] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Routing strategy"
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as RoutingStrategy)}
              className="rounded border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-white focus:outline-none"
            >
              <option value="automatic">Strategy: Automatic</option>
              <option value="best_coding">Strategy: Best Free Coding</option>
              <option value="best_reasoning">Strategy: Best Reasoning</option>
              <option value="fastest">Strategy: Fastest</option>
              <option value="highest_context">Strategy: Highest Context</option>
              <option value="balanced">Strategy: Balanced</option>
              <option value="strict_free">Strategy: Strict Free</option>
              <option value="local_first">Strategy: Local First</option>
            </select>

            <select
              aria-label="Preferred model override"
              value={preferredModelKey}
              onChange={(e) => setPreferredModelKey(e.target.value)}
              className="rounded border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-white focus:outline-none max-w-[240px]"
            >
              <option value="">Auto-Select Best Eligible Model</option>
              {eligibleModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName} ({m.providerName})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            {activeConv && (
              <>
                <button
                  type="button"
                  onClick={() => handleBranch()}
                  className="flex items-center gap-1 rounded border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:text-white whitespace-nowrap shrink-0"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>Branch</span>
                </button>
                <button
                  type="button"
                  onClick={handleExport}
                  className="flex items-center gap-1 rounded border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:text-white whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Messages Viewport */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {(!activeConv || activeConv.messages.length === 0) && !streaming && (
            <div className="flex flex-col items-center justify-center h-full text-center max-w-lg mx-auto space-y-3">
              <h3 className="text-base font-semibold text-white">Multi-Provider Persistent Chat</h3>
              <p className="text-xs leading-relaxed text-[#8B95A7]">
                Switch routing strategies or models mid-conversation without losing normalized history. If any endpoint hits a 429 rate limit or drops mid-stream, NEXUS automatically continues on the next eligible free model.
              </p>
            </div>
          )}

          {activeConv?.messages.map((msg) => (
            <div key={msg.id} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-[#8B95A7]">
                  <span className="font-semibold text-white">
                    {msg.role === 'user' ? 'You' : msg.modelDisplay ?? 'NEXUS AI'}
                  </span>
                  {msg.providerName && (
                    <>
                      <span>·</span>
                      <span>{msg.providerName}</span>
                    </>
                  )}
                  {msg.latencyMs !== undefined && (
                    <>
                      <span>·</span>
                      <span className="font-mono tabular-nums">{msg.latencyMs}ms</span>
                    </>
                  )}
                  {msg.fallbackCount !== undefined && msg.fallbackCount > 0 && (
                    <>
                      <span>·</span>
                      <span className="text-amber-400 font-mono tabular-nums">
                        {msg.fallbackCount} fallback(s)
                      </span>
                    </>
                  )}
                  {msg.resumedFromPartial && (
                    <>
                      <span>·</span>
                      <span className="text-amber-300">Resumed partial stream</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {msg.role === 'assistant' && (
                    <button
                      type="button"
                      onClick={() => sendMessage({ regenerateFromMessageId: msg.id })}
                      className="flex items-center gap-1 text-[11px] text-[#8B95A7] hover:text-white"
                      title="Regenerate response"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Regenerate</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleBranch(msg.id)}
                    className="flex items-center gap-1 text-[11px] text-[#8B95A7] hover:text-white"
                    title="Branch conversation from here"
                  >
                    <GitBranch className="h-3 w-3" />
                    <span>Branch</span>
                  </button>
                </div>
              </div>

              <div
                className={`rounded-lg border p-4 ${
                  msg.role === 'user'
                    ? 'border-[#2A3342] bg-[#182030]'
                    : 'border-[#232A36] bg-[#10141C]'
                }`}
              >
                <MarkdownView content={msg.content} />
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-[#232A36] text-xs font-mono text-[#8B95A7]">
                    Attached: {msg.attachments.map((a) => a.name).join(' · ')}
                  </div>
                )}
              </div>

              {msg.role === 'assistant' && (msg.tokensReported || msg.tokensEstimated) && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-[#64748B]">
                  {msg.tokensReported ? (
                    <span>
                      Provider-reported: {msg.tokensReported.input} in / {msg.tokensReported.output} out tokens
                    </span>
                  ) : (
                    <span>
                      Estimated: {msg.tokensEstimated?.input} in / {msg.tokensEstimated?.output} out tokens
                    </span>
                  )}
                  {(msg.tokensEstimated?.savedByCompression ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span className="text-emerald-400">
                        {msg.tokensEstimated?.savedByCompression} est. tokens saved by compression
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}

          {streaming && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-[#93C5FD] font-mono">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span>{streamMeta ?? 'Streaming...'}</span>
              </div>
              {resumedBanner && (
                <div className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{resumedBanner}</span>
                </div>
              )}
              <div className="rounded-lg border border-[#232A36] bg-[#10141C] p-4">
                <MarkdownView content={streamBuffer || 'Waiting for first token...'} />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
              {errorMsg}
            </div>
          )}
          <div ref={scrollEndRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-[#232A36] bg-[#11151D] p-4 space-y-2.5">
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#93C5FD]">
              {attachments.map((a, i) => (
                <span key={i} className="flex items-center gap-1.5">
                  {a.name} ({Math.ceil(a.sizeBytes / 1024)} KB)
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, idx) => idx !== i))}
                    className="text-[#8B95A7] hover:text-white"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleFileAttach}
              className="hidden"
              accept=".txt,.md,.ts,.tsx,.js,.mjs,.json,.py,.rs,.css,.html"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-md border border-[#2A3342] bg-[#1A202B] p-2.5 text-[#9AA4B2] hover:text-white shrink-0"
              title="Attach source file"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder="Ask anything — NEXUS routes automatically across eligible free endpoints (Enter to send, Shift+Enter for newline)"
              className="flex-1 resize-none rounded-md border border-[#2A3342] bg-[#0B0D11] px-3.5 py-2.5 text-sm text-white placeholder-[#64748B] focus:border-[#3B82F6] focus:outline-none"
            />
            {streaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-red-500 whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void sendMessage()}
                disabled={!input.trim()}
                className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
