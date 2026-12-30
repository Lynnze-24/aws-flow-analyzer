import { CloudFrontClient, GetDistributionConfigCommand, UpdateDistributionCommand } from '@aws-sdk/client-cloudfront';
import { LambdaClient, PutFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';

/**
 * The emergency stop: a budget or the end date calls it. The functions of this app take no more work, and the website
 * goes off too where its traffic could cost something. Nothing is deleted. `terraform apply` by hand starts it again.
 */
const lambda = new LambdaClient({});
const cloudfront = new CloudFrontClient({});

async function closeSite(Id: string) {
  const { DistributionConfig, ETag } = await cloudfront.send(new GetDistributionConfigCommand({ Id }));
  if (DistributionConfig!.Enabled) await cloudfront.send(new UpdateDistributionCommand({ Id, IfMatch: ETag, DistributionConfig: { ...DistributionConfig!, Enabled: false } }));
}

export async function handler() {
  const work: [string, Promise<unknown>][] = process.env.FUNCTIONS!.split(',').map((FunctionName) => [FunctionName, lambda.send(new PutFunctionConcurrencyCommand({ FunctionName, ReservedConcurrentExecutions: 0 }))]);
  if (process.env.DISTRIBUTION) work.push(['website', closeSite(process.env.DISTRIBUTION)]);
  // one that fails must not keep the others running
  const results = await Promise.allSettled(work.map(([, promise]) => promise));
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${work[i][0]}: ${r.reason}`] : []));
  if (failed.length) throw new Error(failed.join('; '));
  console.log('stopped', work.map(([name]) => name).join(', '));
}
