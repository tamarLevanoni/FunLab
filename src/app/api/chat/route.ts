import { handleTurn } from '@/server/conversation';
import { chatRequestSchema } from '@/shared/contracts';

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const input = chatRequestSchema.safeParse(body);

  if (!input.success) {
    return Response.json({ error: 'A valid message is required.' }, { status: 400 });
  }

  return Response.json(handleTurn(input.data));
}
