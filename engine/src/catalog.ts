/*
 * Which service a Terraform type belongs to. The lists come from the Terraform registry (scripts/build-catalog.mjs), one
 * file per provider, and only the ones a project uses are loaded.
 */

export interface Service {
  name: string;
  label: string;
  category: string;
  icon?: string;
}

export interface ProviderCatalog {
  provider: string;
  version: string;
  label: string;
  prefix: string;
  /** type without its prefix -> place in `services` */
  types: Record<string, number>;
  data: Record<string, number>;
  services: Service[];
  /** AWS only: services without a Terraform type, and other names of services ("states" -> Step Functions) */
  extra?: Record<string, Service>;
  aliases?: Record<string, string>;
}

export interface CatalogIndex {
  totals: { providers: number; types: number };
  prefixes: Record<string, { provider: string; file: string; label: string }[]>;
}

export interface Described {
  service: Service;
  provider: string;
  /** what kind of thing of that service: "queue", "event source mapping" */
  kind: string;
  /** whether the exact type is in the registry's list */
  listed: boolean;
}

const words = (type: string) => type.split('_').filter(Boolean);
export const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const own = <T>(object: Record<string, T> | undefined, key: string): T | undefined => (object && Object.hasOwn(object, key) ? object[key] : undefined);

/** Belongs to Terraform itself or only helps on the computer that runs it. */
export const UTILITY = /^(terraform_data$|null_|random_|time_|tls_|local_|archive_|template_|cloudinit_|external($|_)|http($|_)|terraform_remote_state$|dns_)/;

export class Catalog {
  private readonly loaded = new Map<string, ProviderCatalog>();
  private readonly starts = new Map<ProviderCatalog, Map<string, number>>();

  constructor(
    readonly index: CatalogIndex,
    private readonly load: (file: string) => Promise<ProviderCatalog>,
    private readonly files = new Map<string, Promise<ProviderCatalog>>(),
  ) {}

  /**
   * The lists that one project needs. `sources` are its required_providers: { google: 'hashicorp/google' }
   * Two projects can mean different providers with the same prefix, so each gets its own.
   */
  async open(types: Iterable<string>, sources: Record<string, string> = {}): Promise<Catalog> {
    const catalog = new Catalog(this.index, this.load, this.files);
    const prefixes = new Map<string, string[]>([['aws', []]]); // AWS always: names of services in permissions
    for (const type of types) {
      const [prefix = '', ...rest] = words(type);
      prefixes.set(prefix, [...(prefixes.get(prefix) ?? []), rest.join('_')]);
    }
    await Promise.all(
      [...prefixes].map(async ([prefix, used]) => {
        const choices = own(this.index.prefixes, prefix) ?? [];
        const wanted = own(sources, prefix)?.replace(/^registry\.(terraform\.io|opentofu\.org)\//, '').toLowerCase();
        const named = choices.filter((c) => c.provider.toLowerCase() === wanted);
        const lists = await Promise.all((named.length ? named : choices).map((c) => this.file(c.file)));
        // not said which one: the one that has most of the types
        const fits = (list: ProviderCatalog) => used.filter((t) => own(list.types, t) !== undefined).length;
        const best = lists.reduce<ProviderCatalog | undefined>((x, y) => (x && fits(x) >= fits(y) ? x : y), undefined);
        if (best) catalog.loaded.set(prefix, best);
      }),
    );
    return catalog;
  }

  private file(name: string) {
    let list = this.files.get(name);
    if (!list) {
      list = this.load(name);
      this.files.set(name, list);
      list.catch(() => this.files.delete(name)); // try again next time
    }
    return list;
  }

  provider(prefix: string) {
    return this.loaded.get(prefix);
  }

  describe(type: string, data = false): Described {
    const [prefix = type, ...rest] = words(type);
    const catalog = this.loaded.get(prefix);
    const short = rest.join('_');
    const first = data ? catalog?.data : catalog?.types;
    const at = own(first, short) ?? own(catalog?.types, short) ?? own(catalog?.data, short);
    const near = at ?? (catalog ? this.nearest(catalog, rest) : undefined);
    const provider = catalog?.label ?? prefix.replace(/^\w/, (c) => c.toUpperCase());
    const service = catalog && near !== undefined ? catalog.services[near] : { name: '', label: '', category: 'other' };
    return { service: { ...service, label: service.label || title(short || prefix) }, provider, kind: kindOf(rest, service), listed: at !== undefined };
  }

  /** A type that is newer than the list: the service of the types that start with the same words. */
  private nearest(catalog: ProviderCatalog, parts: string[]) {
    let starts = this.starts.get(catalog);
    if (!starts) {
      starts = new Map();
      for (const [type, service] of Object.entries(catalog.types)) {
        const all = words(type);
        for (let n = all.length; n > 0; n--) if (!starts.has(all.slice(0, n).join('_'))) starts.set(all.slice(0, n).join('_'), service);
      }
      this.starts.set(catalog, starts);
    }
    for (let n = parts.length; n > 0; n--) {
      const found = starts.get(parts.slice(0, n).join('_'));
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** An AWS service by the name it has in ARNs, permissions and CloudFormation: "states", "Lex", "s3". */
  aws(word: string): Service | undefined {
    const catalog = this.loaded.get('aws');
    const name = own(catalog?.aliases, squash(word));
    return name === undefined ? undefined : (catalog!.services.find((s) => s.name === name) ?? own(catalog!.extra, name));
  }
}

export const title = (text: string) => text.replaceAll('_', ' ').replace(/^\w/, (c) => c.toUpperCase());

/** "sqs_queue" of SQS is a "queue". */
function kindOf(parts: string[], service: Service) {
  const names = squash(`${service.name} ${service.label}`);
  let from = 0;
  while (from < parts.length - 1 && (names.includes(squash(parts[from])) || /^(db|cloudwatch|lb|alb|dx|docdb|sfn|msk|ec2)(v?\d)?$/.test(parts[from]) || names.includes(parts[from].replace(/v?\d+$/, '')))) from++;
  return parts.slice(from).join(' ');
}
