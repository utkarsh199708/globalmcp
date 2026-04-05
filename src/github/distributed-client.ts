import { Octokit } from '@octokit/rest';
import { RedisCache } from '../cache/redis-cache';
import { DistributedCircuitBreaker } from '../resilience/distributed-circuit-breaker';

export interface DistributedGitHubClientOptions {
    auth: string;
    proxyUrl?: string;
    cache: RedisCache;
    circuitBreaker: DistributedCircuitBreaker;
    userId: string;
}

export class DistributedGitHubClient {
    private octokit: Octokit;
    private cache: RedisCache;
    private circuitBreaker: DistributedCircuitBreaker;
    private readonly serviceKey: string;

    constructor(options: DistributedGitHubClientOptions) {
        this.octokit = new Octokit({
            auth: options.auth,
            baseUrl: options.proxyUrl || 'https://api.github.com'
        });
        this.cache = options.cache;
        this.circuitBreaker = options.circuitBreaker;
        this.serviceKey = `github:${options.userId}`;
    }

    public async call<T>(
        key: string,
        action: (octokit: Octokit) => Promise<T>,
        ttlSeconds = 300
    ): Promise<T> {
        // Check circuit breaker
        if (await this.circuitBreaker.isCircuitOpen(this.serviceKey)) {
            console.warn(`Circuit is open for ${this.serviceKey}, serving from cache`);
            const cached = await this.cache.getStale(key);
            if (cached) return cached as T;
            throw new Error('Circuit is open and no cache available');
        }

        // Try cache first
        const cached = await this.cache.get(key);
        if (cached) return cached as T;

        try {
            const result = await action(this.octokit);
            await this.cache.set(key, result, ttlSeconds);
            await this.circuitBreaker.recordSuccess(this.serviceKey);
            return result;
        } catch (error) {
            await this.circuitBreaker.recordFailure(this.serviceKey);
            
            // Graceful degradation
            const stale = await this.cache.getStale(key);
            if (stale) {
                console.warn(`Serving stale cache for ${key}`);
                return stale as T;
            }
            
            throw error;
        }
    }

    public getOctokit(): Octokit {
        return this.octokit;
    }
}
