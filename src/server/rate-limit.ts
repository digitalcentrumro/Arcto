import { rateLimitKey } from './client-ip';
/**
 * In-memory token buckets, made replica-aware: with APP_REPLICAS=N (one Railway service scaled to N replicas,
 * requests spread evenly), every bucket on each instance gets 1/N of the configured capacity and refill rate, so
 * the combined limit across all replicas stays what each route declares. Upstream quotas (Alchemy, Jupiter, Relay)
 * are therefore never multiplied by scaling out. Set APP_REPLICAS to the replica count whenever it changes.
 */
export const APP_REPLICAS = Math.max(1, Math.min(20, Math.floor(Number(process.env.APP_REPLICAS) || 1)));

/** Scales one policy to this instance's share. Exported for tests. */
export function replicaShare(policy: { capacity: number; refillPerSecond: number }, replicas = APP_REPLICAS) {
  return { capacity: Math.max(1, Math.ceil(policy.capacity / replicas)), refillPerSecond: policy.refillPerSecond / replicas };
}

type TokenBucket = { tokens: number; updatedAt: number };
type ClientServiceState = { clients: Map<string, TokenBucket>; calls: number };
type BucketPolicy = { capacity: number; refillPerSecond: number };

const globalBuckets = new Map<string, TokenBucket>();
const clientServices = new Map<string, ClientServiceState>();

function consume(bucket: TokenBucket, capacity: number, refillPerSecond: number, now: number) {
  const tokens = Math.min(capacity, bucket.tokens + ((now - bucket.updatedAt) / 1000) * refillPerSecond);
  if (tokens < 1) {
    return {
      bucket: { tokens, updatedAt: now },
      retryAfterSeconds: Math.max(1, Math.ceil((1 - tokens) / refillPerSecond)),
    };
  }
  return { bucket: { tokens: tokens - 1, updatedAt: now }, retryAfterSeconds: 0 };
}

export function takeGlobalRateLimitToken(serviceName: string, configured: BucketPolicy) {
  const policy = replicaShare(configured);
  const now = Date.now();
  const result = consume(
    globalBuckets.get(serviceName) || { tokens: policy.capacity, updatedAt: now },
    policy.capacity,
    policy.refillPerSecond,
    now,
  );
  globalBuckets.set(serviceName, result.bucket);
  return result.retryAfterSeconds;
}

export function takeClientRateLimitToken(serviceName: string, rawClientKey: string, configured: BucketPolicy) {
  const clientKey = rateLimitKey(rawClientKey);
  const policy = replicaShare(configured);
  const now = Date.now();
  let service = clientServices.get(serviceName);
  if (!service) {
    service = { clients: new Map(), calls: 0 };
    clientServices.set(serviceName, service);
  }

  const client = consume(
    service.clients.get(clientKey) || { tokens: policy.capacity, updatedAt: now },
    policy.capacity,
    policy.refillPerSecond,
    now,
  );
  service.clients.set(clientKey, client.bucket);
  service.calls += 1;

  if (service.clients.size > 5_000 && service.calls % 100 === 0) {
    for (const [key, bucket] of service.clients) {
      if (now - bucket.updatedAt > 120_000) service.clients.delete(key);
    }
  }

  return client.retryAfterSeconds;
}

export function takeRateLimitToken(
  serviceName: string,
  clientKey: string,
  policy: { globalCapacity: number; globalPerSecond: number; clientCapacity: number; clientPerSecond: number },
) {
  // Check the client first: a client that is already limited must not drain the shared bucket.
  const clientRetryAfter = takeClientRateLimitToken(serviceName, clientKey, {
    capacity: policy.clientCapacity,
    refillPerSecond: policy.clientPerSecond,
  });
  if (clientRetryAfter) return { retryAfterSeconds: clientRetryAfter };
  return {
    retryAfterSeconds: takeGlobalRateLimitToken(serviceName, {
      capacity: policy.globalCapacity,
      refillPerSecond: policy.globalPerSecond,
    }),
  };
}
