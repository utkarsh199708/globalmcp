import { RedisCache } from '../cache/redis-cache';

export class DistributedCircuitBreaker {
    private readonly cache: RedisCache;
    private readonly MAX_FAILURES = 5;
    private readonly RESET_TIMEOUT_MS = 30000;
    private readonly HALF_OPEN_MAX_CALLS = 3;

    constructor(cache: RedisCache) {
        this.cache = cache;
    }

    private getKeys(serviceKey: string) {
        return {
            failures: `cb:failures:${serviceKey}`,
            state: `cb:state:${serviceKey}`,
            lastFailure: `cb:last_failure:${serviceKey}`,
            halfOpenCalls: `cb:half_open_calls:${serviceKey}`
        };
    }

    async isCircuitOpen(serviceKey: string): Promise<boolean> {
        const keys = this.getKeys(serviceKey);
        const state = await this.cache.get(keys.state);
        
        if (state === 'open') {
            const lastFailure = await this.cache.get(keys.lastFailure);
            const timeSinceFailure = Date.now() - (lastFailure || 0);
            
            if (timeSinceFailure > this.RESET_TIMEOUT_MS) {
                // Transition to half-open
                await this.cache.set(keys.state, 'half-open', 60);
                await this.cache.set(keys.halfOpenCalls, 0, 60);
                return false;
            }
            return true;
        }
        
        return false;
    }

    async recordSuccess(serviceKey: string): Promise<void> {
        const keys = this.getKeys(serviceKey);
        const state = await this.cache.get(keys.state);
        
        if (state === 'half-open') {
            // Close circuit after successful half-open call
            await this.cache.set(keys.state, 'closed', 60);
            await this.cache.set(keys.failures, 0, 60);
        }
    }

    async recordFailure(serviceKey: string): Promise<void> {
        const keys = this.getKeys(serviceKey);
        
        // Increment failure count atomically
        const redis = this.cache.getClient();
        const failures = await redis.incr(keys.failures);
        await redis.expire(keys.failures, 60);
        
        await this.cache.set(keys.lastFailure, Date.now(), 60);
        
        if (failures >= this.MAX_FAILURES) {
            await this.cache.set(keys.state, 'open', 60);
            console.warn(`Circuit breaker opened for ${serviceKey}`);
        }
    }

    async getState(serviceKey: string): Promise<string> {
        const keys = this.getKeys(serviceKey);
        return (await this.cache.get(keys.state)) || 'closed';
    }

    async reset(serviceKey: string): Promise<void> {
        const keys = this.getKeys(serviceKey);
        await this.cache.invalidate(`cb:*:${serviceKey}`);
        await this.cache.set(keys.state, 'closed', 60);
        await this.cache.set(keys.failures, 0, 60);
    }
}
