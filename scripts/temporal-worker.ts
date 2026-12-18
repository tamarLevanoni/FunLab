import { loadEnvConfig } from '@next/env';
import { NativeConnection, Worker } from '@temporalio/worker';
import * as activities from '../src/server/temporal/activities';
import { conversationTaskQueue } from '../src/server/temporal/turn-contract';

// Run the chat Workflow and its Activities on the local Temporal server.
async function main() {
  // Load the same .env.local settings as Next.js before the Worker can call Gemini.
  loadEnvConfig(process.cwd(), true);

  // Compose supplies its service address. Manual runs use the SDK's localhost default.
  const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS });
  try {
    const worker = await Worker.create({
      connection,
      taskQueue: conversationTaskQueue,
      workflowsPath: require.resolve('../src/server/temporal/workflows'),
      activities,
    });
    await worker.run();
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
