'use client';

import { useRef, useState, type FormEvent } from 'react';
import { chatResponseSchema, type ChatReply, type ChatRequest } from '@/shared/chat-api-contract';
import GameRecommendation from './GameRecommendation';

const labels = {
  title: 'What can your group play?',
  label: 'Tell us about your group',
  followUpLabel: 'Message',
  placeholder: 'For example, 12 eight-year-olds in a classroom for 10 minutes',
  send: 'Send',
  sending: 'Sending…',
  error: 'Your message could not be sent. Please try again.',
  expired: 'The previous conversation ended. Tell us about the group to start a new one.',
  conversation: 'Conversation',
  you: 'Your request',
};

type Turn = ChatReply & { id: string; message: string };

// Keep the transcript and the server-issued identifier for this instance of the chat.
export default function Chat() {
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<'send' | 'expired' | null>(null);
  const pending = useRef<ChatRequest | null>(null);
  const sending = useRef(false);
  const isFirstRequest = turns.length === 0;

  // Send the new message with its conversation ID and handle a lost server session.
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
          // Reset the transcript and ID so the next message can start a fresh conversation.
          pending.current = null;
          setConversationId(undefined);
          setTurns([]);
          setMessage('');
          setError('expired');
          return;
        }
        throw new Error(`Chat request failed with status ${response.status}`);
      }

      // Keep the ID for follow-ups and add the turn to the transcript once the server answers.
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
        <h1 id="chat-title">{labels.title}</h1>

        <div className="turns" role="log" aria-label={labels.conversation}>
          {turns.map(({ id, message: question, answer, games, guidance }) => (
            <div className="turn" key={id}>
              <div className="message question">
                <span>{labels.you}</span>
                <p dir="auto">{question}</p>
              </div>
              <div className="message answer">
                <span>FunLab</span>
                {guidance.map(({ action, sourceTitle, sourceUrl }) => (
                  <div className="guidance-card" key={`${sourceUrl}\n${action}`}>
                    <p dir="auto">{action}</p>
                    <a className="guidance-source" href={sourceUrl} target="_blank" rel="noopener noreferrer">
                      Source: {sourceTitle}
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
                      <GameRecommendation key={game.id} game={game} hebrew={/\p{Script=Hebrew}/u.test(question)} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={sendMessage}>
          {isFirstRequest && <label htmlFor="message">{labels.label}</label>}
          <div className="composer">
            <input
              id="message"
              name="message"
              type="text"
              dir="auto"
              aria-label={isFirstRequest ? undefined : labels.followUpLabel}
              placeholder={isFirstRequest ? labels.placeholder : undefined}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              readOnly={isSending}
            />
            <button className="send" type="submit" disabled={isSending || !message.trim()}>
              {isSending ? labels.sending : labels.send}
            </button>
          </div>
          {error && <p className="error" role="alert">{error === 'expired' ? labels.expired : labels.error}</p>}
        </form>
      </section>
    </main>
  );
}
