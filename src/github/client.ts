import { Octokit } from '@octokit/rest';
import { LocalCache } from '../cache/local-cache';

export interface GitHubClientOptions {
    auth: string;
    proxyUrl?: string;
    localCache: LocalCache;
}

export class GitHubClient {
    private octokit: Octokit;
    private localCache: LocalCache;
    private failureCount = 0;
    private readonly MAX_FAILURES = 5;
    private readonly RESET_TIMEOUT = 30000; // 30s
    private lastFailureTime = 0;

    constructor(options: GitHubClientOptions) {
        this.octokit = new Octokit({
            auth: options.auth,
            baseUrl: options.proxyUrl || 'https://api.github.com'
        });
        this.localCache = options.localCache;
    }

    /**
     * Executes a GitHub API call with caching, circuit breaker, and graceful degradation.
     */
    public async call<T>(
        key: string,
        action: (octokit: Octokit) => Promise<T>,
        ttlSeconds = 300
    ): Promise<T> {
        // 1. Check Circuit Breaker
        if (this.isCircuitOpen()) {
            console.warn(`Circuit is open for ${key}, attempting to serve from cache.`);
            const cached = await this.localCache.getStale(key);
            if (cached) return cached as T;
            throw new Error('Circuit is open and no cache available.');
        }

        // 2. Try Cache first for performance (Read-Through)
        const cached = await this.localCache.get(key);
        if (cached) return cached as T;

        try {
            // 3. Make API call
            const result = await action(this.octokit);
            
            // 4. Update cache
            await this.localCache.set(key, result, ttlSeconds);
            
            // Reset circuit on success
            this.failureCount = 0;
            return result;
        } catch (error) {
            this.handleFailure();
            
            // 5. Graceful Degradation: Fallback to stale cache if API fails
            console.error(`API failure for ${key}, falling back to stale cache:`, error);
            const stale = await this.localCache.getStale(key);
            if (stale) return stale as T;
            
            throw error;
        }
    }

    private isCircuitOpen(): boolean {
        if (this.failureCount >= this.MAX_FAILURES) {
            const now = Date.now();
            if (now - this.lastFailureTime < this.RESET_TIMEOUT) {
                return true;
            } else {
                // Half-open: reset count to allow a trial
                this.failureCount = 0;
                return false;
            }
        }
        return false;
    }

    private handleFailure(): void {
        this.failureCount++;
        this.lastFailureTime = Date.now();
    }
}
