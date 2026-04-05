import { DistributedGitHubClient } from './distributed-client';
import { RedisCache } from '../cache/redis-cache';
import { DistributedCircuitBreaker } from '../resilience/distributed-circuit-breaker';

export class GitHubClientPool {
    private readonly cache: RedisCache;
    private readonly circuitBreaker: DistributedCircuitBreaker;
    private readonly clientPool: Map<string, DistributedGitHubClient>;
    private readonly MAX_POOL_SIZE = 1000;

    constructor(cache: RedisCache, circuitBreaker: DistributedCircuitBreaker) {
        this.cache = cache;
        this.circuitBreaker = circuitBreaker;
        this.clientPool = new Map();
    }

    getClient(userId: string, token: string, proxyUrl?: string): DistributedGitHubClient {
        const key = `${userId}:${token.slice(0, 10)}`;
        
        if (this.clientPool.has(key)) {
            return this.clientPool.get(key)!;
        }

        // Evict oldest client if pool is full (LRU-style)
        if (this.clientPool.size >= this.MAX_POOL_SIZE) {
            const firstKey = this.clientPool.keys().next().value;
            if (firstKey) {
                this.clientPool.delete(firstKey);
            }
        }

        const client = new DistributedGitHubClient({
            auth: token,
            proxyUrl,
            cache: this.cache,
            circuitBreaker: this.circuitBreaker,
            userId
        });

        this.clientPool.set(key, client);
        return client;
    }

    clearClient(userId: string): void {
        const keysToDelete = Array.from(this.clientPool.keys()).filter(k => k.startsWith(userId));
        keysToDelete.forEach(key => this.clientPool.delete(key));
    }

    getPoolStats() {
        return {
            size: this.clientPool.size,
            maxSize: this.MAX_POOL_SIZE,
            utilization: (this.clientPool.size / this.MAX_POOL_SIZE * 100).toFixed(2) + '%'
        };
    }

    clear(): void {
        this.clientPool.clear();
    }
}
