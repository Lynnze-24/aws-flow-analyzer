import { LambdaClient, PutFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';

/**
 * The emergency stop: a budget or the end date calls it, and the functions of this app take no more work.
 * Nothing is deleted. To start again: aws lambda delete-function-concurrency --function-name <name>
 */
const lambda = new LambdaClient({});

export async function handler() {
  const names = process.env.FUNCTIONS!.split(',');
  const results = await Promise.allSettled(names.map((FunctionName) => lambda.send(new PutFunctionConcurrencyCommand({ FunctionName, ReservedConcurrentExecutions: 0 }))));
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${names[i]}: ${r.reason}`] : []));
  if (failed.length) throw new Error(failed.join('; '));
  console.log('stopped', names.join(', '));
}
