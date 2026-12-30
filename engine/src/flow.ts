/*
 * Makes the flow chart: which services there are, how they work together, and which resources belong to which service.
 */
import type { Catalog, Described, Service } from './catalog.ts';
import { squash, UTILITY } from './catalog.ts';
import { Inst, known, Mod, Obj, Project, Ref, textOf, Tpl, toJson, walk, type Res, type Val } from './eval.ts';
import type { Problem } from './hcl.ts';
import { statements, uses, type Statement } from './policy.ts';
import * as rules from './rules.ts';

/** Where something is written. */
export interface Place {
  address: string;
  type: string;
  file: string;
  line: number;
  endLine: number;
}

export interface FlowNode {
  id: string;
  /**
   * service: this code creates it. existing: the code only looks it up. used: an AWS service the code gives access to.
   * module: code from elsewhere. outside: people, other companies' services.
   */
  role: 'service' | 'existing' | 'used' | 'module' | 'outside';
  service: string;
  kind: string;
  name: string;
  provider: string;
  category: string;
  icon?: string;
  /** how many of the same kind this box stands for */
  count: number;
  /** watches, deploys, protects or pays for the rest: not on the way of a request */
  support?: true;
  frame?: string;
  /** what the code says about it: the resource itself first, then everything that belongs to it */
  parts: Place[];
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  /** access: found in a permission. network: found in a firewall rule. */
  kind: 'flow' | 'access' | 'network';
  why: string[];
}

export interface FlowFrame {
  id: string;
  kind: 'network' | 'subnet' | 'namespace';
  name: string;
  parent?: string;
  /** "Internet gateway", "NAT gateway ×2" */
  gateways: string[];
  parts: Place[];
}

export interface ResourceRow extends Place {
  service: string;
  kind: string;
  provider: string;
  category: string;
  icon?: string;
  mode: 'managed' | 'data' | 'module';
  /** the boxes or frames it belongs to */
  on: string[];
  /** the resources it refers to */
  refs: string[];
}

export interface Flow {
  root: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  frames: FlowFrame[];
  resources: ResourceRow[];
  /** blocks that make nothing with the default values: count = 0 or an empty for_each */
  off: string[];
  problems: Problem[];
  /** types that aren't in the registry's lists, and are shown by their name */
  unlisted: string[];
}

interface Link {
  to: Inst;
  tail: string[];
  path: string[];
  policy: boolean;
}

interface Edge extends FlowEdge {
  weight: number;
}

const IDENTITY = /^aws_iam_(role|user|group|(role|user|group)_policy|policy)$/;
const TARGET_GROUP = /^aws_(lb|alb)_target_group$/;
const SECURITY_GROUP = /^aws_(default_)?security_group$/;
const MERGE_FROM = 7;

export function analyze(project: Project, root: string, catalog: Catalog): Flow {
  return new Analyzer(project, catalog).run(root);
}

class Analyzer {
  private readonly insts: Inst[] = [];
  private readonly off: string[] = [];
  private readonly linkCache = new Map<Inst, { links: Link[]; texts: { path: string[]; value: string | Tpl; policy: boolean }[] }>();
  private readonly described = new Map<Inst, Described>();
  private readonly users = new Map<Inst, Inst[]>();
  private readonly ownerCache = new Map<Inst, string[]>();
  private readonly parentCache = new Map<Inst, Inst | undefined>();
  private readonly busy = new Set<Inst>();
  private readonly nodes = new Map<string, FlowNode>();
  private readonly edges = new Map<string, Edge>();
  private readonly boxes = new Map<string, Inst>();
  private readonly unlisted = new Set<string>();

  constructor(
    private readonly project: Project,
    private readonly catalog: Catalog,
  ) {}

  run(root: string): Flow {
    this.collect(this.project.open(root));
    for (const inst of this.insts) {
      for (const link of this.links(inst)) {
        if (link.policy || rules.QUIET.test(link.path[0] ?? '') || link.to === inst) continue;
        const list = this.users.get(link.to) ?? [];
        if (!list.includes(inst)) list.push(inst);
        this.users.set(link.to, list);
      }
    }
    const managed = this.insts.filter((i) => i.res.mode !== 'data');
    for (const inst of managed) this.owners(inst);
    for (const inst of managed) if (!UTILITY.test(inst.type)) this.connect(inst);
    for (const inst of managed) this.readPolicies(inst);
    this.firewalls();
    this.selectors();
    this.tidy();
    const frames = this.frames();
    this.people();
    this.sides();
    return this.result(root, frames);
  }

  private collect(mod: Mod) {
    for (const res of mod.everything) {
      if (!res.instances.length) this.off.push(res.address);
      for (const inst of res.instances) {
        const child = res.mode === 'module' ? mod.child(inst) : undefined;
        if (child) this.collect(child);
        else this.insts.push(inst);
      }
    }
  }

  // ---- facts about one resource

  private describe(inst: Inst): Described {
    let found = this.described.get(inst);
    if (found) return found;
    if (inst.res.mode === 'module') found = this.describeModule(inst);
    else {
      found = this.catalog.describe(inst.type, inst.res.mode === 'data');
      if (inst.type === 'aws_cloudcontrolapi_resource') {
        // "AWS::Lex::BotAlias"
        const [, service, kind] = textOf(inst.attr('type_name')).split('::');
        const real = service && this.catalog.aws(service);
        if (real) found = { ...found, service: real, kind: kind.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() };
      } else if (inst.type === 'aws_rds_cluster' || inst.type === 'aws_rds_cluster_instance') {
        if (/aurora/.test(textOf(inst.attr('engine'))) || inst.attr('engine') === undefined) found = { ...found, service: { ...found.service, label: 'Aurora', icon: 'aurora' } };
      } else if (/^aws_(alb|lb)$/.test(inst.type)) {
        const network = textOf(inst.attr('load_balancer_type')) === 'network';
        found = { ...found, kind: network ? 'network' : 'application', service: { ...found.service, icon: network ? 'network-load-balancer' : 'application-load-balancer' } };
      } else {
        const icon = { aws_nat_gateway: 'nat-gateway', aws_internet_gateway: 'internet-gateway', aws_vpc_endpoint: 'vpc-endpoint' }[inst.type];
        if (icon) found = { ...found, service: { ...found.service, icon, label: rules.GATEWAYS[inst.type] ?? 'VPC endpoint' }, kind: '' };
      }
      if (/^aws_ssm_parameter/.test(inst.type)) found = { ...found, service: parameterStore(found.service), kind: 'parameter' };
      if (!found.listed && !UTILITY.test(inst.type)) this.unlisted.add(inst.type);
    }
    this.described.set(inst, found);
    return found;
  }

