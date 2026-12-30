import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chart, type Flow, type SourceFile } from '../engine/src/index.ts';
import { UTILITY } from '../engine/src/catalog.ts';
import { openCatalog, readFolder } from '../scripts/chart.ts';

const catalog = await openCatalog();
const at = (path: string) => new URL(path, import.meta.url);

const draw = async (text: string | SourceFile[]) => (await chart(typeof text === 'string' ? [{ path: 'main.tf', text }] : text, catalog)).flows;
const one = async (text: string | SourceFile[]) => {
  const flows = await draw(text);
  assert.equal(flows.length, 1);
  return flows[0];
};

/** "Lambda api -reads-> DynamoDB store" */
const arrows = (flow: Flow) =>
  flow.edges.map((e) => {
    const name = (id: string) => {
      const n = flow.nodes.find((x) => x.id === id)!;
      return [n.service, n.name].filter(Boolean).join(' ');
    };
    return `${name(e.from)} -${e.label}-> ${name(e.to)}`;
  });
const has = (flow: Flow, ...wanted: string[]) => {
  const found = arrows(flow);
  for (const w of wanted) assert.ok(found.includes(w), `missing: ${w}\nfound:\n  ${found.join('\n  ')}`);
};
const everythingHasAPlace = (flow: Flow) => {
  const known = new Set([...flow.nodes.map((n) => n.id), ...flow.frames.map((f) => f.id)]);
  for (const r of flow.resources) {
    if (r.mode === 'managed' && !UTILITY.test(r.type)) assert.ok(r.on.length, `${r.address} is nowhere on the chart`);
    for (const id of r.on) assert.ok(known.has(id), `${r.address} is on ${id}, which is not on the chart`);
  }
  for (const e of flow.edges) assert.ok(known.has(e.from) && known.has(e.to), `${e.id} leads nowhere`);
};

test('every resource type and data source of the current AWS provider is recognised', async () => {
  const types = readFileSync(at('fixtures/aws-types.txt'), 'utf8').split('\n').filter((l) => /^(resource|data) /.test(l)).map((l) => l.split(' '));
  assert.ok(types.length > 2400);
  const flow = await one(types.map(([mode, type]) => `${mode} "${type}" "x" {}`).join('\n'));
  assert.deepEqual(flow.unlisted, []);
  assert.equal(flow.resources.length, types.length);
  const nameless = flow.resources.filter((r) => !r.service || r.provider !== 'AWS' || (r.category === 'other' && !r.icon)).map((r) => r.type);
  assert.deepEqual(nameless, []);
  everythingHasAPlace(flow);
});

test('every resource type in the lists of all other providers gets a place on the chart', async () => {
  const folder = at('../engine/catalog/');
  let types = 0;
  let providers = 0;
  for (const file of readdirSync(folder)) {
    if (file === 'index.json') continue;
    const { prefix, types: own, provider } = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
    const names = Object.keys(own).map((t) => (t ? `${prefix}_${t}` : prefix));
    const code = names.map((t) => `resource "${t}" "x" {}`).join('\n');
    const flow = await one(`terraform {\n  required_providers {\n    ${prefix} = { source = "${provider}" }\n  }\n}\n${code}`);
    assert.deepEqual(flow.unlisted, [], provider);
    everythingHasAPlace(flow);
    types += names.length;
    providers++;
  }
  console.log(`# ${types} types of ${providers} providers`);
  assert.ok(types > 40_000 && providers > 400);
});

