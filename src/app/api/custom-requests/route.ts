// Return 501 until the approved-draft submission flow is implemented.
export function POST() {
  // TODO: Validate and save the approved draft using its stable draft ID.
  return Response.json({ error: 'Custom requests are not implemented yet.' }, { status: 501 });
}