  /** A module from elsewhere: "terraform-aws-modules/lambda/aws" is about Lambda. */
  private describeModule(inst: Inst): Described {
    const source = textOf(inst.attr('source'));
    const words = source.replace(/^.*?terraform-(aws|google|azurerm)-/, '').replace(/\/(aws|google|azurerm)(\/.*)?$/, '').split(/[/?.]/).filter(Boolean);
    const aws = /aws/.test(source) || !/google|azure/.test(source);
    for (const word of words.reverse()) {
      const parts = word.split('-');
      for (let n = parts.length; n > 0; n--) {
        const service = aws ? this.catalog.aws(MODULE_NAMES[parts.slice(0, n).join('-')] ?? parts.slice(0, n).join('')) : undefined;
        if (service) return { service, provider: 'AWS', kind: 'module', listed: true };
      }
    }
    return { service: { name: 'module', label: 'Module', category: 'other' }, provider: 'Terraform', kind: words[0] ?? '', listed: true };
  }

  private family(a: Inst, b: Inst) {
    if (a.type.split('_')[0] !== b.type.split('_')[0] && ![a, b].every((i) => /^aws/.test(i.type))) return false;
    const [x, y] = [this.describe(a).service, this.describe(b).service];
    if (x.name.startsWith('~') || y.name.startsWith('~') || !x.name) return a.type.split('_')[1] === b.type.split('_')[1];
    return x.label === y.label || (x.label === 'Aurora' && y.label === 'RDS') || (x.label === 'RDS' && y.label === 'Aurora');
  }

  private read(inst: Inst) {
    let found = this.linkCache.get(inst);
    if (found) return found;
    found = { links: [], texts: [] };
    this.linkCache.set(inst, found);
    const { links, texts } = found;
    const document = inst.type === 'aws_iam_policy_document';
    walk(inst.attrs, (v, path) => {
      const policy = document || path.some((p) => rules.POLICY.test(p));
      if (v instanceof Ref) links.push({ to: v.inst, tail: v.path, path, policy });
      else if (v instanceof Inst) links.push({ to: v, tail: [], path, policy });
      else if (typeof v === 'string' ? v.length < 2000 : v instanceof Tpl) texts.push({ path, value: v as string | Tpl, policy });
    });
    return found;
  }

  private links(inst: Inst) {
    return this.read(inst).links;
  }

  private isFrame(inst: Inst) {
    return inst.type in rules.FRAMES || /^aws_subnet(s|_ids)$/.test(inst.type) || (inst.res.mode === 'module' && this.describe(inst).service.name === VPC && !!this.users.get(inst)?.length);
  }

  private isIgnored(inst: Inst) {
    if (UTILITY.test(inst.type)) return true;
    // the newest AMI and the like, published by AWS
    return inst.res.mode === 'data' && (rules.LOOKUP.test(inst.type) || (inst.type === 'aws_ssm_parameter' && textOf(inst.attr('name')).startsWith('/aws/service/')));
  }

  private isHelper(inst: Inst): boolean {
    if (inst.res.mode === 'module') return /security-group|\/iam\b|[-/]kms\b|key-pair|\/acm\b/.test(textOf(inst.attr('source'))) && !!this.users.get(inst)?.length;
    if (!rules.HELPER.test(inst.type)) return false;
    // without a service that runs it, a task or cluster is a thing of its own
    if (/^aws_ecs_(task_definition|cluster)$/.test(inst.type)) return (this.users.get(inst) ?? []).some((u) => /^aws_ecs_service$/.test(u.type));
    return true;
  }

  private kindOf(inst: Inst): 'frame' | 'ignored' | 'box' | 'helper' | 'plumbing' | 'child' {
    if (this.isFrame(inst)) return 'frame';
    if (this.isIgnored(inst)) return 'ignored';
    if (this.isHelper(inst)) return 'helper';
    if (rules.BOXES.has(inst.type) || inst.res.mode === 'module') return 'box';
    if (rules.PLUMBING.test(inst.type)) return 'plumbing';
    return this.parent(inst) ? 'child' : 'box';
  }

  /** What a smaller resource belongs to: a bucket policy to its bucket. */
  private parent(inst: Inst): Inst | undefined {
    if (this.parentCache.has(inst)) return this.parentCache.get(inst);
    this.parentCache.set(inst, undefined);
    const links = this.links(inst).filter((l) => l.to !== inst && l.to.res !== inst.res && !rules.QUIET.test(l.path[0] ?? '') && !this.isFrame(l.to) && !this.isIgnored(l.to) && !SECURITY_GROUP.test(l.to.type));
    const open = links.filter((l) => !l.policy);
    const rank = (l: Link) => (/^(role|roles|user|users|group|groups)$/.test(l.path[0] ?? '') && /^aws_iam/.test(inst.type) ? 0 : rules.HELPER.test(l.to.type) ? 2 : 1);
    const best = (list: Link[]) => list.toSorted((a, b) => rank(a) - rank(b))[0]?.to;
    const near = open.filter((l) => this.family(inst, l.to));
    const found = best(near) ?? (rules.CHILD.test(inst.type) ? best(open) : undefined);
    this.parentCache.set(inst, found);
    return found;
  }

