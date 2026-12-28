export const maxGamesPerReply = 3;

export function guidanceCardKey({ sourceUrl, excerpt }: { sourceUrl: string; excerpt: string }) {
  return `${sourceUrl}\n${excerpt}`;
}
