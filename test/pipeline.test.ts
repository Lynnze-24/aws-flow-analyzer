import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error plain JavaScript, so the pipeline can run it without a build
import { problems } from '../scripts/check-plan.mjs';
// @ts-expect-error plain JavaScript
import { appSpec, release } from '../scripts/release.mjs';

const change = (address: string, actions: string[], before: object = {}) => ({ address, mode: 'managed', change: { actions, before } });

test('the pipeline may ship code and the paths of the API', () => {
  const resource_changes = [
    change('aws_lambda_function.api', ['update'], { reserved_concurrent_executions: -1 }),
    change('aws_lambda_function.draw', ['update'], { reserved_concurrent_executions: -1 }),
    change('aws_apigatewayv2_route.all["ANY /api/{path+}"]', ['delete', 'create']),
    change('aws_iam_role.function["api"]', ['no-op']),
    { ...change('data.archive_file.function["api"]', ['read']), mode: 'data' },
  ];
  assert.deepEqual(problems({ resource_changes }), []);
});

test('it may not touch permissions, budgets, data, accounts, the address or the safety stop', () => {
  const refused = [
    change('aws_iam_role_policy.data["api"]', ['update']),
    change('aws_budgets_budget.stop["card"]', ['delete']),
    change('aws_dynamodb_table.store', ['delete', 'create']),
    change('aws_s3_bucket.charts', ['update']),
    change('aws_cognito_user_pool.people', ['update']),
    change('aws_cloudfront_distribution.this', ['update']),
    change('aws_lambda_function.stop', ['update']),
    change('aws_lambda_function.api', ['delete', 'create']),
    change('aws_lambda_function.new', ['create']),
  ];
  assert.equal(problems({ resource_changes: refused }).length, refused.length);
});

test('it never switches the app on again after the safety stop', () => {
  assert.match(problems({ resource_changes: [change('aws_lambda_function.api', ['update'], { reserved_concurrent_executions: 0 })] })[0], /safety stop/);
});

test('visitors are moved only when there is a new version, and a failure ends the build', async () => {
  const releases = { api: { function: 'f', version: '7' } };
  const deployed: string[][] = [];
  const run = (live: string, deploy = async (...args: string[]) => void deployed.push(args)) => release(releases, { log: () => {}, liveVersion: async () => live, deploy });
  await run('7');
  assert.deepEqual(deployed, []);
  await run('6');
  assert.deepEqual(deployed, [['api', appSpec('f', '6', '7')]]);
  await assert.rejects(run('6', async () => { throw new Error('rolled back'); }), /rolled back/);
});