  /** The boxes a resource belongs to. */
  private owners(inst: Inst): string[] {
    const cached = this.ownerCache.get(inst);
    if (cached) return cached;
    if (this.busy.has(inst)) return [];
    this.busy.add(inst);
    const kind = this.kindOf(inst);
    let found: string[] = [];
    if (kind === 'box') found = [this.box(inst)];
    else if (kind === 'child') found = this.owners(this.parent(inst)!);
    else if (kind === 'helper' || (kind === 'plumbing' && SECURITY_GROUP.test(inst.type))) {
      const by = (this.users.get(inst) ?? []).filter((u) => {
        if (this.isFrame(u) || this.isIgnored(u) || SECURITY_GROUP.test(u.type)) return false;
        const own = this.kindOf(u);
        // what is attached to the helper itself doesn't use it
        return own !== 'plumbing' && !((own === 'child' || (own === 'helper' && !this.users.get(u)?.length)) && this.parent(u) === inst);
      });
      found = [...new Set(by.flatMap((u) => this.owners(u)))];
      if (!found.length && kind === 'helper') found = this.alone(inst);
    }
    this.busy.delete(inst);
    this.ownerCache.set(inst, found);
    return found;
  }

  /** A helper that nothing in the code uses. */
  private alone(inst: Inst): string[] {
    if (inst.res.mode === 'data') return [];
    // "/aws/lambda/<name>": the logs of a function, found by the name AWS gives them
    const [, word, name] = /^\/aws\/([\w-]+)\/(.{4,})$/.exec(inst.type === 'aws_cloudwatch_log_group' ? textOf(inst.attr('name')) : '') ?? [];
    const logged = word && this.byName(word, name);
    if (logged) return logged;
    if (inst.type === 'aws_cloudwatch_log_group') {
      const of = this.links(inst).find((l) => l.path[0] === 'name' && this.kindOf(l.to) === 'box' && l.to.res.mode !== 'data');
      if (of) return this.owners(of.to);
    }
    // a second name of something that is used
    const main = this.parent(inst);
    const theirs = main && this.kindOf(main) !== 'box' ? this.owners(main) : [];
    if (theirs.length) return theirs;
    if (main && this.kindOf(main) === 'box' && main.res.mode === 'managed' && this.family(inst, main)) return this.owners(main);
    if (/^aws_iam_openid_connect_provider$/.test(inst.type)) {
      const cluster = this.links(inst).find((l) => l.path[0] === 'url' && l.to.type === 'aws_eks_cluster')?.to;
      if (cluster) return this.owners(cluster);
    }
    // only named in a permission
    if (/^aws_(cloudwatch_log_group|iam_openid_connect_provider|iam_saml_provider)$/.test(inst.type)) {
      const by = this.insts.filter((i) => this.links(i).some((l) => l.policy && l.to === inst)).flatMap((i) => this.owners(i));
      if (by.length) return [...new Set(by)];
    }
    if (inst.type === 'aws_iam_role') {
      const trusted = statements(inst.attr('assume_role_policy')).flatMap((s) => (s.allow ? s.principals : []));
      const who = trusted.flatMap((p) => p.ids.map((id) => ({ kind: p.kind.toLowerCase(), id })));
      if (who.some(({ id, kind }) => kind === 'federated' && /token\.actions\.githubusercontent\.com/.test(this.deep(id)))) return [this.outside('github-actions', 'GitHub Actions', 'developer', 'outside', 'github')];
      const service = who.filter((w) => w.kind === 'service').map((w) => this.catalog.aws(textOf(w.id).split('.')[0])).find((s) => s && s.name !== 'EC2 (Elastic Compute Cloud)');
      if (service) return [this.used(service)];
    }
    return [this.box(inst)];
  }

  /** The text of a value, following references to what the code sets. */
  private deep(v: Val): string {
    if (v instanceof Ref) {
      return ['url', 'name', 'arn'].map((a) => textOf(v.inst.attr(a) ?? '')).join(' ');
    }
    return textOf(v);
  }

  // ---- boxes

  private place(inst: Inst): Place {
    const { block, file, type } = inst.res;
    return { address: inst.address, type, file, line: this.project.line(file, block.start), endLine: this.project.line(file, Math.max(block.start, block.end - 1)) };
  }

  private box(inst: Inst): string {
    const id = inst.address;
    if (!this.nodes.has(id)) {
      const { service, kind, provider } = this.describe(inst);
      this.boxes.set(id, inst);
      this.nodes.set(id, {
        id,
        role: inst.res.mode === 'data' ? 'existing' : inst.res.mode === 'module' ? 'module' : 'service',
        service: service.label,
        kind,
        name: this.nameOf(inst),
        provider,
        category: service.category,
        icon: service.icon,
        count: 1,
        parts: [],
      });
    }
    return id;
  }

