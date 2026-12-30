import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CodeDeployClient, CreateDeploymentCommand, waitUntilDeploymentSuccessful } from '@aws-sdk/client-codedeploy';
import { GetAliasCommand, LambdaClient } from '@aws-sdk/client-lambda';

/*
 * Moves visitors to the version of the API that Terraform has published, through CodeDeploy:
 *   terraform output -json releases | node ../scripts/release.mjs
 * It waits for the result, so a version that CodeDeploy took back makes the build fail.
 */

export function appSpec(name, from, to) {
  const Properties = { Name: name, Alias: 'live', CurrentVersion: from, TargetVersion: to };
  return JSON.stringify({ version: 0.0, Resources: [{ [name]: { Type: 'AWS::Lambda::Function', Properties } }] });
}

/** Deploys every function whose alias isn't on its newest version. */
export async function release(releases, { liveVersion, deploy, log }) {
  for (const [group, { function: name, version }] of Object.entries(releases)) {
    const from = await liveVersion(name);
    if (from === version) {
      log(`${group}: version ${version} is already live`);
      continue;
    }
    log(`${group}: moving visitors from version ${from} to ${version}`);
    await deploy(group, appSpec(name, from, version));
    log(`${group}: version ${version} is live`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const lambda = new LambdaClient({});
  const client = new CodeDeployClient({});
  await release(JSON.parse(readFileSync(0, 'utf8')), {
    log: console.log,
    liveVersion: async (FunctionName) => (await lambda.send(new GetAliasCommand({ FunctionName, Name: 'live' }))).FunctionVersion,
    deploy: async (deploymentGroupName, content) => {
      const revision = { revisionType: 'AppSpecContent', appSpecContent: { content } };
      const { deploymentId } = await client.send(new CreateDeploymentCommand({ applicationName: 'aws-flow-analyzer', deploymentGroupName, revision }));
      await waitUntilDeploymentSuccessful({ client, maxWaitTime: 1200, minDelay: 10, maxDelay: 15 }, { deploymentId });
    },
  });
}
