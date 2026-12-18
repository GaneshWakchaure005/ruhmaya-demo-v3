import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, Copy, ExternalLink, Plus, Sparkles, Square } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Configuration, Health, Model, Tier, Usage } from '../../api/models.js';
import { tierNames } from '../../api/modelLabels.js';
import { useData } from '../../api/useData.js';
import { money, number } from '../../../../shared/lib/format.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import './test-chat.css';

type Reply = { requestId: string; text: string | null; model?: string; usage: Usage };
type Turn = { prompt: string; reply: Reply };
type ChatMessage = { role: 'user' | 'assistant'; content: string };
const maxTurns = 16;
const freeRouterModelId = 'openrouter/free';
const suggestions = [
  'Explain a complex idea in simple terms',
  'Draft a concise product update',
  'Help me debug an API error'
];

export function TestChatPage({ api, configuration, initialTier }: { api: Api; configuration: Configuration; initialTier?: string | null }) {
  const textRoutes = configuration.routes.text;
  const configuredTiers = tierNames.filter(tier => !!textRoutes?.[tier]);
  const tier: Tier = configuredTiers.find(option => option === initialTier) ?? configuredTiers[0] ?? 'low';
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pendingPrompt, setPendingPrompt] = useState<string>();
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState<string>();
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController>(null);
  const action = useAction();
  const health = useData<Health>(api, '/health');
  const models = useData<Model[]>(api, '/models');

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const element = transcript.current;
    if (!element) return;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    });
  }, [turns, pendingPrompt, action.busy]);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = Math.min(element.scrollHeight, 180) + 'px';
  }, [draft]);

  const route = textRoutes?.[tier];
  const localMode = health.data?.mode === 'local';
  const freeModel = (models.data ?? []).find(item => item.id === freeRouterModelId && item.capabilities.includes('text'));
  const activeModelId = localMode ? route?.primary : freeRouterModelId;
  const activeModelLabel = localMode ? (route?.primary ?? 'Local simulator') : (freeModel?.name ?? 'Free Models Router');
  const modelReady = localMode || !!freeModel || !models.data;
  const canSend = !!route && modelReady && !!draft.trim() && turns.length < maxTurns && !action.busy;
  const showEmpty = turns.length === 0 && !pendingPrompt && !action.busy;

  function send() {
    if (!canSend || pending.current) return;
    const prompt = draft.trim();
    const messages = turns.flatMap<ChatMessage>(({ prompt, reply }) => [
      { role: 'user', content: prompt },
      ...(reply.text ? [{ role: 'assistant' as const, content: reply.text }] : [])
    ]);
    messages.push({ role: 'user', content: prompt });
    setPendingPrompt(prompt);
    setDraft('');
    const controller = new AbortController();
    pending.current = controller;
    void action.execute(async () => {
      try {
        const reply = await api<Reply>('/test-chat', { method: 'POST', signal: controller.signal, body: {
          tier, model: localMode ? undefined : freeRouterModelId, messages
        } });
        setTurns(previous => [...previous, { prompt, reply }]);
      } catch (error) {
        setDraft(current => current || prompt);
        if (!controller.signal.aborted) throw error;
      } finally {
        setPendingPrompt(undefined);
        pending.current = null;
      }
    });
  }

  function newChat() {
    pending.current?.abort();
    pending.current = null;
    setTurns([]);
    setPendingPrompt(undefined);
    setDraft('');
    input.current?.focus();
  }

  async function copy(reply: Reply) {
    if (!reply.text) return;
    try {
      await navigator.clipboard.writeText(reply.text);
      setCopied(reply.requestId);
      window.setTimeout(() => setCopied(current => current === reply.requestId ? undefined : current), 1600);
    } catch {
      // Clipboard access can be denied; the response remains selectable.
    }
  }

  return <div className="test-chat-shell">
    <header className="chat-top">
      <div className="chat-top-route">
        {route ? <><span className="chat-status-dot"/><span className="mono">{activeModelId}</span></> : 'No text route configured'}
      </div>
      <div className="chat-top-title"><span className="chat-brand-mark"><Sparkles size={15}/></span>PsetuP</div>
      <button type="button" className="chat-new" onClick={newChat} disabled={(!turns.length && !draft) || action.busy}>
        <Plus size={16}/><span>New chat</span>
      </button>
    </header>

    <div ref={transcript} className="chat-body" role="log" aria-live="polite" aria-label="Conversation">
      {showEmpty ? <div className="chat-empty">
        <div className="chat-empty-mark"><Sparkles size={24}/></div>
        {route ? <>
          <h2>How can I help?</h2>
          <p>{localMode
            ? 'Send a message through the local simulator text route using your global limits and capture policy.'
            : 'Send a message through OpenRouter’s Free Models Router (openrouter/free). Test chat uses your tier policy and global capture rules.'}</p>
          <div className="chat-suggestions">
            {suggestions.map(suggestion => <button type="button" className="chat-suggestion" key={suggestion}
              onClick={() => { setDraft(suggestion); input.current?.focus(); }}>{suggestion}</button>)}
          </div>
        </> : <>
          <h2>No text route configured</h2>
          <p>Choose a model for a text tier before sending a message.</p>
          <a className="chat-empty-link" href="#routes">Configure models &amp; tiers</a>
        </>}
      </div> : <div className="chat-thread">
        {turns.map(({ prompt, reply }) => <div className="chat-exchange" key={reply.requestId}>
          <div className="chat-row user"><div className="chat-bubble">{prompt}</div></div>
          <div className="chat-row assistant"><div className="chat-assistant">
            <div className="chat-copy">{reply.text ?? 'The model returned no text.'}</div>
            <div className="chat-actions">
              <button type="button" className="chat-action" onClick={() => void copy(reply)} aria-label={copied === reply.requestId ? 'Copied response' : 'Copy response'} title="Copy response">
                {copied === reply.requestId ? <Check size={16}/> : <Copy size={16}/>}
              </button>
              <a className="chat-action" href={'#requests?query=' + encodeURIComponent(reply.requestId)} aria-label="View request log" title="View request log">
                <ExternalLink size={16}/>
              </a>
              <span className="chat-meta">
                {reply.model && <span className="mono">{reply.model}</span>}
                {(reply.usage.inputTokens !== undefined || reply.usage.outputTokens !== undefined) &&
                  <span>{number(reply.usage.inputTokens)} in · {number(reply.usage.outputTokens)} out</span>}
                {reply.usage.reportedUsd !== undefined && <span>{money(reply.usage.reportedUsd)}</span>}
                {reply.usage.reportedUsd === undefined && reply.usage.estimatedUsd !== undefined && <span>{money(reply.usage.estimatedUsd)} est.</span>}
              </span>
            </div>
          </div></div>
        </div>)}
        {(pendingPrompt || action.busy) && <div className="chat-exchange">
          {pendingPrompt && <div className="chat-row user"><div className="chat-bubble">{pendingPrompt}</div></div>}
          {action.busy && <div className="chat-row assistant">
            <div className="chat-thinking" role="status"><span/><span/><span/><span className="chat-thinking-label">Thinking…</span></div>
          </div>}
        </div>}
      </div>}
    </div>

    <div className="chat-composer-wrap">
      {(action.error || models.error) && <div className="chat-error" role="alert">{action.error ?? models.error}</div>}
      {turns.length === maxTurns && <div className="chat-limit">Start a new chat to continue.</div>}
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); send(); }}>
        <button type="button" className="chat-plus" onClick={newChat} disabled={(!turns.length && !draft) || action.busy} aria-label="New chat" title="New chat">
          <Plus size={20}/>
        </button>
        <textarea ref={input} className="chat-input" rows={1} maxLength={25000} value={draft}
          disabled={!route || turns.length === maxTurns}
          placeholder={route ? 'Ask PsetuP' : 'Configure a text route to start'}
          aria-label="Message"
          onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        <div className="chat-composer-actions">
          <span className="chat-model-pill" title={activeModelId ?? activeModelLabel}>{activeModelLabel}</span>
          {action.busy
            ? <button type="button" className="chat-send chat-stop" onClick={() => pending.current?.abort()} aria-label="Stop generating" title="Stop generating"><Square size={15} fill="currentColor"/></button>
            : <button type="submit" className="chat-send" disabled={!canSend} aria-label="Send message" title="Send message"><ArrowUp size={19}/></button>}
        </div>
      </form>
      <p className="chat-disclaimer">Test chat can make mistakes. Verify important information.</p>
    </div>
  </div>;
}
