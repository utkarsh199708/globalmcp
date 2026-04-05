import Redis from 'ioredis';

export class RedisCache {
    private redis: Redis;
    private readonly DEFAULT_TTL = 300;

    constructor(redisUrl: string) {
        this.redis = new Redis(redisUrl, {
            maxRetriesPerRequest: 3,
            enableReadyCheck: true,
            lazyConnect: false,
            retryStrategy: (times: number) => {
                const delay = Math.min(times * 50, 2000);
                return delay;
            },
            reconnectOnError: (err: Error) => {
                const targetError = 'READONLY';
                if (err.message.includes(targetError)) {
                    return true;
                }
                return false;
            }
        });

        this.redis.on('error', (err) => {
            console.error('Redis error:', err);
        });

        this.redis.on('connect', () => {
            console.log('Redis connected successfully');
        });
    }

    async get(key: string): Promise<any | null> {
        try {
            const data = await this.redis.get(key);
            return data ? JSON.parse(data) : null;
        } catch (error) {
            console.error('Redis GET error:', error);
            return null;
        }
    }

    async set(key: string, data: any, ttlSeconds?: number): Promise<void> {
        const ttl = ttlSeconds || this.DEFAULT_TTL;
        try {
            await this.redis.setex(key, ttl, JSON.stringify(data));
        } catch (error) {
            console.error('Redis SET error:', error);
            throw error;
        }
    }

    async getStale(key: string): Promise<any | null> {
        // Check both primary and stale key
        const staleKey = `stale:${key}`;
        try {
            const data = await this.redis.get(key) || await this.redis.get(staleKey);
            return data ? JSON.parse(data) : null;
        } catch (error) {
            console.error('Redis GETSTALE error:', error);
            return null;
        }
    }

    async invalidate(pattern: string): Promise<void> {
        try {
            const keys = await this.redis.keys(pattern);
            if (keys.length > 0) {
                await this.redis.del(...keys);
            }
        } catch (error) {
            console.error('Redis INVALIDATE error:', error);
        }
    }

    async increment(key: string): Promise<number> {
        return await this.redis.incr(key);
    }

    async expire(key: string, seconds: number): Promise<void> {
        await this.redis.expire(key, seconds);
    }

    async disconnect(): Promise<void> {
        await this.redis.quit();
    }

    getClient(): Redis {
        return this.redis;
    }
}
