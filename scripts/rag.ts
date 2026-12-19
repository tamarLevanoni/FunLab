import { loadEnvConfig } from '@next/env';
import { buildGuidanceIndex, findGuidance } from '../src/server/rag/guidance-index';

// Run indexing and search separately so the passages can be inspected without the chat UI.
async function main() {
  // Load the project's local environment before requesting embeddings from the CLI.
  loadEnvConfig(process.cwd(), true);
  const [command, first, second] = process.argv.slice(2);

  if (command === 'index') {
    const result = await buildGuidanceIndex(first);
    console.log(`Indexed ${result.count} passages; embedded ${result.embedded} new or changed texts.`);
  } else if (command === 'search' && first) {
    const matches = await findGuidance(first, { guideId: second });
    console.log(JSON.stringify(matches, null, 2));
  } else {
    throw new Error('Use npm run rag:index -- [guide-id] or npm run rag:search -- "question" [guide-id].');
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
