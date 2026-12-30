import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/*
 * Stops the pipeline before it changes something only the owner may change by hand:
 *   terraform show -json deploy.tfplan | node ../scripts/check-plan.mjs
 * The pipeline ships code and the API's paths. Permissions, budgets, data, accounts, the address and the safety stop are
 * not on this list, and the pipeline's AWS role can't change them either (pipeline/main.tf). Checking the whole plan
 * first keeps a deploy from stopping halfway.
 */
const PIPELINE_MAY = {
  'aws_apigatewayv2_integration.api': ['update'],
  'aws_apigatewayv2_route.all': ['create', 'update', 'delete'],
  'aws_apigatewayv2_stage.live': ['update'],
  'aws_lambda_function.api': ['update'],
  'aws_lambda_function.draw': ['update'],
};

export function problems(plan) {
  const found = [];
  for (const { address, mode, change } of plan.resource_changes ?? []) {
    const allowed = PIPELINE_MAY[address.replace(/\[.*\]$/, '')] ?? [];
    const wanted = change.actions.filter((action) => action !== 'no-op');
    if (mode === 'data' || !wanted.length) continue;

    if (change.before?.reserved_concurrent_executions === 0) {
      found.push(`${address}: the safety stop has switched it off, and only the owner switches it on again`);
    } else if (!wanted.every((action) => allowed.includes(action))) {
      found.push(`${address}: ${wanted.join(' and ')}`);
    }
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = problems(JSON.parse(readFileSync(0, 'utf8')));
  if (found.length) {
    console.error(`Nothing was deployed. These changes have to be applied by hand:\n${found.map((f) => `- ${f}`).join('\n')}`);
    process.exit(1);
  }
  console.log('The plan changes only what the pipeline may change.');
}
