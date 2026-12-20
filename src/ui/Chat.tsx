'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { ChatRequest, ChatResponse } from '@/shared/chat-api-contract';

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

type Turn = {
  message: string;
  answer: string;
};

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

      const reply: ChatResponse & { error?: string } = await response.json();
      if (!response.ok) {
        if (response.status === 404 && reply?.error === 'conversation_expired') {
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

      if (typeof reply?.answer !== 'string' || typeof reply.conversationId !== 'string') {
        throw new Error('Chat response is missing an answer or a conversation ID');
      }

      // Keep the ID for follow-ups and add the turn to the transcript once the server answers.
      setConversationId(reply.conversationId);
      setTurns((previous) => [...previous, { message: text, answer: reply.answer }]);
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
          {turns.map(({ message: question, answer }, index) => (
            <div className="turn" key={index}>
              <div className="message question">
                <span>{labels.you}</span>
                <p dir="auto">{question}</p>
              </div>
              <div className="message answer">
                <span>FunLab</span>
                <p dir="auto">{answer}</p>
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
