import type { ChatRequest, ChatResponse } from '@/shared/contracts';

export function handleTurn({ locale }: ChatRequest): ChatResponse {
  // TODO: Interpret the message and use the catalog to build the reply.
  return {
    answer: locale === 'he'
      ? 'ההודעה התקבלה בשרת. זוהי תשובת הדגמה.'
      : 'The server received your message. This is a demo reply.',
  };
}