  private nameOf(inst: Inst): string {
    const { res, key } = inst;
    if (typeof key === 'string') return key;
    const number = typeof key === 'number' && res.instances.length > 1 ? ` ${key + 1}` : '';
    if (!rules.PLAIN_NAMES.test(res.name)) return res.name + number;
    const tags = inst.attr('tags');
    const names = [...rules.NAME_ATTRIBUTES.map((a) => inst.attr(a)), tags instanceof Obj ? tags.get('Name') : undefined];
    for (const name of names) {
      const plain = known(name);
      if (typeof plain === 'string' && plain && plain.length < 60) return plain + number;
    }
    // inside a module, its name says more than "this"
    const within = /^module\.([^.[]+)(?:\["([^"]+)"\])?$/.exec(res.mod.address.split(/\.(?=module\.)/).at(-1) ?? '');
    if (within) return (within[2] ?? within[1]) + number;
    // "main" is only worth showing to tell two of them apart
    return this.insts.some((i) => i.type === inst.type && i.res !== res && i.res.mode === res.mode) ? res.name + number : number.trim();
  }

  private used(service: Service): string {
    const id = `used:${service.name}`;
    if (!this.nodes.has(id)) this.nodes.set(id, { id, role: 'used', service: service.label, kind: '', name: '', provider: 'AWS', category: service.category, icon: service.icon, count: 1, parts: [] });
    return id;
  }

  private outside(key: string, name: string, category: string, role: 'outside' | 'existing' = 'outside', icon?: string, service?: Service): string {
    const id = `${role}:${key}`;
    if (!this.nodes.has(id)) this.nodes.set(id, { id, role, service: service?.label ?? name, kind: '', name: service ? name : '', provider: service ? 'AWS' : '', category: service?.category ?? category, icon: service?.icon ?? icon, count: 1, parts: [] });
    return id;
  }

  // ---- arrows

  private arrow(from: string, to: string, label: string, why: string, kind: FlowEdge['kind'], weight: number) {
    if (from === to) return;
    const id = `${from} → ${to}`;
    const edge = this.edges.get(id);
    if (!edge) {
      this.edges.set(id, { id, from, to, label, kind, why: [why], weight });
      return;
    }
    if (!edge.why.includes(why)) edge.why.push(why);
    if (kind === 'access' && edge.label !== label && edge.weight === weight) {
      const both = [edge.label, label].toSorted().join();
      if (/reads,(reads and )?writes/.test(both) || both === 'reads,writes to' || both === 'reads and writes,writes to') edge.label = 'reads and writes';
    } else if (label && weight > edge.weight) {
      edge.label = label;
      edge.weight = weight;
    }
    if (kind === 'flow') edge.kind = 'flow';
  }

  private verb(type: string, path: string[]) {
    const at = path.join('.');
    return rules.VERBS.find(([t, a]) => t.test(type) && a.test(at))?.[2] ?? rules.VERBS.find(([t]) => t.source.startsWith('dead_letter') && t.test(at))?.[2] ?? '';
  }

  private connect(inst: Inst) {
    const kind = this.kindOf(inst);
    if (kind === 'frame' || kind === 'plumbing' || inst.res.mode === 'data') return;
    const mine = this.owners(inst);
    if (!mine.length) return;
    const identity = IDENTITY.test(inst.type);
    const { links, texts } = this.read(inst);
    const add = (theirs: string[], path: string[], label = this.verb(inst.type, path)) => {
      const back = !rules.FETCHES.test(inst.type) && path.some((p) => rules.FROM.test(p));
      for (const a of mine) for (const b of theirs) this.arrow(back ? b : a, back ? a : b, label, inst.address, 'flow', label ? 3 : 0);
    };

    for (const { to, path, policy } of links) {
      if (policy || identity || to === inst || rules.QUIET.test(path[0] ?? '') || this.isIgnored(to) || this.isFrame(to)) continue;
      const other = this.kindOf(to);
      if (other === 'plumbing') continue;
      if (other === 'helper') {
        // a service that signs up for a target group gets the traffic of its load balancer
        if (TARGET_GROUP.test(to.type) && this.parent(inst) !== to && kind === 'box') {
          for (const lb of this.owners(to)) for (const me of mine) if (this.nodes.get(lb)?.service === 'Load Balancer' && lb !== me) this.arrow(lb, me, 'sends traffic to', inst.address, 'flow', 3);
        }
        continue;
      }
      if (/^aws_(lb|alb)_target_group_attachment$/.test(inst.type) || /^aws_autoscaling_attachment$|^aws_elb_attachment$/.test(inst.type)) {
        for (const lb of mine) for (const target of this.owners(to)) this.arrow(...(this.nodes.get(lb)?.service.includes('Load Balancer') ? [lb, target] : [target, lb]) as [string, string], 'sends traffic to', inst.address, 'flow', 3);
        continue;
      }
      add(this.owners(to), path);
    }

    for (const { path, value, policy } of texts) {
      if (policy || identity || rules.QUIET.test(path[0] ?? '')) continue;
      const text = textOf(value);
      const last = path.at(-1) ?? '';
      if (text.startsWith('arn:')) {
        if (value instanceof Tpl && value.parts.some((p) => p instanceof Ref && !this.isIgnored(p.inst))) continue; // already a link
        const target = this.byArn(text, true);
        if (target) add(target, path);
      } else if (typeof value === 'string' || !text.includes('*')) {
        const service = rules.NAMED[squash(last)];
        const found = service && this.byName(service, text);
        if (found) add(found, path);
        const host = /^https?:\/\/([^/:*?]+)/.exec(text)?.[1];
        if (host && /^(endpoint|integration_uri|uri|url|invocation_endpoint|location|webhook_url|target_url|http_endpoint|domain_name|repository|callback_url)$/.test(last) && !/amazonaws\.com$|^aws_(cognito|iam)/.test(`${host} ${inst.type}`.split(' ')[0]) && !/^aws_(cognito|iam)/.test(inst.type)) {
          add([/github\.com$/.test(host) ? this.outside('github', 'GitHub', 'developer', 'outside', 'github') : this.outside(host, host, 'web', 'outside', 'globe')], path);
        }
      }
    }

    if (inst.type === 'aws_sns_topic_subscription') {
      const protocol = textOf(inst.attr('protocol'));
      if (/^email/.test(protocol)) add([this.outside('email', 'Email', 'business', 'outside', 'email')], ['endpoint']);
      if (protocol === 'sms') add([this.outside('phone', 'Text message', 'business', 'outside', 'phone')], ['endpoint']);
    }
    if (/^aws_budgets_/.test(inst.type) && listOf(inst.attr('notification')).some((n) => n instanceof Obj && !!listOf(n.get('subscriber_email_addresses')).length)) add([this.outside('email', 'Email', 'business', 'outside', 'email')], ['notification']);
    if (inst.type === 'aws_cloudfront_distribution') {
      for (const origin of listOf(inst.attr('origin'))) {
        const host = origin instanceof Obj ? known(origin.get('domain_name')) : undefined;
        if (typeof host === 'string' && !/amazonaws\.com$/.test(host) && !links.some((l) => l.path.join('.') === 'origin.domain_name')) add([this.outside(host, host, 'web', 'outside', 'globe')], ['origin', 'domain_name']);
      }
    }
  }

  /** Boxes that an ARN names, by service and name. With `orElse`, something that exists elsewhere. */
  private byArn(arn: string, orElse: boolean): string[] | undefined {
    const [, , word = '', , , ...rest] = arn.split(':');
    // "arn:aws:scheduler:::aws-sdk:ecs:runTask", "arn:aws:states:::sqs:sendMessage": a call of another service
    const call = /^arn:[\w-]+:(?:scheduler|states):::(?:aws-sdk:)?(\w+):/.exec(arn)?.[1];
    if (call) {
      const called = orElse ? this.catalog.aws(call) : undefined;
      if (!called) return undefined;
      const boxes = [...this.boxes.keys()].filter((id) => this.nodes.get(id)?.service === called.label);
      return boxes.length === 1 ? boxes : boxes.length ? undefined : [this.used(called)];
    }
    if (word === 'apigateway' && /^(path|action)\//.test(rest.join(':'))) {
      // "arn:aws:apigateway:<region>:sqs:path/...": the API calls another service
      const name = arn.split(':')[4] ?? '';
      const called = this.catalog.aws(name);
      const inner = /arn:.*$/.exec(rest.join(':'))?.[0];
      const boxes = (inner && this.byArn(inner, false)) || [...this.boxes.keys()].filter((id) => this.nodes.get(id)?.service === called?.label);
      return !called || !orElse ? undefined : boxes.length === 1 ? boxes : boxes.length ? undefined : [this.used(called)];
    }
    const service = this.catalog.aws(word);
    if (!service || rules.NOISE.has(word) || rest[0] === 'layer') return undefined;
    const tokens = rest.join(':').split(/[:/]/).filter((t) => t && !/^[*?]+$/.test(t));
    const found = [...this.boxes].filter(([, inst]) => {
      if (this.describe(inst).service.label !== service.label) return false;
      const names = rules.NAME_ATTRIBUTES.map((a) => known(inst.attr(a))).filter((n) => typeof n === 'string' && n);
      return tokens.some((t) => names.some((n) => (t.includes('*') ? new RegExp(`^${t.split(/\*+/).map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(n as string) : t === n)));
    });
    if (found.length) return found.map(([id]) => id);
    if (!orElse) return undefined;
    const name = tokens.findLast((t) => !t.includes('*') && !GENERIC.test(t));
    return name ? [this.outside(`${word}:${name}`, name, service.category, 'existing', service.icon, service)] : undefined;
  }

  private byName(word: string, name: string): string[] | undefined {
    const label = this.catalog.aws(word)?.label;
    const found = [...this.boxes].filter(([, inst]) => this.describe(inst).service.label === label && rules.NAME_ATTRIBUTES.some((a) => inst.attr(a) !== undefined && textOf(inst.attr(a)) === name));
    return found.length ? found.map(([id]) => id) : undefined;
  }

  // ---- permissions

  private readPolicies(inst: Inst) {
    if (inst.res.mode === 'module' || !/^aws/.test(inst.type)) return;
    const mine = this.owners(inst);
    if (!mine.length) return;
    if (IDENTITY.test(inst.type)) {
      const policies = [inst.attr('policy'), ...listOf(inst.attr('inline_policy')).map((p) => (p instanceof Obj ? p.get('policy') : undefined))];
      for (const s of policies.flatMap((p) => statements(p))) if (s.allow) for (const who of mine) this.mayUse(who, s, inst);
      for (const arn of listOf(inst.attr('managed_policy_arns'))) for (const who of mine) this.awsPolicy(who, textOf(arn), inst);
      return;
    }
    if (/^aws_iam_(role|user|group)?_?policy_attachment$/.test(inst.type)) {
      for (const who of mine) this.awsPolicy(who, textOf(inst.attr('policy_arn')), inst);
      return;
    }
    for (const [name, value] of inst.attrs.map) {
      if (!rules.POLICY.test(name) || name === 'assume_role_policy') continue;
      for (const s of statements(value)) {
        if (!s.allow) continue;
        // who may reach this resource: a role, or the source named in a condition
        const use = uses(s.actions).find((u) => u.service !== '*');
        const verb = use?.verb ?? '';
        for (const from of [...s.principals.flatMap((p) => p.ids), ...s.conditions]) {
          for (const who of this.meant(from)) for (const me of mine) if (!mine.includes(who)) this.arrow(...(use?.takes ? [me, who] : [who, me]) as [string, string], verb, inst.address, 'access', use?.takes ? 1 : 2);
        }
      }
    }
  }

  /** The boxes behind an ARN or a reference in a policy. */
  private meant(v: Val): string[] {
    const found: string[] = [];
    walk(v, (x) => {
      if (x instanceof Ref && !this.isIgnored(x.inst) && !this.isFrame(x.inst)) found.push(...this.owners(x.inst));
    });
    if (!found.length && textOf(v).startsWith('arn:')) found.push(...(this.byArn(textOf(v), false) ?? []));
    return [...new Set(found)];
  }

  private mayUse(who: string, s: Statement, inst: Inst) {
    const all = uses(s.actions);
    for (const use of all) {
      const service = use.service === 'ssm' && s.actions.every((a) => /Parameter/.test(a)) ? parameterStore(this.catalog.aws('ssm')!) : this.catalog.aws(use.service);
      const go = (target: string) => {
        if (use.takes) this.arrow(target, who, use.verb, inst.address, 'access', 1);
        else this.arrow(who, target, use.verb, inst.address, 'access', 2);
      };
      if (!service) continue;
      let hit = false;
      let open = !s.resources.length;
      for (const resource of s.resources) {
        const refs: Inst[] = [];
        walk(resource, (x) => {
          if (x instanceof Ref && !this.isIgnored(x.inst)) refs.push(x.inst);
        });
        for (const ref of refs) {
          const kind = this.kindOf(ref);
          if (kind === 'frame' || kind === 'plumbing' || (kind === 'helper' && !/^aws_(ecs|sagemaker)/.test(ref.type))) {
            hit = true;
            continue;
          }
          const label = this.describe(ref).service.label;
          if (label !== service.label && all.length > 1 && !(label === 'Aurora' && service.label === 'RDS')) continue;
          hit = true;
          this.owners(ref).forEach(go);
        }
        if (refs.length) continue;
        const named = this.byArn(textOf(resource), false);
        const right = named?.filter((id) => this.nodes.get(id)?.service === service.label);
        if (right?.length) {
          hit = true;
          right.forEach(go);
        } else open = true;
      }
      if (hit || !open || rules.NOISE.has(use.service) || use.looks) continue;
      // the code creates nothing of this service that the permission names: the service itself is what is used
      const same = [...this.nodes.values()].filter((n) => n.service === service.label && (n.role === 'service' || n.role === 'module') && n.id !== who);
      if (same.length === 1) go(same[0].id);
      else if (!same.length && this.nodes.get(who)?.service !== service.label) go(this.used(service));
    }
  }

  /** AWS's own policies, such as AmazonDynamoDBReadOnlyAccess, only when the code has one thing they can mean. */
  private awsPolicy(who: string, arn: string, inst: Inst) {
    const [, word, access] = /:aws:policy\/(?:service-role\/)?(?:Amazon|AWS)(\w+?)(FullAccess|ReadOnlyAccess|ReadOnly|PowerUser)$/.exec(arn) ?? [];
    const service = word && this.catalog.aws(word);
    if (!service || rules.NOISE.has(word.toLowerCase())) return;
    const same = [...this.nodes.values()].filter((n) => n.service === service.label && n.id !== who && n.role === 'service');
    if (same.length === 1) this.arrow(who, same[0].id, access.startsWith('ReadOnly') ? 'reads' : 'reads and writes', inst.address, 'access', 2);
  }

  // ---- firewall rules and Kubernetes selectors

  private firewalls() {
    const allow = (from: Val | undefined, to: Inst[], port: Val | undefined, why: Inst) => {
      const sources: Inst[] = [];
      walk(from, (v) => {
        if (v instanceof Ref && SECURITY_GROUP.test(v.inst.type)) sources.push(v.inst);
      });
      for (const a of new Set(sources.flatMap((s) => this.owners(s)).slice(0, 8))) {
        for (const b of new Set(to.flatMap((t) => this.owners(t)).slice(0, 8))) {
          if (a === b || this.edges.has(`${a} → ${b}`) || this.edges.has(`${b} → ${a}`)) continue;
          const number = known(port);
          this.arrow(a, b, typeof number === 'number' && number > 0 ? `port ${number}` : '', why.address, 'network', 1);
        }
      }
    };
    const groups = (v: Val | undefined) => {
      const found: Inst[] = [];
      walk(v, (x) => {
        if (x instanceof Ref && SECURITY_GROUP.test(x.inst.type)) found.push(x.inst);
      });
      return found;
    };
    for (const inst of this.insts) {
      if (SECURITY_GROUP.test(inst.type)) {
        for (const rule of listOf(inst.attr('ingress'))) if (rule instanceof Obj) allow(rule.get('security_groups'), [inst], rule.get('to_port'), inst);
      } else if (inst.type === 'aws_security_group_rule' && textOf(inst.attr('type')) === 'ingress') allow(inst.attr('source_security_group_id'), groups(inst.attr('security_group_id')), inst.attr('to_port'), inst);
      else if (inst.type === 'aws_vpc_security_group_ingress_rule') allow(inst.attr('referenced_security_group_id'), groups(inst.attr('security_group_id')), inst.attr('to_port'), inst);
    }
  }

  /** A Kubernetes service finds its pods by their labels, not by a reference. */
  private selectors() {
    const at = (v: Val | undefined, ...path: string[]): Val | undefined => path.reduce<Val | undefined>((x, p) => (Array.isArray(x) ? x[0] : x) instanceof Obj ? ((Array.isArray(x) ? x[0] : x) as Obj).get(p) : undefined, v);
    const plain = (v: Val | undefined) => {
      const map = v === undefined ? undefined : toJson(v);
      return map && typeof map === 'object' && !Array.isArray(map) && Object.keys(map).length ? (map as Record<string, unknown>) : undefined;
    };
    const pods = this.insts.filter((i) => /^kubernetes_(deployment|stateful_set|daemon_?set|pod)/.test(i.type));
    for (const service of this.insts.filter((i) => /^kubernetes_service(_v1)?$/.test(i.type) && i.res.mode === 'managed')) {
      const wanted = plain(at(service.attr('spec'), 'selector'));
      if (!wanted) continue;
      for (const pod of pods) {
        const labels = plain(at(pod.attr('spec'), 'template', 'metadata', 'labels')) ?? plain(at(pod.attr('metadata'), 'labels'));
        if (labels && Object.entries(wanted).every(([k, v]) => labels[k] === v)) this.arrow(this.box(service), this.box(pod), 'sends traffic to', service.address, 'flow', 3);
      }
    }
  }

  // ---- the finished chart

  private tidy() {
    for (const [id, edge] of this.edges) {
      const back = this.edges.get(`${edge.to} → ${edge.from}`);
      // "triggers" already says that a function reads from its queue; a bare reference adds nothing to a named arrow
      if (back && (edge.weight < back.weight || (edge.weight === back.weight && !edge.label && back.label)) && (edge.weight <= 1 || !edge.label)) {
        back.why.push(...edge.why.filter((w) => !back.why.includes(w)));
        this.edges.delete(id);
      }
    }
    const linked = new Set([...this.edges.values()].flatMap((e) => [e.from, e.to]));
    for (const node of this.nodes.values()) if (node.role !== 'service' && node.role !== 'module' && !linked.has(node.id)) this.nodes.delete(node.id);
    // a setting for the whole service joins the only box of that service
    for (const [id, inst] of this.boxes) {
      const node = this.nodes.get(id);
      if (!node || linked.has(id) || rules.BOXES.has(inst.type) || inst.res.mode !== 'managed') continue;
      const same = [...this.nodes.values()].filter((n) => n.service === node.service && n.provider === node.provider && rules.BOXES.has(this.boxes.get(n.id)?.type ?? ''));
      if (same.length === 1) this.merge(id, same[0].id);
    }

    // copies that do the same in the same place become one box with a number
    const groups = new Map<Res, string[]>();
    for (const [id, inst] of this.boxes) if (inst.res.instances.length > 1 && this.nodes.has(id)) groups.set(inst.res, [...(groups.get(inst.res) ?? []), id]);
    for (const [res, ids] of groups) {
      const signature = (id: string) => [...this.edges.values()].filter((e) => e.from === id || e.to === id).map((e) => (e.from === id ? `> ${e.to} ${e.label}` : `< ${e.from} ${e.label}`)).sort().join('|');
      const same = new Map<string, string[]>();
      for (const id of ids) {
        const key = ids.length >= MERGE_FROM ? '' : signature(id);
        same.set(key, [...(same.get(key) ?? []), id]);
      }
      for (const [first, ...others] of same.values()) {
        if (!others.length) continue;
        const node = this.nodes.get(first)!;
        node.count += others.length + (same.size === 1 ? res.hidden : 0);
        node.name = same.size === 1 ? (rules.PLAIN_NAMES.test(res.name) && res.mod.address ? this.nameOf(this.boxes.get(first)!).replace(/ \d+$/, '') : res.name) : [first, ...others].map((id) => this.nodes.get(id)!.name).join(', ');
        for (const other of others) this.merge(other, first);
      }
    }
  }

  private readonly merged = new Map<string, string>();

  private merge(from: string, into: string) {
    this.merged.set(from, into);
    this.nodes.delete(from);
    for (const [id, edge] of [...this.edges]) {
      if (edge.from !== from && edge.to !== from) continue;
      this.edges.delete(id);
      const [a, b] = [edge.from === from ? into : edge.from, edge.to === from ? into : edge.to];
      for (const why of edge.why) this.arrow(a, b, edge.label, why, edge.kind, edge.weight);
    }
  }

  private now(id: string) {
    return this.merged.get(id) ?? id;
  }

  /** The network and subnet a box is in. */
  private frames(): FlowFrame[] {
    const frames = new Map<string, FlowFrame>();
    const frameOf = (inst: Inst, kind: FlowFrame['kind'], parent?: string) => {
      // all subnets of one block are one frame
      const id = `frame:${kind === 'network' ? inst.address : inst.res.address}`;
      if (!frames.has(id)) {
        const single = inst.res.instances.length <= 1;
        const name = inst.res.mode === 'module' ? inst.res.name : single || kind === 'network' ? this.nameOf(inst) : inst.res.name;
        frames.set(id, { id, kind, name, parent, gateways: [], parts: [] });
      }
      return id;
    };
    const kindOf = (inst: Inst, tail: string[]): FlowFrame['kind'] | undefined => {
      if (inst.res.mode === 'module') return this.isFrame(inst) || /subnet|^vpc_(id|arn)$|^network/.test(tail[0] ?? '') ? (/subnet/.test(tail[0] ?? '') ? 'subnet' : 'network') : undefined;
      return rules.FRAMES[inst.type] ?? (this.isFrame(inst) ? 'subnet' : undefined);
    };
    const networkOf = (subnet: Inst): Inst | undefined => (subnet.res.mode === 'module' ? subnet : this.links(subnet).find((l) => kindOf(l.to, l.tail) === 'network')?.to);
    const reach = (inst: Inst, depth: number, found: { subnets: Inst[]; networks: Inst[]; weak: Inst[]; spaces: Inst[] }) => {
      for (const { to, tail, path, policy } of this.links(inst)) {
        if (policy || /^(depends_on|lifecycle|tags|provider)$/.test(path[0] ?? '')) continue;
        const kind = kindOf(to, tail);
        if (kind === 'subnet') found.subnets.push(to);
        else if (kind === 'network') found.networks.push(to);
        else if (kind === 'namespace') found.spaces.push(to);
        else if (SECURITY_GROUP.test(to.type)) found.weak.push(...this.links(to).filter((l) => kindOf(l.to, l.tail) === 'network').map((l) => l.to));
        else if (depth < 3 && to.res.mode !== 'data' && this.isHelper(to) && !/vpc_link|_role$|_project$/.test(to.type)) reach(to, depth + 1, found);
      }
      return found;
    };

    for (const [id, inst] of this.boxes) {
      const node = this.nodes.get(id);
      if (!node || rules.NAMES.test(inst.type) || /^aws_(cloudfront|globalaccelerator|ec2_transit_gateway$|apigateway|api_gateway|ram_)/.test(inst.type) || inst.res.mode === 'data') continue;
      const { subnets, networks, weak, spaces } = reach(inst, 0, { subnets: [], networks: [], weak: [], spaces: [] });
      if (spaces.length) {
        node.frame = frameOf(spaces[0], 'namespace');
        continue;
      }
      const network = subnets.map(networkOf).find(Boolean) ?? networks[0] ?? (subnets.length ? undefined : weak[0]);
      const outer = network && network !== inst ? frameOf(network, 'network') : undefined;
      const blocks = new Set(subnets.map((s) => s.res));
      node.frame = blocks.size === 1 && subnets[0].res.mode !== 'module' ? frameOf(subnets[0], 'subnet', outer) : outer;
    }
    return [...frames.values()];
  }

  private people() {
    const into = (id: string) => [...this.edges.values()].filter((e) => e.to === id).map((e) => this.boxes.get(e.from)?.type ?? '');
    const doors: string[] = [];
    for (const [id, inst] of this.boxes) {
      if (!this.nodes.has(id) || !rules.ENTRANCES.has(inst.type) || inst.res.mode === 'data') continue;
      if (/^aws_(lb|alb|elb)$/.test(inst.type) && (known(inst.attr('internal')) === true || known(inst.attr('scheme')) === 'internal')) continue;
      if (rules.NAMES.test(inst.type) && ![...this.edges.values()].some((e) => e.from === id)) continue;
      if (into(id).some((type) => rules.ENTRANCES.has(type))) continue;
      doors.push(id);
    }
    for (const inst of this.insts) {
      if (inst.type === 'aws_lambda_function_url' && !this.owners(inst).some((o) => into(o).some((t) => rules.ENTRANCES.has(t)))) doors.push(...this.owners(inst).map((o) => this.now(o)));
    }
    if (!doors.length) return;
    const users = this.outside('users', 'Users', 'other', 'outside', 'users');
    for (const door of new Set(doors)) this.arrow(users, door, '', '', 'flow', 0);
  }

  /** Tells what does the work from what looks after it. */
  private sides() {
    const edges = [...this.edges.values()];
    const side = new Set([...this.nodes.values()].filter((n) => rules.SUPPORT.test(n.service) && n.role !== 'outside').map((n) => n.id));
    // what changes the settings of other services looks after them too
    for (const e of edges) if (rules.CHANGES.test(e.label)) side.add(e.from);
    for (let more = true; more; ) {
      more = false;
      for (const { id } of this.nodes.values()) {
        const beside = edges.filter((e) => e.from === id || e.to === id).map((e) => (e.from === id ? e.to : e.from));
        if (side.has(id) || !beside.length || !beside.every((b) => side.has(b))) continue;
        side.add(id);
        more = true;
      }
    }
    for (const id of side) if (this.nodes.has(id)) this.nodes.get(id)!.support = true;
  }

  private result(root: string, frames: FlowFrame[]): Flow {
    const byId = new Map(frames.map((f) => [f.id, f]));
    const networks = frames.filter((f) => f.kind === 'network');
    const resources: ResourceRow[] = [];
    const gateways = new Map<FlowFrame, string[]>();
    const seen = new Map<string, Set<string>>();
    const put = (id: string, inst: Inst) => {
      const parts = (this.nodes.get(id) ?? byId.get(id))?.parts;
      if (!parts) return false;
      const place = this.place(inst);
      const known = seen.get(id) ?? new Set();
      seen.set(id, known);
      if (known.has(place.address)) return true;
      known.add(place.address);
      if (this.boxes.get(id) === inst) parts.unshift(place);
      else parts.push(place);
      return true;
    };

    /** the frame a route table or another setting of a network belongs to */
    const frameFor = (inst: Inst, depth = 0): string | undefined => {
      if (this.isFrame(inst)) return [`frame:${inst.address}`, `frame:${inst.res.address}`].find((id) => byId.has(id)) ?? (depth < 4 ? this.links(inst).map((l) => (this.isFrame(l.to) ? frameFor(l.to, depth + 1) : undefined)).find(Boolean) : undefined);
      if (depth >= 4) return undefined;
      for (const { to } of this.links(inst)) {
        if (to === inst || !(this.isFrame(to) || rules.PLUMBING.test(to.type))) continue;
        const found = frameFor(to, depth + 1);
        if (found) return found;
      }
      return undefined;
    };

    for (const inst of this.insts) {
      const kind = this.kindOf(inst);
      let on: string[] = [];
      if (kind === 'frame' || kind === 'plumbing') {
        const group = SECURITY_GROUP.test(inst.type) ? inst : /security_group/.test(inst.type) ? this.links(inst).find((l) => SECURITY_GROUP.test(l.to.type))?.to : undefined;
        on = group ? this.owners(group).map((o) => this.now(o)) : [];
        const frame = on.length ? undefined : (frameFor(inst) ?? (kind === 'plumbing' && networks.length === 1 ? networks[0].id : undefined));
        if (frame) {
          on = [frame];
          const gateway = inst.res.mode === 'managed' && rules.GATEWAYS[inst.type];
          const outer = byId.get(byId.get(frame)?.parent ?? frame);
          if (gateway && outer) gateways.set(outer, [...(gateways.get(outer) ?? []), gateway]);
        }
        // a network that nothing is in, or a setting that belongs to nothing, is a box itself
        if (!on.length && inst.res.mode === 'managed') on = [this.box(inst)];
      } else if (kind !== 'ignored') on = this.owners(inst).map((o) => this.now(o));
      on = [...new Set(on)].filter((id) => put(id, inst));
      if (!on.length && inst.res.mode !== 'data' && kind !== 'ignored') on = [this.box(inst)].filter((id) => put(id, inst));
      const { service, provider, kind: what } = this.describe(inst);
      resources.push({
        ...this.place(inst),
        service: service.label,
        kind: what,
        provider,
        category: service.category,
        icon: service.icon,
        mode: inst.res.mode,
        on,
        refs: [...new Set(this.links(inst).filter((l) => l.to !== inst && !(this.isIgnored(l.to) && l.to.res.mode === 'data')).map((l) => l.to.address))],
      });
    }
    for (const [frame, names] of gateways) {
      for (const name of new Set(names)) {
        const count = names.filter((n) => n === name).length;
        frame.gateways.push(count > 1 ? `${name} ×${count}` : name);
      }
    }
    const nodes = [...this.nodes.values()];
    return {
      root,
      nodes,
      edges: [...this.edges.values()].filter((e) => this.nodes.has(e.from) && this.nodes.has(e.to)).map(({ weight: _, ...e }) => ({ ...e, why: e.why.filter(Boolean) })),
      frames,
      resources,
      off: this.off,
      problems: this.project.problems,
      unlisted: [...this.unlisted].sort(),
    };
  }
}

const parameterStore = (ssm: Service): Service => ({ ...ssm, name: 'Parameter Store', label: 'Parameter Store' });
const listOf = (v: Val | undefined): Val[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const VPC = 'VPC (Virtual Private Cloud)';
/** The words in an ARN that aren't names. */
const GENERIC = /^(function|table|stream|index|topic|queue|rule|restapis|apis|stateMachine|cluster|service|task-definition|repository|secret|parameter|bot|bot-alias|instance|project|key|event-bus|schedule|default|userpool|workgroup|db|deliverystream|foundation-model|inference-profile|live|\$LATEST)$/;
const MODULE_NAMES: Record<string, string> = Object.assign(Object.create(null), {
  'step-functions': 'states', 'security-group': 'ec2', 'eventbridge': 'events', 'dynamodb-table': 'dynamodb', 's3-bucket': 's3', 'rds-aurora': 'rds', alb: 'elasticloadbalancing', nlb: 'elasticloadbalancing', elb: 'elasticloadbalancing', vpc: 'vpc',
  'apigateway-v2': 'apigatewayv2', 'ec2-instance': 'ec2', 'notify-slack': 'lambda', 'managed-service-grafana': 'grafana', 'managed-service-prometheus': 'aps', 'key-pair': 'ec2', autoscaling: 'autoscaling', 'msk-kafka-cluster': 'kafka',
});
