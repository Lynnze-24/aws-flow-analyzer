import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * Turns catalog/raw (what the registry says) and catalog/aws-services.txt (labels and icons) into engine/catalog:
 *   npm run catalog                     the lists
 *   npm run catalog -- <icon folder>    the lists and AWS's icons, from the unpacked package of
 *                                       https://aws.amazon.com/architecture/icons
 */
const root = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const out = join(root, 'engine/catalog');
const iconFolder = process.argv[2];
const icons = join(root, 'web/public/icons/aws');

// ---- AWS: labels and icons from the hand-written table

const lines = (await readFile(join(root, 'catalog/aws-services.txt'), 'utf8')).split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
const table = new Map(
  lines.map((line) => {
    const [, extra, name, label, icon] = line.match(/^(\+?)(.+?) = (.+?) \| (.+)$/) ?? [];
    if (!name) throw new Error(`Can't read: ${line}`);
    return [name, { label, icon, extra: Boolean(extra) }];
  }),
);

/** AWS's icon folders, in the app's own categories. */
const FOLDERS = {
  Analytics: 'analytics', 'Application-Integration': 'integration', 'Artificial-Intelligence': 'ai', Blockchain: 'other',
  'Business-Applications': 'business', 'Cloud-Financial-Management': 'management', Compute: 'compute', Containers: 'containers',
  'Customer-Enablement': 'other', Databases: 'database', 'Developer-Tools': 'developer', 'End-User-Computing': 'business',
  'Front-End-Web-Mobile': 'web', Games: 'other', 'Internet-of-Things': 'iot', 'Management-Tools': 'management',
  'Media-Services': 'media', 'Migration-Modernization': 'migration', 'Networking-Content-Delivery': 'network',
  'Quantum-Technologies': 'other', Satellite: 'other', 'Security-Identity': 'security', Storage: 'storage', 'General-Icons': 'other',
};

/** Single resources that have a well-known picture of their own. */
const RESOURCE_ICONS = {
  'nat-gateway': 'Networking-Content-Delivery/Res_Amazon-VPC_NAT-Gateway',
  'internet-gateway': 'Networking-Content-Delivery/Res_Amazon-VPC_Internet-Gateway',
  'vpc-endpoint': 'Networking-Content-Delivery/Res_Amazon-VPC_Endpoints',
  'application-load-balancer': 'Networking-Content-Delivery/Res_Elastic-Load-Balancing_Application-Load-Balancer',
  'network-load-balancer': 'Networking-Content-Delivery/Res_Elastic-Load-Balancing_Network-Load-Balancer',
  'hosted-zone': 'Networking-Content-Delivery/Res_Amazon-Route-53-Hosted-Zone',
};

