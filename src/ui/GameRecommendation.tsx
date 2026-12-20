import type { GameCard } from '@/shared/chat-api-contract';
import GameFacts from './GameFacts';

const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : undefined;

export default function GameRecommendation({ game, hebrew }: { game: GameCard; hebrew: boolean }) {
  const { id, name, instructions, materials, environments, constraints, unmetPreferences, guideEvidence, showInstructions } = game;
  const firstSentence = sentences?.segment(instructions).containing(0)?.segment.trim();
  const preview = !showInstructions && firstSentence && firstSentence.length <= 160 && firstSentence !== instructions
    ? firstSentence : null;
  const disclosureLabel = hebrew ? 'איך משחקים?' : 'How to play';
  const pageLabel = hebrew ? 'לעמוד המשחק' : 'Open game page';

  return (
    <article className="game-card" aria-label={name}>
      <h2>{name}</h2>
      {preview && <p className="game-preview">{preview}</p>}
      <GameFacts game={game} equipment={materials && (materials.length ? materials.join(', ') : 'None')} />
      {!!environments?.length && <p className="game-note"><strong>Where</strong> {environments.join(', ')}</p>}
      {!!constraints?.length && <p className="game-note"><strong>Space requirements</strong> {constraints.join(', ')}</p>}
      {unmetPreferences.length > 0 && (
        <p className="game-note"><strong>Preferences to check</strong> {unmetPreferences.join(', ')}</p>
      )}
      <details className="game-instructions" open={showInstructions}>
        <summary aria-label={`${disclosureLabel} (${name})`} lang={hebrew ? 'he' : 'en'}>
          <span dir={hebrew ? 'rtl' : 'ltr'}>{disclosureLabel}</span>
        </summary>
        <p>{instructions}</p>
        {guideEvidence && <p className="game-evidence"><strong>Rule supporting the guide recommendation</strong> “{guideEvidence}”</p>}
        <a
          className="game-page-link"
          href={`/games/${encodeURIComponent(id)}`}
          target="_blank"
          rel="noopener"
          lang={hebrew ? 'he' : 'en'}
          dir={hebrew ? 'rtl' : 'ltr'}
          aria-label={`${pageLabel} (${hebrew ? 'נפתח בלשונית חדשה' : 'opens in a new tab'})`}
        >
          {pageLabel}
        </a>
      </details>
    </article>
  );
}
