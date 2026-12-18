import { handleTurn } from '@/server/agent/funlab-agent';
import { chatRequestSchema } from '@/shared/chat-api-contract';

// Validate the HTTP request and translate the agent's outcome to an API response.
export async function POST(request: Request) {
  // Invalid JSON follows the same 400 path as a request with missing or invalid fields.
  const body: unknown = await request.json().catch(() => null);
  const input = chatRequestSchema.safeParse(body);

  if (!input.success) {
    return Response.json({ error: 'A valid message is required.' }, { status: 400 });
  }

  try {
    const result = await handleTurn(input.data);
    // Give the UI distinct outcomes so it can reset an expired chat and retry a busy one.
    switch (result.status) {
      case 'answered':
        return Response.json(result.response);
      case 'expired':
        return Response.json({ error: 'conversation_expired' }, { status: 404 });
      case 'busy':
        return Response.json({ error: 'conversation_busy' }, { status: 409 });
    }
  } catch {
    return Response.json({ error: 'chat_unavailable' }, { status: 503 });
  }
}
