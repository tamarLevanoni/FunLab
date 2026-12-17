'use client';

import { useState, type FormEvent } from 'react';
import type { ChatRequest, ChatResponse } from '@/shared/contracts';

const copy = {
  he: {
    title: 'איזה משחק מתאים לקבוצה?',
    label: 'ספרו לנו על הקבוצה',
    placeholder: 'למשל, 12 ילדים בני 8 בכיתה, ל־10 דקות',
    send: 'שליחה',
    sending: 'שולח…',
    error: 'שליחת ההודעה נכשלה. אפשר לנסות שוב.',
    conversation: 'שיחה',
    you: 'הבקשה שלכם',
  },
  en: {
    title: 'What can your group play?',
    label: 'Tell us about your group',
    placeholder: 'For example, 12 eight-year-olds in a classroom for 10 minutes',
    send: 'Send',
    sending: 'Sending…',
    error: 'Your message could not be sent. Please try again.',
    conversation: 'Conversation',
    you: 'Your request',
  },
};

type Turn = {
  message: string;
  answer: string;
};

export default function Chat() {
  const [locale, setLocale] = useState<ChatRequest['locale']>('he');
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [hasError, setHasError] = useState(false);
  const labels = copy[locale];
  const otherLocale = locale === 'he' ? 'en' : 'he';

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || isSending) return;

    setIsSending(true);
    setHasError(false);

    try {
      const body: ChatRequest = { message: text, locale };
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        throw new Error(`Chat request failed with status ${response.status}`);
      }

      const reply: ChatResponse = await response.json();
      if (typeof reply?.answer !== 'string') {
        throw new Error('Chat response is missing an answer');
      }

      setTurns((previous) => [...previous, { message: text, answer: reply.answer }]);
      setMessage('');
    } catch {
      setHasError(true);
    } finally {
      setIsSending(false);
    }
  }

  return (
    <main className="shell" lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <header className="topbar">
        <span className="brand" lang="en">FunLab</span>
        <button className="language" type="button" lang={otherLocale} onClick={() => setLocale(otherLocale)}>
          {otherLocale === 'en' ? 'English' : 'עברית'}
        </button>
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
                <span lang="en">FunLab</span>
                <p dir="auto">{answer}</p>
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={sendMessage}>
          <label htmlFor="message">{labels.label}</label>
          <div className="composer">
            <input
              id="message"
              name="message"
              type="text"
              dir="auto"
              placeholder={labels.placeholder}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              readOnly={isSending}
            />
            <button className="send" type="submit" disabled={isSending || !message.trim()}>
              {isSending ? labels.sending : labels.send}
            </button>
          </div>
          {hasError && <p className="error" role="alert">{labels.error}</p>}
        </form>
      </section>
    </main>
  );
}
