/* Reads permission policies: who may do what with which resource. */
import { fromJson, Json, known, Obj, Ref, textOf, Tpl, Unknown, walk, type Val } from './eval.ts';

export interface Statement {
  allow: boolean;
  actions: string[];
  /** ARNs, as texts or references */
  resources: Val[];
  principals: { kind: string; ids: Val[] }[];
  conditions: Val[];
}

const many = (v: Val | undefined): Val[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v.flatMap(many) : v instanceof Unknown ? (v.from.length ? v.from.flatMap(many) : []) : [v]);

export function statements(policy: Val | undefined, depth = 0): Statement[] {
  if (policy === undefined || policy === null || depth > 6) return [];
  if (policy instanceof Json) return statements(policy.of, depth + 1);
  if (policy instanceof Obj) return many(policy.get('Statement') ?? undefined).filter((s) => s instanceof Obj).map(fromPolicy);
  if (policy instanceof Ref) {
    if (policy.inst.type === 'aws_iam_policy_document') return fromDocument(policy, depth);
    // aws_iam_policy.x.policy, or a list the code sets
    const value = policy.path.length === 1 ? policy.inst.attr(policy.path[0]) : undefined;
    return statements(value, depth + 1);
  }
  if (policy instanceof Unknown) return policy.from.flatMap((f) => statements(f, depth + 1));
  if (Array.isArray(policy)) return policy.flatMap((p) => statements(p, depth + 1));
  if (typeof policy === 'string' || policy instanceof Tpl) return statements(readJson(policy), depth + 1);
  return [];
}

