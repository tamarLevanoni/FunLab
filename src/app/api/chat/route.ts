import { runConversationTurn } from '@/server/temporal/client';
import { chatRequestSchema } from '@/shared/chat-api-contract';

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const input = chatRequestSchema.safeParse(body);

  if (!input.success) {
    return Response.json({ error: 'A valid message is required.' }, { status: 400 });
  }

  try {
    const { conversationId: existingId, turnId, message } = input.data;
    // A retry can find its workflow before the browser receives a conversation ID.
    const conversationId = existingId ?? turnId;
    const result = await runConversationTurn({ conversationId, turnId, message, startConversation: !existingId });
    switch (result.status) {
      case 'answered':
        return Response.json({ conversationId, ...result.reply });
      case 'expired':
        return Response.json({ error: 'conversation_expired' }, { status: 404 });
      case 'busy':
        return Response.json({ error: 'conversation_busy' }, { status: 409 });
    }
  } catch {
    return Response.json({ error: 'chat_unavailable' }, { status: 503 });
  }
}
