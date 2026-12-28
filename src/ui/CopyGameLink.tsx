'use client';

import { useState } from 'react';

export default function CopyGameLink() {
  const [result, setResult] = useState<{ type: 'copied' } | { type: 'manual'; url: string }>();

  async function copyLink() {
    const { origin, pathname } = window.location;
    const url = new URL(pathname, origin).href;

    try {
      await navigator.clipboard.writeText(url);
      setResult({ type: 'copied' });
    } catch {
      setResult({ type: 'manual', url });
    }
  }

  return (
    <div className="game-sharing">
      <button type="button" className="copy-game-link" onClick={copyLink}>Copy game link</button>
      <span className="game-share-status" role="status">
        {result?.type === 'copied' ? 'Link copied.' : result?.type === 'manual' ? 'Select and copy the link below.' : ''}
      </span>
      {result?.type === 'manual' && (
        <input
          className="game-share-url"
          type="url"
          aria-label="Game link"
          value={result.url}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}
