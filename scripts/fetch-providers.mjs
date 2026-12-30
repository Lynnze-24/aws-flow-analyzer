import { mkdir, readFile, writeFile } from 'node:fs/promises';

/*
 * Downloads the list of resource types of every official and partner provider from the Terraform registry:
 *   npm run fetch-providers
 * The result, catalog/raw/<owner>__<name>.json, holds only names: { version, types: { type: service } }.
 * `npm run catalog` turns it into what the app uses.
 */
const REGISTRY = 'https://registry.terraform.io/v2';
const OUT = new URL('../catalog/raw/', import.meta.url);
const AT_ONCE = 10;

async function get(path, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${REGISTRY}${path}`, { signal: AbortSignal.timeout(45_000) });
      if (res.ok) return await res.json();
      if (res.status === 404 || i === tries) throw new Error(`${res.status} ${path}`);
    } catch (error) {
      if (i === tries || /^404/.test(error.message)) throw error;
    }
    await new Promise((done) => setTimeout(done, i * 1500));
  }
}

async function providers(tier) {
  const found = [];
  for (let page = 1; page; ) {
    const { data, meta } = await get(`/providers?filter[tier]=${tier}&page[size]=100&page[number]=${page}`);
    found.push(...data.map((p) => ({ ...p.attributes, tier })));
    page = meta.pagination['next-page'];
  }
  return found;
}

const numbers = (version) => version.split(/[.-]/).map((n) => (/^\d+$/.test(n) ? Number(n) : -1));
function newest(versions) {
  const stable = versions.filter((v) => !v.attributes.version.includes('-'));
  return (stable.length ? stable : versions).sort((a, b) => {
    const [x, y] = [numbers(a.attributes.version), numbers(b.attributes.version)];
    for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  })[0];
}

async function types({ 'full-name': fullName, name, tier }) {
  const { included = [] } = await get(`/providers/${fullName}?include=provider-versions`);
  const version = newest(included.filter((i) => i.type === 'provider-versions'));
  if (!version) return null;
  const docs = await get(`/provider-versions/${version.id}?include=provider-docs`);
  const result = { provider: fullName, tier, version: version.attributes.version, types: {}, data: {} };
  for (const { attributes: doc } of docs.included ?? []) {
    const list = { resources: result.types, 'data-sources': result.data }[doc.category];
    if (!list || (doc.language && doc.language !== 'hcl')) continue;
    // some providers put their prefix into the page name, most don't
    const slug = doc.slug.replace(/\.html$/, '');
    const type = slug === name || slug.startsWith(`${name}_`) ? slug : `${name.replace(/-(beta|preview)$/, '')}_${slug}`;
    list[type.replaceAll('-', '_')] = doc.subcategory ?? '';
  }
  return result;
}

const only = process.argv.slice(2);
await mkdir(OUT, { recursive: true });
const queue = (await Promise.all(['official', 'partner'].map(providers))).flat().filter((p) => !only.length || only.includes(p['full-name']));
console.log(`${queue.length} providers`);

const failed = [];
let count = 0;
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let p; (p = queue.shift()); ) {
      const file = new URL(`${p['full-name'].replace('/', '__')}.json`, OUT);
      if (!only.length && (await readFile(file).catch(() => null))) continue; // so an interrupted run can go on
      try {
        const result = await types(p);
        if (!result) continue;
        await writeFile(file, `${JSON.stringify(result, null, 1)}\n`);
        count += Object.keys(result.types).length;
      } catch (error) {
        failed.push(`${p['full-name']}: ${error.message}`);
      }
    }
  }),
);
console.log(`${count} new resource types`);
if (failed.length) console.log(`Failed:\n${failed.join('\n')}`);
