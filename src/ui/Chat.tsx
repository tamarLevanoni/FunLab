'use client';

import { useRef, useState, type FormEvent } from 'react';
import { chatResponseSchema, type ChatReply, type ChatRequest } from '@/shared/chat-api-contract';
import { guidanceCardKey } from '@/shared/chat-cards';
import GameRecommendation from './GameRecommendation';

type Turn = ChatReply & { id: string; message: string };

export default function Chat() {
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<'send' | 'expired' | null>(null);
  const pending = useRef<ChatRequest | null>(null);
  const sending = useRef(false);
  const isFirstRequest = turns.length === 0;

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || sending.current) return;

    sending.current = true;
    setIsSending(true);
    setError(null);

    try {
      const previous = pending.current;
      const body = previous?.message === text && previous.conversationId === conversationId
        ? previous
        : { message: text, conversationId, turnId: crypto.randomUUID() };
      pending.current = body;
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 404 && payload?.error === 'conversation_expired') {
          pending.current = null;
          setConversationId(undefined);
          setTurns([]);
          setMessage('');
          setError('expired');
          return;
        }
        throw new Error(`Chat request failed with status ${response.status}`);
      }

      const { conversationId: nextConversationId, ...reply } = chatResponseSchema.parse(payload);
      setConversationId(nextConversationId);
      setTurns((previous) => [...previous, { id: body.turnId, message: text, ...reply }]);
      setMessage('');
      pending.current = null;
    } catch {
      setError('send');
    } finally {
      sending.current = false;
      setIsSending(false);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <span className="brand">FunLab</span>
      </header>

      <section className="chat" aria-labelledby="chat-title">
        <h1 id="chat-title">What can your group play?</h1>

        <div className="turns" role="log" aria-label="Conversation">
          {turns.map(({ id, message: question, answer, games, guidance }) => (
            <div className="turn" key={id}>
              <div className="message question">
                <span>Your request</span>
                <p dir="auto">{question}</p>
              </div>
              <div className="message answer">
                <span>FunLab</span>
                {guidance.map((tip) => (
                  <div className="guidance-card" key={guidanceCardKey(tip)}>
                    <p dir="auto">{tip.excerpt}</p>
                    <a className="guidance-source" href={tip.sourceUrl} target="_blank" rel="noopener noreferrer">
                      Source: {tip.sourceTitle}
                    </a>
                  </div>
                ))}
                {answer && <p dir="auto">{answer}</p>}
                {games.length > 0 && (
                  <div
                    className={games.length > 1 ? 'game-cards game-cards-row' : 'game-cards'}
                    role="region"
                    aria-label="Games"
                    tabIndex={games.length > 1 ? 0 : undefined}
                  >
                    {games.map((game) => (
                      <GameRecommendation key={game.id} game={game} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={sendMessage}>
          {isFirstRequest && <label htmlFor="message">Tell us about your group</label>}
          <div className="composer">
            <input
              id="message"
              name="message"
              type="text"
              dir="auto"
              aria-label={isFirstRequest ? undefined : 'Message'}
              placeholder={isFirstRequest ? 'For example, 12 eight-year-olds in a classroom for 10 minutes' : undefined}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              readOnly={isSending}
            />
            <button className="send" type="submit" disabled={isSending || !message.trim()}>
              {isSending ? 'Sending…' : 'Send'}
            </button>
          </div>
          {error && <p className="error" role="alert">{error === 'expired'
            ? 'The previous conversation ended. Tell us about the group to start a new one.'
            : 'Your message could not be sent. Please try again.'}</p>}
        </form>
      </section>
    </main>
  );
}
