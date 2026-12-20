import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { materialLabels } from '@/server/agent/format-answer';
import { findGameRules } from '@/server/services/catalog-service';
import CopyGameLink from '@/ui/CopyGameLink';
import GameFacts from '@/ui/GameFacts';

type GamePageProps = { params: Promise<{ id: string }> };

const readGame = cache(async (id: string) => {
  if (!id || id.trim() !== id) notFound();
  const game = await findGameRules({ activityId: id });
  if (!game) notFound();
  return game;
});

export async function generateMetadata({ params }: GamePageProps): Promise<Metadata> {
  const { id } = await params;
  const { name } = await readGame(id);
  const title = `${name} | FunLab`;
  const description = `How to play ${name}, what equipment to bring, and what space you need.`;
  return { title, description, openGraph: { title, description, type: 'website', siteName: 'FunLab' } };
}

export default async function GamePage({ params }: GamePageProps) {
  const { id } = await params;
  const game = await readGame(id);
  const { name, instructions, environments, constraints } = game;
  const materials = materialLabels(game.materials);

  return (
    <main className="shell">
      <header className="topbar"><Link className="brand" href="/">FunLab</Link></header>

      <article className="game-page">
        <header className="game-page-heading">
          <h1>{name}</h1>
          <CopyGameLink />
        </header>
        <GameFacts game={game} />

        <div className="game-page-content">
          <div className="game-page-setup">
            <section aria-labelledby="game-equipment">
              <h2 id="game-equipment">Equipment</h2>
              {materials?.length ? (
                <ul>{materials.map((item) => <li key={item}>{item}</li>)}</ul>
              ) : <p>{materials === null ? 'Undocumented' : 'None'}</p>}
            </section>
            <section aria-labelledby="game-space">
              <h2 id="game-space">Space requirements</h2>
              {!!environments?.length && <p className="game-page-venues">{environments.join(', ')}</p>}
              {constraints?.length ? (
                <ul>{constraints.map((condition) => <li key={condition}>{condition}</li>)}</ul>
              ) : <p>{constraints === null ? 'Requirements undocumented' : 'None'}</p>}
            </section>
          </div>

          <section className="game-page-rules" aria-labelledby="game-rules">
            <h2 id="game-rules">How to play</h2>
            <p>{instructions}</p>
          </section>
        </div>
      </article>
    </main>
  );
}