const slug = (icon) => icon.replace(/^category:/, 'category-').replace(/^(AWS|Amazon)-/, '').toLowerCase();
const known = new Map(); // icon name -> category, kept in a file so that a run without the icons gives the same result
const knownFile = join(root, 'catalog/aws-icons.json');
if (iconFolder) {
  const base = (await readdir(iconFolder)).find((f) => f.startsWith('Architecture-Service-Icons'));
  const date = base.split('_')[1];
  const wanted = new Set([...table.values()].map((s) => s.icon));
  await rm(icons, { recursive: true, force: true });
  await mkdir(icons, { recursive: true });
  for (const folder of (await readdir(join(iconFolder, base))).filter((f) => f.startsWith('Arch_'))) {
    const category = FOLDERS[folder.replace('Arch_', '')];
    if (!category) throw new Error(`New icon folder: ${folder}`);
    for (const file of await readdir(join(iconFolder, base, folder, '48'))) {
      const icon = file.match(/^Arch_(.+)_48\.svg$/)?.[1];
      if (!wanted.has(icon) || known.has(icon)) continue;
      known.set(icon, category);
      await copyFile(join(iconFolder, base, folder, '48', file), join(icons, `${slug(icon)}.svg`));
    }
  }
  for (const icon of wanted) {
    if (!icon.startsWith('category:')) continue;
    const name = icon.slice('category:'.length);
    await copyFile(join(iconFolder, `Category-Icons_${date}/Arch-Category_48/Arch-Category_${name}_48.svg`), join(icons, `${slug(icon)}.svg`));
    known.set(icon, FOLDERS[name]);
  }
  for (const [name, path] of Object.entries(RESOURCE_ICONS)) {
    const [folder, file] = path.split('/');
    const from = join(iconFolder, `Resource-Icons_${date}/Res_${folder}`);
    const nested = (await readdir(from)).includes('Res_48_Light') ? 'Res_48_Light' : '';
    const found = (await readdir(join(from, nested))).find((f) => f.startsWith(`${file}_48`) && f.endsWith('.svg'));
    if (!found) throw new Error(`No icon ${path}`);
    await copyFile(join(from, nested, found), join(icons, `${name}.svg`));
  }
  await writeFile(knownFile, `${JSON.stringify(Object.fromEntries([...known].sort()), null, 1)}\n`);
} else {
  for (const [icon, category] of Object.entries(JSON.parse(await readFile(knownFile, 'utf8')))) known.set(icon, category);
}
for (const [name, { icon }] of table) if (!known.has(icon)) throw new Error(`${name}: AWS has no icon ${icon}`);

// ---- Other providers: a category from the words in the service and type name

const WORDS = [
  ['database', /sql|database|\bdb\b|_db|postgres|mysql|mongo|redis|cache|spanner|bigtable|firestore|cosmos|cassandra|dynamo|alloydb|maria|oracle|clickhouse|neo4j|influx/],
  ['containers', /kubernetes|k8s|container|cluster|\bgke\b|\baks\b|helm|docker|registry|artifact|pod|deployment|daemon|stateful|namespace|nomad|openshift/],
  ['ai', /\bai\b|_ai_|vertex|machine.?learning|cognitive|openai|dialogflow|vision|speech|\bml\b|bot\b|notebook|model/],
  ['analytics', /bigquery|analytics|synapse|dataproc|dataflow|databricks|data.?factory|kusto|hdinsight|warehouse|snowflake|looker|data.?catalog|dataplex|stream|elastic|search|logstash|purview|fabric/],
  ['integration', /pub.?sub|queue|topic|event|servicebus|message|messaging|kafka|logic.?app|workflow|schedul|webhook|integration|connector|notification/],
  ['identity', /iam|identity|\buser|group|role|oauth|\bsaml|sso|permission|access|account|member|principal|auth|tenant|\bteam|organi[sz]ation|project/],
  ['security', /security|firewall|\bwaf\b|secret|key.?vault|vault|kms|certificate|\bcert|policy|encryption|threat|guard|defender|shield|password|token|key\b/],
  ['network', /network|vpc|vnet|subnet|route|gateway|\bdns\b|zone|record|load.?balanc|\blb\b|proxy|\bip\b|address|vpn|peering|\bcdn\b|traffic|interface|vlan|bgp|nat\b|domain|tunnel|interconnect/],
  ['storage', /storage|bucket|disk|volume|\bfile|blob|backup|snapshot|\bnfs\b|object|share|image/],
  ['monitoring', /monitor|\blog|alert|dashboard|metric|trace|observab|incident|on.?call|escalation|synthetic|slo\b|uptime|status/],
  ['developer', /build|pipeline|repository|deploy|\bci\b|source|\bgit|branch|environment|release|code|package|runner|template/],
  ['compute', /compute|instance|virtual.?machine|\bvm\b|server|function|app.?service|web.?app|\bapp\b|worker|lambda|droplet|autoscal|cloud.?run|host|node|batch|job|\bsite\b/],
];
const categoryOf = (text) => WORDS.find(([, words]) => words.test(text.toLowerCase().replaceAll('_', ' ')) || words.test(text.toLowerCase()))?.[0] ?? 'other';