test('the Personal Assistant chart matches its architecture', async () => {
  const flows = await draw(await readFolder(new URL('fixtures/personal-assistant', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')));
  const infra = flows.find((f) => f.root === 'infra')!;
  const pipeline = flows.find((f) => f.root === 'pipeline')!;
  assert.equal(flows.length, 2);
  has(
    infra,
    'Users --> API Gateway aung-assistant',
    'API Gateway aung-assistant -calls-> Lambda api',
    'Lambda api -talks to-> Lex bot',
    'Lambda api -starts calls in-> Connect',
    'Lambda api -reads and writes-> DynamoDB store',
    'Users --> Connect',
    'Connect --> Lex bot',
    'Lex bot -invokes-> Lambda agent',
    'Lex bot -speaks with-> Polly',
    'Lambda agent -asks-> Bedrock',
    'Lambda agent -reads and writes-> DynamoDB store',
    'Lambda agent -reads-> Parameter Store',
    'Lambda agent -publishes to-> SNS leads',
    'SNS leads -notifies-> Email',
    'Budgets card -alerts-> SNS stop',
    'SNS stop -notifies-> Lambda stop',
    'EventBridge Scheduler credits_end -triggers-> Lambda stop',
    'Lambda stop -changes-> Lambda api',
    'Lambda stop -changes-> Lambda agent',
    'CodeDeploy aung-assistant -checks-> CloudWatch api',
  );
  has(pipeline, 'GitHub Actions -starts-> CodeBuild aung-assistant', 'CodeBuild aung-assistant -reads and writes-> S3 state', 'CodeBuild aung-assistant -deploys with-> CodeDeploy');
  flows.forEach(everythingHasAPlace);
  // the safety stop, the budgets and the deployments are not part of the main flow
  assert.deepEqual(infra.nodes.filter((n) => n.support).map((n) => [n.service, n.name].join(' ').trim()).sort(), ['Budgets card', 'Budgets credits', 'Budgets monthly', 'CloudWatch agent', 'CloudWatch api', 'CodeDeploy aung-assistant', 'EventBridge Scheduler credits_end', 'Lambda stop', 'SNS stop']);
  // no phone number is ordered with the default values
  assert.ok(infra.off.includes('aws_connect_phone_number.this'));
  for (const f of flows) assert.deepEqual(f.problems, []);
});

test('permissions, events and policies make arrows', async () => {
  const flow = await one(`
    resource "aws_sqs_queue" "jobs" {
      redrive_policy = jsonencode({ deadLetterTargetArn = aws_sqs_queue.failed.arn, maxReceiveCount = 3 })
    }
    resource "aws_sqs_queue" "failed" {}
    resource "aws_lambda_function" "worker" { role = aws_iam_role.worker.arn }
    resource "aws_lambda_event_source_mapping" "jobs" {
      event_source_arn = aws_sqs_queue.jobs.arn
      function_name    = aws_lambda_function.worker.arn
    }
    resource "aws_iam_role" "worker" { assume_role_policy = "{}" }
    resource "aws_iam_role_policy" "worker" {
      role   = aws_iam_role.worker.id
      policy = data.aws_iam_policy_document.worker.json
    }
    data "aws_iam_policy_document" "worker" {
      statement {
        actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage"]
        resources = [aws_sqs_queue.jobs.arn]
      }
      statement {
        actions   = ["s3:PutObject"]
        resources = ["\${aws_s3_bucket.results.arn}/*"]
      }
      statement {
        actions   = ["bedrock:InvokeModel"]
        resources = ["*"]
      }
    }
    resource "aws_s3_bucket" "results" {}
    resource "aws_s3_bucket_versioning" "results" {
      bucket = aws_s3_bucket.results.id
    }`);
  has(flow, 'SQS jobs -triggers-> Lambda worker', 'SQS jobs -failed messages-> SQS failed', 'Lambda worker -writes to-> S3 results', 'Lambda worker -asks-> Bedrock');
  assert.equal(flow.edges.length, 4);
  const bucket = flow.nodes.find((n) => n.service === 'S3')!;
  assert.deepEqual(bucket.parts.map((p) => p.address), ['aws_s3_bucket.results', 'aws_s3_bucket_versioning.results']);
  assert.equal(flow.nodes.find((n) => n.service === 'Bedrock')!.role, 'used');
  assert.ok(flow.nodes.find((n) => n.service === 'Lambda')!.parts.some((p) => p.address === 'aws_iam_role.worker'));
  everythingHasAPlace(flow);
});

test('networks and subnets become frames', async () => {
  const flow = await one(`
    resource "aws_vpc" "main" { cidr_block = "10.0.0.0/16" }
    resource "aws_internet_gateway" "gw" { vpc_id = aws_vpc.main.id }
    resource "aws_subnet" "private" {
      for_each = toset(["a", "b"])
      vpc_id   = aws_vpc.main.id
    }
    resource "aws_security_group" "web" { vpc_id = aws_vpc.main.id }
    resource "aws_security_group" "db" {
      vpc_id = aws_vpc.main.id
      ingress {
        from_port       = 5432
        to_port         = 5432
        security_groups = [aws_security_group.web.id]
      }
    }
    resource "aws_instance" "web" {
      count                  = 3
      subnet_id              = values(aws_subnet.private)[count.index % 2].id
      vpc_security_group_ids = [aws_security_group.web.id]
    }
    resource "aws_db_subnet_group" "db" { subnet_ids = [for s in aws_subnet.private : s.id] }
    resource "aws_db_instance" "db" {
      db_subnet_group_name   = aws_db_subnet_group.db.name
      vpc_security_group_ids = [aws_security_group.db.id]
    }`);
  has(flow, 'EC2 web -port 5432-> RDS db');
  assert.equal(flow.nodes.length, 2);
  assert.equal(flow.nodes.find((n) => n.service === 'EC2')!.count, 3);
  const [network, subnet] = ['network', 'subnet'].map((kind) => flow.frames.find((f) => f.kind === kind)!);
  assert.deepEqual(network.gateways, ['Internet gateway']);
  assert.equal(subnet.parent, network.id);
  for (const n of flow.nodes) assert.equal(n.frame, subnet.id);
  everythingHasAPlace(flow);
});

test('local modules are opened, others are shown as one box', async () => {
  const flow = await one([
    { path: 'main.tf', text: 'module "api" {\n  source = "./api"\n  table  = aws_dynamodb_table.t.name\n}\nresource "aws_dynamodb_table" "t" {}\nmodule "q" { source = "terraform-aws-modules/sqs/aws" }\nresource "aws_lambda_event_source_mapping" "q" {\n  event_source_arn = module.q.queue_arn\n  function_name = module.api.name\n}' },
    { path: 'api/main.tf', text: 'variable "table" {}\nresource "aws_lambda_function" "f" {\n  environment { variables = { TABLE = var.table } }\n}\noutput "name" { value = aws_lambda_function.f.function_name }' },
  ]);
  has(flow, 'Lambda f --> DynamoDB t', 'SQS q -triggers-> Lambda f');
  assert.equal(flow.nodes.find((n) => n.service === 'SQS')!.role, 'module');
});

test('unfinished code still gives a chart, and says what is wrong', async () => {
  const flow = await one('resource "aws_s3_bucket" "files" {}\nresource "aws_lambda_function" "f" {\n  environment {\n    variables = { B = aws_s3_bucket.files.id }\n  }\n}\nresource "aws_sqs_queue" "q" {\n  name = "x\n');
  has(flow, 'Lambda f --> S3 files');
  assert.ok(flow.problems.length > 0);
  assert.equal(flow.problems[0].file, 'main.tf');
});

test('nothing on the chart for no code, and hostile code ends quickly', async () => {
  assert.deepEqual(await draw(''), []);
  const from = performance.now();
  await draw(`locals {\n  a = local.b\n  b = local.a\n  c = ${'['.repeat(5000)}\n}\nresource "aws_s3_bucket" "b" {\n  count = 1e9\n  bucket = local.a\n}`);
  await draw('module "m" { source = "./" }\nresource "aws_s3_bucket" "b" { for_each = toset([for i in range(100000) : tostring(i)]) }');
  await draw('resource "__proto__" "constructor" { __proto__ = 1 }\nresource "aws_lambda_function" "__proto__" { role = constructor.toString }');
  assert.ok(performance.now() - from < 4000, `took ${performance.now() - from} ms`);
});

test('JSON syntax (*.tf.json) gives the same chart', async () => {
  const flow = await one([{ path: 'main.tf.json', text: JSON.stringify({ resource: { aws_sns_topic: { t: {} }, aws_sqs_queue: { q: {} }, aws_sns_topic_subscription: { s: { topic_arn: '${aws_sns_topic.t.arn}', protocol: 'sqs', endpoint: '${aws_sqs_queue.q.arn}' } } } }) }]);
  has(flow, 'SNS t -notifies-> SQS q');
});
