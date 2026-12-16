/**
 * @file Why a download failed, in words the model can act on: the network error behind Node's bare "fetch
 * failed" (its cause: host not found, refused, certificate, timeout), or the server's answer to a request it
 * refused, with the start of its body.
 * @see {@link ../../../docs/architecture/tool-protocol.md#downloading-files | Tool protocol: downloading files}
 */

/** The most of an error body passed on. */
const BODY_SHOWN = 1500;
/** The most of an error body read. */
const BODY_READ = 64 * 1024;

/** The server answered, but not with the file. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(detail);
  }
}

/** What a network error code means, and what may help. */
const CODES: Record<string, string> = {
  ENOTFOUND: 'the host name was not found. Check the URL; the site may only exist on an internal network',
  EAI_AGAIN: 'the host name could not be looked up just now (no DNS answer)',
  ECONNREFUSED: 'the server refused the connection (nothing listens on that port)',
  ECONNRESET: 'the connection was closed by the other side',
  ETIMEDOUT: 'the connection timed out',
  UND_ERR_CONNECT_TIMEOUT: 'the connection timed out',
  UND_ERR_HEADERS_TIMEOUT: 'the server did not answer in time',
  UND_ERR_SOCKET: 'the connection broke while reading',
  CERT_HAS_EXPIRED: "the site's certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the site's certificate is self-signed, so it is not trusted",
  SELF_SIGNED_CERT_IN_CHAIN:
    "the site's certificate is not trusted on this machine (a company proxy may be in the way)",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    "the site's certificate is not trusted on this machine (a company proxy may be in the way)",
  ERR_TLS_CERT_ALTNAME_INVALID: "the site's certificate is for another host name",
};

/** The innermost cause of an error, with its code when it has one. */
function rootCause(e: unknown): { code?: string; message: string } {
  let at: unknown = e;
  for (let depth = 0; depth < 5; depth++) {
    const cause = (at as { cause?: unknown } | undefined)?.cause;
    if (!cause) break;
    at = cause;
  }
  const code = (at as { code?: unknown } | undefined)?.code;
  const message = at instanceof Error ? at.message : String(at);
  return { ...(typeof code === 'string' ? { code } : {}), message };
}

/** A network failure in words: what happened, its code and Node's own message. */
export function networkFailure(e: unknown, url: URL, timeoutMs: number): string {
  const name = (e as { name?: unknown } | undefined)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `The download from ${url.host} took longer than ${timeoutMs / 1000} seconds and was stopped.`;
  }
  const cause = rootCause(e);
  const meaning = cause.code ? CODES[cause.code] : undefined;
  const code = cause.code ? ` [${cause.code}]` : '';
  return `Could not reach ${url.host}: ${meaning ?? cause.message}${code}.${meaning ? ` (${cause.message})` : ''}`;
}

/** The start of an error body as text: HTML without its tags, whitespace closed up; nothing for a binary body. */
async function bodyText(res: Response): Promise<string> {
  const type = res.headers.get('content-type') ?? '';
  if (type && !/text|json|xml|html|javascript/i.test(type)) return '';
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let read = 0;
  while (read < BODY_READ) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    read += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  let text = Buffer.concat(chunks).toString('utf8');
  if (/html/i.test(type) || /^\s*</.test(text)) {
    text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > BODY_SHOWN ? `${text.slice(0, BODY_SHOWN)}…` : text;
}

/**
 * The server's refusal in words: status, what it means, what it asks for (a sign-in), its content type and
 * the start of its body, which usually says why.
 */
export async function httpFailure(res: Response): Promise<HttpError> {
  const status = `${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  const hints: string[] = [];
  const auth = res.headers.get('www-authenticate');
  if (res.status === 401)
    hints.push(`it needs a sign-in${auth ? ` (WWW-Authenticate: ${auth.slice(0, 200)})` : ''}`);
  if (res.status === 403)
    hints.push('the request is not allowed, often because a sign-in or permission is missing');
  if (res.status === 404) hints.push('nothing is at that URL; the link may have expired');
  if (res.status === 429)
    hints.push(
      `too many requests${res.headers.get('retry-after') ? `; try again after ${res.headers.get('retry-after')} s` : ''}`,
    );
  if (res.status >= 500) hints.push('the server failed');
  const type = res.headers.get('content-type');
  const body = await bodyText(res).catch(() => '');
  const parts = [
    `The server answered ${status}${hints.length ? `: ${hints.join('; ')}` : ''}.`,
    ...(type ? [`Content type: ${type}.`] : []),
    body ? `Body: ${body}` : 'The body was empty or not text.',
  ];
  return new HttpError(res.status, parts.join(' '));
}