const LABELS = {
  aws: 'AWS', awscc: 'AWS', azurerm: 'Azure', azuread: 'Microsoft Entra ID', azapi: 'Azure', azurestack: 'Azure Stack', google: 'Google Cloud',
  'google-beta': 'Google Cloud', kubernetes: 'Kubernetes', helm: 'Helm', oci: 'Oracle Cloud', alicloud: 'Alibaba Cloud', ibm: 'IBM Cloud',
  tencentcloud: 'Tencent Cloud', github: 'GitHub', gitlab: 'GitLab', cloudflare: 'Cloudflare', datadog: 'Datadog', digitalocean: 'DigitalOcean',
  mongodbatlas: 'MongoDB Atlas', newrelic: 'New Relic', pagerduty: 'PagerDuty', tfe: 'HCP Terraform', hcp: 'HCP', vault: 'Vault', tls: 'TLS',
  ovh: 'OVHcloud', hcloud: 'Hetzner Cloud', fortios: 'FortiOS', vsphere: 'vSphere', aap: 'Ansible Automation Platform', ad: 'Active Directory', dns: 'DNS', ode: 'IBM ODE',
};
const title = (text) => text.replaceAll(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

// ---- CloudFormation and IAM name the services in their own way: "AWS::Lex::Bot", "bedrock:InvokeModel"

const ALIASES = JSON.parse(await readFile(join(root, 'catalog/aws-aliases.json'), 'utf8'));
const squash = (text) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, '');

// ---- Write everything

const raw = await Promise.all((await readdir(join(root, 'catalog/raw'))).map(async (f) => JSON.parse(await readFile(join(root, 'catalog/raw', f), 'utf8'))));
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const index = {}; // type prefix -> file, label
const totals = { providers: 0, types: 0 };
const awsServiceOf = {}; // squashed name -> service of the aws provider

function pack(p, prefix, serviceOf) {
  const services = [];
  const at = new Map();
  const number = (service) => {
    if (!at.has(service.name)) at.set(service.name, services.push(service) - 1);
    return at.get(service.name);
  };
  const list = (types) => {
    const result = {};
    for (const [type, name] of Object.entries(types).sort()) result[type.startsWith(`${prefix}_`) ? type.slice(prefix.length + 1) : type] = number(serviceOf(type, name));
    return result;
  };
  return { provider: p.provider, version: p.version, label: LABELS[prefix] ?? title(p.provider.split('/')[1]), types: list(p.types), data: list(p.data), services };
}

const aws = raw.find((p) => p.provider === 'hashicorp/aws');
const missing = [...new Set([...Object.values(aws.types), ...Object.values(aws.data)])].filter((s) => s && !table.has(s));
if (missing.length) throw new Error(`Not in aws-services.txt: ${missing.join(', ')}`);
const awsService = (name) => {
  const { label, icon } = table.get(name);
  return { name, label, icon: slug(icon), category: known.get(icon) };
};
// the documentation leaves out the old names of the load balancer types
for (const type of Object.keys(aws.types)) if (/^aws_lb($|_)/.test(type) && !/cookie|ssl/.test(type)) aws.types[type.replace('aws_lb', 'aws_alb')] ??= aws.types[type];

for (const [type, name] of Object.entries(aws.types)) {
  const parts = type.split('_').slice(1);
  for (let i = parts.length; i > 0; i--) (awsServiceOf[squash(parts.slice(0, i).join(''))] ??= {})[name] = (awsServiceOf[squash(parts.slice(0, i).join(''))]?.[name] ?? 0) + 1;
}
const resolveAws = (word) => {
  const key = squash(word);
  if (ALIASES[key]) {
    if (!table.has(ALIASES[key])) throw new Error(`aws-aliases.json: ${key} -> ${ALIASES[key]} isn't in aws-services.txt`);
    return ALIASES[key];
  }
  const counted = awsServiceOf[key];
  return counted && Object.entries(counted).sort((a, b) => b[1] - a[1])[0][0];
};

