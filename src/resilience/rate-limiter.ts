import { RedisCache } from '../cache/redis-cache';

export class DistributedRateLimiter {
    private readonly cache: RedisCache;

    constructor(cache: RedisCache) {
        this.cache = cache;
    }

    async checkLimit(userId: string, limit: number, windowSeconds: number): Promise<boolean> {
        const key = `ratelimit:${userId}`;
        const redis = this.cache.getClient();
        
        const current = await redis.incr(key);
        
        if (current === 1) {
            await redis.expire(key, windowSeconds);
        }
        
        return current <= limit;
    }

    async getRemainingQuota(userId: string, limit: number): Promise<number> {
        const key = `ratelimit:${userId}`;
        const current = await this.cache.get(key) || 0;
        return Math.max(0, limit - current);
    }

    async resetLimit(userId: string): Promise<void> {
        const key = `ratelimit:${userId}`;
        await this.cache.invalidate(key);
    }

    async getCurrentUsage(userId: string): Promise<number> {
        const key = `ratelimit:${userId}`;
        return await this.cache.get(key) || 0;
    }
}

// Middleware helper for rate limiting
export async function rateLimitMiddleware(
    userId: string,
    limiter: DistributedRateLimiter,
    limit: number = 60,
    windowSeconds: number = 60
): Promise<void> {
    const allowed = await limiter.checkLimit(userId, limit, windowSeconds);
    
    if (!allowed) {
        const remaining = await limiter.getRemainingQuota(userId, limit);
        throw new Error(`Rate limit exceeded. Remaining: ${remaining}. Try again in ${windowSeconds} seconds.`);
    }
}
