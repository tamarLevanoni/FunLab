import { loadEnvConfig } from '@next/env';
import { NativeConnection, Worker } from '@temporalio/worker';
import * as activities from '../src/server/temporal/activities';
import { conversationTaskQueue } from '../src/server/temporal/turn-contract';

async function main() {
  loadEnvConfig(process.cwd(), true);

  const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS });
  try {
    const worker = await Worker.create({
      connection,
      taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? conversationTaskQueue,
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
