import type { GameCard } from '@/shared/chat-api-contract';

function describeRange(range: { min: string | number | null; max: string | number | null } | null, unit = '') {
  if (!range) return null;
  const { min, max } = range;
  if (min != null && max != null) return min === max ? `${min}${unit}` : `${min}–${max}${unit}`;
  if (min != null) return `Minimum ${min}${unit}`;
  if (max != null) return `Maximum ${max}${unit}`;
  return null;
}

type GameFactFields = Pick<GameCard, 'durationMinutes' | 'participantCount' | 'recommendedAge' | 'recommendedGrades'>;

export default function GameFacts({ game, equipment }: { game: GameFactFields; equipment?: string | null }) {
  const ages = describeRange(game.recommendedAge);
  const facts = [
    ['Time', describeRange(game.durationMinutes, ' min')],
    ['Players', describeRange(game.participantCount)],
    ages ? ['Ages', ages] : ['Grades', describeRange(game.recommendedGrades)],
    ['Equipment', equipment],
  ].filter(([, value]) => value);

  if (!facts.length) return null;

  return (
    <dl className="game-facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
