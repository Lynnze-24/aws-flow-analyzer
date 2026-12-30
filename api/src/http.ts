import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

export type Reply = APIGatewayProxyStructuredResultV2;

/** Something the reader can do something about. Its message is shown on the page. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface Request {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  cookies: Record<string, string>;
  /** exactly as it was sent, for checking signatures */
  raw: Buffer;
  ip: string;
}

export function read(event: APIGatewayProxyEventV2): Request {
  const cookies: Record<string, string> = Object.create(null);
  for (const cookie of event.cookies ?? []) {
    const at = cookie.indexOf('=');
    if (at > 0) cookies[cookie.slice(0, at)] = cookie.slice(at + 1);
  }
  const viewer = event.headers['cloudfront-viewer-address'];
  return {
    method: event.requestContext.http.method,
    path: event.rawPath,
    query: event.queryStringParameters ?? {},
    headers: event.headers,
    cookies,
    raw: Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8'),
    ip: viewer ? viewer.slice(0, viewer.lastIndexOf(':')) : event.requestContext.http.sourceIp,
  };
}

const PRIVATE = { 'cache-control': 'no-store' };

export const json = (data: unknown, status = 200, cookies?: string[]): Reply => ({ statusCode: status, headers: { 'content-type': 'application/json', ...PRIVATE }, body: JSON.stringify(data), cookies });

/** JSON that is stored compressed is sent as it is. */
export const packed = (gz: Uint8Array): Reply => ({ statusCode: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', ...PRIVATE }, body: Buffer.from(gz).toString('base64'), isBase64Encoded: true });

export const redirect = (to: string, cookies?: string[]): Reply => ({ statusCode: 302, headers: { location: to, ...PRIVATE }, body: '', cookies });

export const cookie = (name: string, value: string, seconds: number) => `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;

export function body(request: Request): Record<string, unknown> {
  try {
    const data = JSON.parse(request.raw.toString('utf8') || '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    // below
  }
  throw new Problem(400, 'That request could not be read.');
}

export function text(data: Record<string, unknown>, name: string, most: number): string {
  const value = data[name];
  if (typeof value !== 'string' || !value.trim() || value.length > most) throw new Problem(400, `Please check the ${name}.`);
  return value;
}