/** A policy written as JSON text, possibly with "${...}" in it. */
function readJson(text: string | Tpl): Val | undefined {
  const parts = text instanceof Tpl ? text.parts : [text];
  const holes: Val[] = [];
  const src = parts
    .map((p) => {
      if (typeof p === 'string') return p;
      const plain = known(p);
      if (typeof plain === 'string' || typeof plain === 'number') return String(plain);
      return `\u0001${holes.push(p) - 1}\u0002`;
    })
    .join('');
  if (!/^\s*[{[]/.test(src)) return undefined;
  let data: unknown;
  try {
    // JSON allows no control characters inside a text, so the marks are written as escapes
    data = JSON.parse(src.replaceAll(/(")?\u0001(\d+)\u0002/g, (_, quote, n) => `${quote ?? ''}\\u0001${n}\\u0002`));
  } catch {
    try {
      // a bare ${jsonencode(...)} between the brackets
      data = JSON.parse(src.replaceAll(/([:[,]\s*)\u0001(\d+)\u0002/g, (_, before, n) => `${before}"\\u0001${n}\\u0002"`).replaceAll(/\u0001(\d+)\u0002/g, (_, n) => `\\u0001${n}\\u0002`));
    } catch {
      return undefined;
    }
  }
  const fill = (v: Val): Val => {
    if (typeof v === 'string' && v.includes('\u0001')) {
      const pieces = v.split(/\u0001(\d+)\u0002/).map((p, i) => (i % 2 ? holes[Number(p)] : p)).filter((p) => p !== '');
      return pieces.length === 1 ? pieces[0] : new Tpl(pieces);
    }
    if (Array.isArray(v)) return v.map(fill);
    if (v instanceof Obj) return new Obj(new Map([...v.map].map(([k, x]) => [k, fill(x)])));
    return v;
  };
  return fill(fromJson(data));
}

const actionsOf = (v: Val | undefined) => many(v).map(textOf).filter(Boolean);

function fromPolicy(s: Val): Statement {
  const { map } = s as Obj;
  const principal = map.get('Principal');
  const conditions: Val[] = [];
  walk(map.get('Condition'), (v, path) => {
    if (path.length >= 2 && !(v instanceof Obj)) conditions.push(v);
  });
  return {
    allow: textOf(map.get('Effect')) !== 'Deny',
    actions: actionsOf(map.get('Action')),
    resources: many(map.get('Resource')),
    principals: principal instanceof Obj ? [...principal.map].map(([kind, ids]) => ({ kind, ids: many(ids) })) : principal ? [{ kind: '*', ids: many(principal) }] : [],
    conditions,
  };
}

function fromDocument(doc: Ref, depth: number): Statement[] {
  const { inst } = doc;
  const own = many(inst.attr('statement')).filter((s) => s instanceof Obj).map((s): Statement => {
    const { map } = s as Obj;
    return {
      allow: textOf(map.get('effect') ?? 'Allow') !== 'Deny',
      actions: actionsOf(map.get('actions')),
      resources: many(map.get('resources')),
      principals: many(map.get('principals')).filter((p) => p instanceof Obj).map((p) => ({ kind: textOf((p as Obj).get('type')), ids: many((p as Obj).get('identifiers')) })),
      conditions: many(map.get('condition')).flatMap((c) => (c instanceof Obj ? many(c.get('values')) : [])),
    };
  });
  const others = [...many(inst.attr('source_policy_documents')), ...many(inst.attr('override_policy_documents'))];
  return [...own, ...others.flatMap((o) => statements(o, depth + 1))];
}

// ---- What the actions mean

const READS = /^(Get|List|Describe|Query|Scan|BatchGet|Select|Head|View|Search|Read|Download|Retrieve|Lookup|Check|ConditionCheck|PartiQLSelect)/;
/** Only looks at settings, and is no use of the service. */
const LOOKS = /^(Describe|List|View|Get.*(Policy|Policies|Tags?|Attributes?|Configuration|Settings|Status|Location|Acl|Versioning|Config|Quota|Metadata|Alias|Function|Schedule|Resource|RequestStatus|Role)$|Get\*$|TagResource|UntagResource|PutRule$|PutTargets$)/;
/** Takes messages off a queue or stream: the data flows from there. */
const TAKES: Record<string, RegExp> = {
  sqs: /^(ReceiveMessage|DeleteMessage|DeleteMessageBatch|GetQueueAttributes|GetQueueUrl|ChangeMessageVisibility|\*?Message\*?)$/,
  kinesis: /^(Get.*|Describe.*|List.*|SubscribeToShard)$/,
  dynamodb: /^(GetRecords|GetShardIterator|DescribeStream|ListStreams)$/,
};
const VERBS: Record<string, [RegExp, string][]> = {
  sqs: [[/^(Send|\*)/, 'sends to']],
  sns: [[/^(Publish|\*)/, 'publishes to']],
  lambda: [[/^(Invoke|\*)/, 'invokes'], [/^(Update|Put|Create|Publish)/, 'changes']],
  states: [[/^(Start|\*)/, 'starts']],
  events: [[/^(PutEvents|\*)/, 'sends events to']],
  ses: [[/^(Send|\*)/, 'sends email with']],
  bedrock: [[/^(Invoke|Converse|\*)/, 'asks']],
  lex: [[/^(Recognize|PostText|StartConversation)/, 'talks to']],
  polly: [[/./, 'speaks with']],
  connect: [[/^Start/, 'starts calls in']],
  codebuild: [[/^Start/, 'starts']],
  codepipeline: [[/^(Start|Put)/, 'starts']],
  codedeploy: [[/^Create/, 'deploys with']],
  ecs: [[/^RunTask/, 'runs tasks in'], [/^(Update|Register|Create)/, 'deploys to']],
  ssm: [[/^(Get|\*)/, 'reads'], [/^(SendCommand|StartSession)/, 'runs commands with']],
  secretsmanager: [[/^(Get|\*)/, 'reads']],
  kinesis: [[/^(Put|\*)/, 'sends to']],
  firehose: [[/^(Put|\*)/, 'sends to']],
  'execute-api': [[/./, 'calls']],
  'rds-db': [[/./, 'connects to']],
  comprehend: [[/./, 'reads text with']],
  rekognition: [[/./, 'looks at pictures with']],
  translate: [[/./, 'translates with']],
  transcribe: [[/./, 'writes out speech with']],
  textract: [[/./, 'reads documents with']],
  'cognito-idp': [[/./, 'manages users in']],
};

export interface Use {
  service: string;
  verb: string;
  takes: boolean;
  looks: boolean;
}

/** Sums up the actions of one statement, per service. */
export function uses(actions: string[]): Use[] {
  const by = new Map<string, string[]>();
  for (const action of actions) {
    const [service, name] = action.includes(':') ? action.split(':') : ['*', '*'];
    by.set(service.toLowerCase(), [...(by.get(service.toLowerCase()) ?? []), name || '*']);
  }
  return [...by].map(([service, names]) => {
    const takes = Object.hasOwn(TAKES, service) && names.every((n) => TAKES[service].test(n)) && names.some((n) => /Receive|GetRecords|Subscribe|^Get\*|\*?Message/.test(n));
    const special = Object.hasOwn(VERBS, service) ? VERBS[service].find(([p]) => names.some((n) => p.test(n)))?.[1] : undefined;
    const reads = names.some((n) => READS.test(n) || n.startsWith('*'));
    const writes = names.some((n) => !READS.test(n));
    return {
      service,
      verb: takes ? 'read by' : (special ?? (reads && writes ? 'reads and writes' : writes ? 'writes to' : 'reads')),
      takes,
      looks: names.every((n) => LOOKS.test(n)),
    };
  });
}
