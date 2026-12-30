import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface Item {
  pk: string;
  sk: string;
  /** when it may be deleted, in seconds */
  ttl?: number;
  [name: string]: unknown;
}

/** The table. Small on purpose, so that the tests can use one in memory. */
export interface Table {
  get<T extends Item>(pk: string, sk: string): Promise<T | undefined>;
  /** With `fresh`, only when there is none yet. Says whether it was written. */
  put(item: Item, fresh?: boolean): Promise<boolean>;
  /** Changes some values of an item that exists. Says whether there was one. */
  change(pk: string, sk: string, values: Record<string, unknown>): Promise<boolean>;
  /** Adds to a number and gives the new one. */
  add(pk: string, sk: string, name: string, by: number, ttl: number): Promise<number>;
  list<T extends Item>(pk: string, prefix: string, newestFirst?: boolean, most?: number): Promise<T[]>;
  remove(pk: string, sk: string): Promise<void>;
}

export interface Files {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  /** everything that starts with this */
  remove(prefix: string): Promise<void>;
}

export const now = () => Math.floor(Date.now() / 1000);
/** The table deletes old items with a delay of up to days. */
const alive = <T extends Item>(item: T | undefined) => (item && (item.ttl === undefined || item.ttl > now()) ? item : undefined);

export function dynamo(name: string): Table {
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const orFalse = (error: unknown) => {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  };
  return {
    get: async <T extends Item>(pk: string, sk: string) => alive((await db.send(new GetCommand({ TableName: name, Key: { pk, sk }, ConsistentRead: true }))).Item as T | undefined),
    put: (item, fresh) =>
      db.send(new PutCommand({ TableName: name, Item: item, ...(fresh && { ConditionExpression: 'attribute_not_exists(pk) OR #ttl < :now', ExpressionAttributeNames: { '#ttl': 'ttl' }, ExpressionAttributeValues: { ':now': now() } }) })).then(() => true, orFalse),
    change(pk, sk, values) {
      const set = Object.entries(values).filter(([, v]) => v !== undefined);
      const gone = Object.entries(values).filter(([, v]) => v === undefined);
      const names = Object.fromEntries([...set, ...gone].map(([k]) => [`#${k}`, k]));
      const parts = [set.length ? `SET ${set.map(([k]) => `#${k} = :${k}`).join(', ')}` : '', gone.length ? `REMOVE ${gone.map(([k]) => `#${k}`).join(', ')}` : ''];
      return db
        .send(new UpdateCommand({ TableName: name, Key: { pk, sk }, UpdateExpression: parts.filter(Boolean).join(' '), ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: names, ...(set.length && { ExpressionAttributeValues: Object.fromEntries(set.map(([k, v]) => [`:${k}`, v])) }) }))
        .then(() => true, orFalse);
    },
    async add(pk, sk, field, by, ttl) {
      const { Attributes } = await db.send(
        new UpdateCommand({ TableName: name, Key: { pk, sk }, UpdateExpression: 'ADD #n :by SET #ttl = if_not_exists(#ttl, :ttl)', ExpressionAttributeNames: { '#n': field, '#ttl': 'ttl' }, ExpressionAttributeValues: { ':by': by, ':ttl': ttl }, ReturnValues: 'UPDATED_NEW' }),
      );
      return Attributes?.[field] as number;
    },
    async list<T extends Item>(pk: string, prefix: string, newestFirst = false, most = 1000) {
      const items: T[] = [];
      let from: Record<string, unknown> | undefined;
      do {
        const page = await db.send(new QueryCommand({ TableName: name, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)', ExpressionAttributeValues: { ':pk': pk, ':sk': prefix }, ScanIndexForward: !newestFirst, Limit: most - items.length, ExclusiveStartKey: from, ConsistentRead: true }));
        items.push(...((page.Items ?? []) as T[]));
        from = page.LastEvaluatedKey;
      } while (from && items.length < most);
      return items.filter(alive);
    },
    remove: async (pk, sk) => void (await db.send(new DeleteCommand({ TableName: name, Key: { pk, sk } }))),
  };
}

export function bucket(name: string): Files {
  const s3 = new S3Client({});
  return {
    put: async (Key, Body) => void (await s3.send(new PutObjectCommand({ Bucket: name, Key, Body, ContentType: 'application/json', ContentEncoding: 'gzip' }))),
    async get(Key) {
      try {
        return await (await s3.send(new GetObjectCommand({ Bucket: name, Key }))).Body!.transformToByteArray();
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
    async remove(Prefix) {
      for (;;) {
        const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: name, Prefix }));
        if (!Contents.length) return;
        await s3.send(new DeleteObjectsCommand({ Bucket: name, Delete: { Objects: Contents.map(({ Key }) => ({ Key: Key! })), Quiet: true } }));
      }
    },
  };
}

/** For tests and for running the site on this computer. */
export function memory() {
  const items = new Map<string, Item>();
  const objects = new Map<string, Uint8Array>();
  const at = (pk: string, sk: string) => `${pk}\n${sk}`;
  const copy = <T>(x: T): T => structuredClone(x);
  const table: Table = {
    get: async <T extends Item>(pk: string, sk: string) => copy(alive(items.get(at(pk, sk)) as T | undefined)),
    put: async (item, fresh) => (fresh && alive(items.get(at(item.pk, item.sk))) ? false : (items.set(at(item.pk, item.sk), copy(item)), true)),
    change: async (pk, sk, values) => {
      const old = items.get(at(pk, sk));
      if (!old) return false;
      items.set(at(pk, sk), copy(Object.fromEntries(Object.entries({ ...old, ...values }).filter(([, v]) => v !== undefined))) as Item);
      return true;
    },
    add: async (pk, sk, name, by, ttl) => {
      const old = items.get(at(pk, sk)) ?? { pk, sk, ttl };
      const n = ((old[name] as number | undefined) ?? 0) + by;
      items.set(at(pk, sk), { ...old, [name]: n });
      return n;
    },
    list: async <T extends Item>(pk: string, prefix: string, newestFirst = false, most = 1000) => {
      const found = [...items.values()].filter((i) => i.pk === pk && i.sk.startsWith(prefix) && alive(i)).sort((a, b) => (a.sk < b.sk ? -1 : 1));
      return copy((newestFirst ? found.reverse() : found).slice(0, most)) as T[];
    },
    remove: async (pk, sk) => void items.delete(at(pk, sk)),
  };
  const files: Files = {
    put: async (key, data) => void objects.set(key, data),
    get: async (key) => objects.get(key),
    remove: async (prefix) => [...objects.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => objects.delete(k)),
  };
  return { table, files, items, objects };
}
