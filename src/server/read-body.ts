/**
 * Request bodies read with a hard size limit (review X9, 26 Nov): a declared Content-Length over the limit is refused
 * before anything is read, and the stream is cut off once it passes the limit, so no route buffers an unbounded body.
 */

/** Anything with headers and a body stream: an incoming Request, or a fetch Response. */
type WithBody = Pick<Request, 'headers' | 'body'>;

/** The body as text, '' when there is none, or null when it is larger than `limit` bytes. */
export async function readLimitedText(request: WithBody, limit: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') || 0) > limit) return null;
  const bytes = await readLimitedBytes(request, limit);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** The body's raw bytes, an empty array when there is none, or null when it is larger than `limit` bytes. */
export async function readLimitedBytes(request: WithBody, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') || 0) > limit) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Parsed JSON: `{ ok: true, value }`, or `{ ok: false, tooLarge }` when the body is too large or not valid JSON. */
export async function readLimitedJson<T = unknown>(request: Request, limit: number): Promise<{ ok: true; value: T } | { ok: false; tooLarge: boolean }> {
  const text = await readLimitedText(request, limit);
  if (text === null) return { ok: false, tooLarge: true };
  try { return { ok: true, value: JSON.parse(text) as T }; } catch { return { ok: false, tooLarge: false }; }
}