const unresolved = new Set();
for (const p of raw.sort((a, b) => a.provider.localeCompare(b.provider))) {
  const name = p.provider.split('/')[1];
  if (p.provider === 'hashicorp/google' || p.provider === 'hashicorp/google-beta') {
    // one page describes several permission types: google_organization_iam -> ..._iam_policy, _binding, _member
    for (const [type, service] of Object.entries(p.types)) {
      const page = type.replace(/^google_google_/, 'google_');
      if (page !== type) delete p.types[type];
      if (/_iam$/.test(page)) {
        delete p.types[page];
        for (const kind of ['policy', 'binding', 'member', 'audit_config']) p.types[`${page}_${kind}`] = service;
      } else p.types[page] = service;
    }
  }
  if (!Object.keys(p.types).length && !Object.keys(p.data).length) continue;
  const prefix = Object.keys({ ...p.types, ...p.data })[0].split('_')[0];
  let packed;
  if (name === 'aws') {
    packed = pack(p, 'aws', (_, service) => awsService(service));
    packed.extra = Object.fromEntries([...table].filter(([, s]) => s.extra).map(([n]) => [n, awsService(n)]));
    packed.aliases = {};
  } else if (name === 'awscc') {
    packed = pack(p, 'awscc', (type) => {
      const service = resolveAws(type.split('_')[1]);
      if (service) return awsService(service);
      unresolved.add(type.split('_')[1]);
      return { name: type.split('_')[1], label: title(type.split('_')[1]), icon: 'cloud-control-api', category: 'other' };
    });
  } else {
    packed = pack(p, prefix, (type, service) => {
      const short = type.startsWith(`${prefix}_`) ? type.slice(prefix.length + 1) : type;
      const own = service && !/deprecated|stable|preview|^base$/i.test(service) ? service.replace(/\s+/g, ' ').trim() : '';
      const words = `${short} ${own}`;
      return own ? { name: own, label: own, category: categoryOf(words) } : { name: `~${categoryOf(words)}`, label: '', category: categoryOf(words) };
    });
  }
  const file = p.provider.replace('/', '__').toLowerCase();
  packed.prefix = prefix;
  await writeFile(join(out, `${file}.json`), JSON.stringify(packed));
  // several providers can share a prefix: the official one, then the larger one, is the usual meaning
  const size = Object.keys(p.types).length + (p.tier === 'official' ? 1e6 : 0) - (/beta/.test(name) ? 1e6 : 0);
  (index[prefix] ??= []).push({ provider: p.provider, file, label: packed.label, size });
  totals.providers++;
  totals.types += Object.keys(p.types).length;
}
if (unresolved.size) console.log(`CloudFormation services without an AWS service: ${[...unresolved].join(' ')}`);

// every way to name an AWS service
const awsFile = join(out, 'hashicorp__aws.json');
const packedAws = JSON.parse(await readFile(awsFile, 'utf8'));
for (const key of new Set([...Object.keys(awsServiceOf), ...Object.keys(ALIASES)])) packedAws.aliases[key] = resolveAws(key);
// only the short ones: one word of a type name, or an alias
const firstWords = new Set(Object.keys(aws.types).map((t) => squash(t.split('_')[1])));
for (const key of Object.keys(packedAws.aliases)) if (!firstWords.has(key) && !ALIASES[key]) delete packedAws.aliases[key];
await writeFile(awsFile, JSON.stringify(packedAws));

const summary = {};
for (const [prefix, list] of Object.entries(index).sort()) summary[prefix] = list.sort((a, b) => b.size - a.size).map(({ provider, file, label }) => ({ provider, file, label }));
await writeFile(join(out, 'index.json'), JSON.stringify({ totals, prefixes: summary }));
console.log(`${totals.providers} providers, ${totals.types} resource types, ${packedAws.services.length} AWS services, ${known.size} AWS icons`);
