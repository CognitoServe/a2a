/**
 * Token buckets kept in memory (D-037 §9, step 7e). Keys are authenticated identities, or for routes open to anyone the
 * network address (`sourceKey`), which is never stored or logged. Limits are per server process.
 * A request is admitted while its bucket is not empty and then charged its full cost, so one batch larger than
 * the bucket still gets through (and is paid off afterwards) instead of being refused forever.
 */

/** Per enrolled reporter. */
export const EVENTS_PER_MINUTE = 600;
export const HEARTBEATS_PER_MINUTE = 4;
export const ROTATIONS_PER_MINUTE = 4;
/** Per login session: every signed-in request. */
export const REQUESTS_PER_MINUTE = 120;

const MAX_BUCKETS = 10_000;

export class RateLimitedError extends Error {}

export interface RateLimiter {
  /** Charges `cost`; false (nothing charged) when the bucket is empty. */
  take(key: string, cost?: number): boolean;
  /** Charges an admitted request more, once its real cost is known. */
  charge(key: string, cost: number): void;
}

/** One address, or for IPv6 its /64 network: one subscriber usually controls all of it. */
export function sourceKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4 !== undefined || !ip.includes(':')) return v4 ?? ip;
  const [head = '', tail = ''] = ip.toLowerCase().split('::');
  const left = head === '' ? [] : head.split(':');
  const right = ip.includes('::') && tail !== '' ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

/** `burst` (default: a minute's worth) is how much may be used at once; for slow limits such as 3 per hour. */
export function createRateLimiter(perMinute: number, now: () => number = Date.now, burst: number = perMinute): RateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const refill = (bucket: { tokens: number; at: number }, time: number) => {
    bucket.tokens = Math.min(burst, bucket.tokens + (Math.max(0, time - bucket.at) * perMinute) / 60_000);
    bucket.at = time;
    return bucket;
  };
  const bucketFor = (key: string) => {
    const time = now();
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      if (buckets.size >= MAX_BUCKETS) {
        // Full buckets carry no information. If none is full, the oldest goes: memory stays bounded whatever arrives.
        for (const [other, value] of buckets) if (refill(value, time).tokens >= burst) buckets.delete(other);
        if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value as string);
      }
      bucket = { tokens: burst, at: time };
      buckets.set(key, bucket);
    }
    return refill(bucket, time);
  };
  return {
    take(key, cost = 1) {
      const bucket = bucketFor(key);
      if (bucket.tokens < 1) return false;
      bucket.tokens -= cost;
      return true;
    },
    charge(key, cost) {
      bucketFor(key).tokens -= cost;
    },
  };
}
