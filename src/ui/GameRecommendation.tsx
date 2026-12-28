import type { GameCard } from '@/shared/chat-api-contract';
import GameFacts from './GameFacts';

const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : undefined;

export default function GameRecommendation({ game }: { game: GameCard }) {
  const { id, name, instructions, materials, environments, constraints, fitNotes, showInstructions } = game;
  const firstSentence = sentences?.segment(instructions).containing(0)?.segment.trim();
  const preview = !showInstructions && firstSentence && firstSentence.length <= 160 && firstSentence !== instructions
    ? firstSentence : null;
  const disclosureLabel = 'How to play';
  const pageLabel = 'Open game page';

  return (
    <article className="game-card" aria-label={name}>
      <h2>{name}</h2>
      {preview && <p className="game-preview">{preview}</p>}
      <GameFacts game={game} equipment={materials && (materials.length ? materials.join(', ') : 'None')} />
      {!!environments?.length && <p className="game-note"><strong>Where</strong> {environments.join(', ')}</p>}
      {!!constraints?.length && <p className="game-note"><strong>Space requirements</strong> {constraints.join(', ')}</p>}
      {fitNotes.length > 0 && (
        <p className="game-note"><strong>Check before playing</strong> {fitNotes.join(' ')}</p>
      )}
      <details className="game-instructions" open={showInstructions}>
        <summary aria-label={`${disclosureLabel} (${name})`}>
          <span>{disclosureLabel}</span>
        </summary>
        <p>{instructions}</p>
        <a
          className="game-page-link"
          href={`/games/${encodeURIComponent(id)}`}
          target="_blank"
          rel="noopener"
          aria-label={`${pageLabel} (opens in a new tab)`}
        >
          {pageLabel}
        </a>
      </details>
    </article>
  );
}
