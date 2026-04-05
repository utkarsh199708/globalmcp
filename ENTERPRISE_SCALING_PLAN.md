# Enterprise Scaling Plan: 2000 Users, 5M Writes

## Executive Summary
Your current MCP server architecture is designed for single-user/small team usage. To support **2000 concurrent users** and **5 million writes per day** (~58 writes/sec average, 500+ writes/sec peak), you need significant architectural changes across storage, caching, authentication, transport, monitoring, and infrastructure layers.

---

## Current Architecture Bottlenecks

### 🔴 CRITICAL ISSUES

#### 1. **SQLite Cache Database**
- **Problem**: SQLite doesn't handle high concurrent writes well (recommended max: 10-20 concurrent writers)
- **Impact**: Database locks will cause 500ms+ latency under load
- **Writes**: 5M writes/day = ~58 writes/sec average, 500+ writes/sec peak

#### 2. **File-Based Token Storage**
- **Problem**: Synchronous file I/O (`fs.writeFileSync`) blocks the event loop
- **Impact**: Every token write blocks all other requests (catastrophic at scale)
- **Current**: `src/auth/manager.ts` lines 36-43

#### 3. **Stdio Transport**
- **Problem**: Single-process, no horizontal scaling capability
- **Impact**: Can't distribute load across multiple servers

#### 4. **In-Memory Circuit Breaker**
- **Problem**: State stored per-process, lost on restart
- **Impact**: Can't coordinate circuit breaking across multiple instances

#### 5. **No Connection Pooling**
- **Problem**: New Octokit instance per request
- **Impact**: Connection overhead, memory leaks, rate limit issues

#### 6. **No Rate Limiting**
- **Problem**: GitHub API has 5,000 requests/hour per user
- **Impact**: 2000 users could overwhelm API without proper throttling

---

## Recommended Changes

### 1. DATABASE & CACHING LAYER

#### Replace SQLite with PostgreSQL + Redis

**Why PostgreSQL:**
- Handles 10,000+ concurrent connections with proper pooling
- ACID compliance for critical operations
- Excellent write performance with WAL mode
- Replication and high availability

**Why Redis:**
- Sub-millisecond latency for cache reads
- Atomic operations for distributed locks
- Built-in pub/sub for real-time updates
- Handles millions of ops/second

**Implementation:**

```typescript
// src/cache/redis-cache.ts
import Redis from 'ioredis';
import { createClient } from 'redis';

export class RedisCache {
    private redis: Redis;
    private readonly DEFAULT_TTL = 300;

    constructor(redisUrl: string) {
        this.redis = new Redis(redisUrl, {
            maxRetriesPerRequest: 3,
            enableReadyCheck: true,
            lazyConnect: false,
            // Connection pool settings
            poolSize: 20,
            // Enable cluster mode for HA
            enableOfflineQueue: true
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
        await this.redis.setex(key, ttl, JSON.stringify(data));
    }

    async getStale(key: string): Promise<any | null> {
        // Check both primary and stale key
        const staleKey = `stale:${key}`;
        const data = await this.redis.get(key) || await this.redis.get(staleKey);
        return data ? JSON.parse(data) : null;
    }

    async invalidate(pattern: string): Promise<void> {
        const keys = await this.redis.keys(pattern);
        if (keys.length > 0) {
            await this.redis.del(...keys);
        }
    }
}
```

```typescript
// src/database/postgres-store.ts
import { Pool } from 'pg';

export class PostgresStore {
    private pool: Pool;

    constructor(connectionString: string) {
        this.pool = new Pool({
            connectionString,
            max: 100, // Maximum pool size
            min: 10,  // Minimum pool size
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000,
            // Enable prepared statements
            statement_timeout: 10000
        });
    }

    async saveToken(userId: string, encryptedToken: string, iv: string): Promise<void> {
        const query = `
            INSERT INTO user_tokens (user_id, encrypted_token, iv, updated_at)
            VALUES ($1, $2, $3, NOW())
            ON CONFLICT (user_id) 
            DO UPDATE SET 
                encrypted_token = $2, 
                iv = $3, 
                updated_at = NOW()
        `;
        await this.pool.query(query, [userId, encryptedToken, iv]);
    }

    async getToken(userId: string): Promise<{ token: string; iv: string } | null> {
        const result = await this.pool.query(
            'SELECT encrypted_token, iv FROM user_tokens WHERE user_id = $1',
            [userId]
        );
        return result.rows[0] ? {
            token: result.rows[0].encrypted_token,
            iv: result.rows[0].iv
        } : null;
    }

    async healthCheck(): Promise<boolean> {
        try {
            await this.pool.query('SELECT 1');
            return true;
        } catch {
            return false;
        }
    }
}
```

**Migration SQL:**

```sql
-- migrations/001_initial_schema.sql
CREATE TABLE user_tokens (
    user_id VARCHAR(255) PRIMARY KEY,
    encrypted_token TEXT NOT NULL,
    iv VARCHAR(32) NOT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_user_tokens_updated_at ON user_tokens(updated_at);

CREATE TABLE api_metrics (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(255) NOT NULL,
    endpoint VARCHAR(255) NOT NULL,
    duration_ms INTEGER NOT NULL,
    status_code INTEGER,
    error_message TEXT,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_api_metrics_user_id ON api_metrics(user_id);
CREATE INDEX idx_api_metrics_created_at ON api_metrics(created_at);
```

**Package Updates:**

```json
{
  "dependencies": {
    "ioredis": "^5.3.2",
    "pg": "^8.11.3",
    "redis": "^4.6.10"
  }
}
```

---

### 2. AUTHENTICATION LAYER

#### Distributed Token Management with PostgreSQL

**Updated Auth Manager:**

```typescript
// src/auth/distributed-auth-manager.ts
import * as crypto from 'crypto';
import { PostgresStore } from '../database/postgres-store';
import { RedisCache } from '../cache/redis-cache';

export class DistributedAuthManager {
    private readonly algorithm = 'aes-256-gcm';
    private readonly key: Buffer;
    private readonly ivLength = 16;
    private readonly authTagLength = 16;
    private readonly store: PostgresStore;
    private readonly cache: RedisCache;

    constructor(encryptionKey: string, store: PostgresStore, cache: RedisCache) {
        this.key = crypto.scryptSync(encryptionKey, 'salt', 32);
        this.store = store;
        this.cache = cache;
    }

    public async saveToken(userId: string, token: string): Promise<void> {
        const iv = crypto.randomBytes(this.ivLength);
        const cipher = crypto.createCipheriv(this.algorithm, this.key, iv);
        
        let encrypted = cipher.update(token, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        const authTag = cipher.getAuthTag().toString('hex');
        
        const encryptedData = encrypted + authTag;
        
        // Save to PostgreSQL
        await this.store.saveToken(userId, encryptedData, iv.toString('hex'));
        
        // Cache decrypted token for 1 hour
        await this.cache.set(`token:${userId}`, token, 3600);
    }

    public async getToken(userId: string): Promise<string | null> {
        // Try cache first
        const cached = await this.cache.get(`token:${userId}`);
        if (cached) return cached;

        // Fallback to database
        const data = await this.store.getToken(userId);
        if (!data) return null;

        try {
            const iv = Buffer.from(data.iv, 'hex');
            const encryptedData = data.token;
            const authTag = Buffer.from(encryptedData.slice(-32), 'hex');
            const encrypted = encryptedData.slice(0, -32);
            
            const decipher = crypto.createDecipheriv(this.algorithm, this.key, iv);
            decipher.setAuthTag(authTag);
            
            let decrypted = decipher.update(encrypted, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            
            // Cache for next time
            await this.cache.set(`token:${userId}`, decrypted, 3600);
            
            return decrypted;
        } catch (error) {
            console.error('Failed to decrypt token:', error);
            return null;
        }
    }

    public async invalidateToken(userId: string): Promise<void> {
        await this.cache.invalidate(`token:${userId}`);
    }
}
```

---

### 3. TRANSPORT LAYER

#### Replace Stdio with HTTP/WebSocket Server

**HTTP Server Implementation:**

```typescript
// src/server/http-server.ts
import express, { Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import compression from 'compression';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';

export class HttpMcpServer {
    private app: express.Application;
    private mcpServer: Server;
    
    constructor(mcpServer: Server) {
        this.app = express();
        this.mcpServer = mcpServer;
        this.setupMiddleware();
        this.setupRoutes();
    }

    private setupMiddleware(): void {
        // Security
        this.app.use(helmet());
        
        // Compression
        this.app.use(compression());
        
        // JSON parsing with size limits
        this.app.use(express.json({ limit: '10mb' }));
        
        // Rate limiting - 100 requests per minute per IP
        const limiter = rateLimit({
            windowMs: 60 * 1000,
            max: 100,
            standardHeaders: true,
            legacyHeaders: false,
            message: 'Too many requests from this IP'
        });
        this.app.use(limiter);

        // Per-user rate limiting
        const userLimiter = rateLimit({
            windowMs: 60 * 1000,
            max: 60, // 60 requests per minute per user
            keyGenerator: (req) => req.body?.arguments?.userId || req.ip,
            skip: (req) => !req.body?.arguments?.userId
        });
        this.app.use('/mcp/call-tool', userLimiter);
    }

    private setupRoutes(): void {
        // Health check
        this.app.get('/health', (req: Request, res: Response) => {
            res.json({ status: 'healthy', timestamp: new Date().toISOString() });
        });

        // MCP list tools endpoint
        this.app.post('/mcp/list-tools', async (req: Request, res: Response) => {
            try {
                const response = await this.mcpServer.request(
                    { method: 'tools/list' },
                    { type: 'ListToolsRequest' }
                );
                res.json(response);
            } catch (error: any) {
                res.status(500).json({ error: error.message });
            }
        });

        // MCP call tool endpoint
        this.app.post('/mcp/call-tool', async (req: Request, res: Response) => {
            try {
                const { name, arguments: args } = req.body;
                const response = await this.mcpServer.request(
                    { method: 'tools/call', params: { name, arguments: args } },
                    { type: 'CallToolRequest' }
                );
                res.json(response);
            } catch (error: any) {
                res.status(500).json({ error: error.message });
            }
        });

        // Metrics endpoint
        this.app.get('/metrics', async (req: Request, res: Response) => {
            // Prometheus-style metrics
            res.set('Content-Type', 'text/plain');
            res.send(`
# HELP mcp_requests_total Total number of MCP requests
# TYPE mcp_requests_total counter
mcp_requests_total ${global.mcpRequestCount || 0}

# HELP mcp_errors_total Total number of MCP errors
# TYPE mcp_errors_total counter
mcp_errors_total ${global.mcpErrorCount || 0}
            `.trim());
        });
    }

    public listen(port: number): void {
        const httpServer = createServer(this.app);
        
        // WebSocket support for real-time updates
        const wss = new WebSocketServer({ server: httpServer });
        
        wss.on('connection', (ws) => {
            console.log('WebSocket client connected');
            ws.on('message', async (message) => {
                try {
                    const data = JSON.parse(message.toString());
                    // Handle WebSocket MCP requests
                    const response = await this.mcpServer.request(data, data);
                    ws.send(JSON.stringify(response));
                } catch (error: any) {
                    ws.send(JSON.stringify({ error: error.message }));
                }
            });
        });

        httpServer.listen(port, () => {
            console.log(`HTTP MCP Server listening on port ${port}`);
        });
    }
}
```

**Package Updates:**

```json
{
  "dependencies": {
    "compression": "^1.7.4",
    "helmet": "^7.1.0",
    "express-rate-limit": "^7.1.5",
    "ws": "^8.16.0"
  },
  "devDependencies": {
    "@types/compression": "^1.7.5",
    "@types/ws": "^8.5.10"
  }
}
```

---

### 4. DISTRIBUTED CIRCUIT BREAKER

#### Redis-Backed Circuit Breaker

```typescript
// src/resilience/distributed-circuit-breaker.ts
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
        const redis = (this.cache as any).redis;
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
}
```

**Updated GitHub Client:**

```typescript
// src/github/distributed-client.ts
import { Octokit } from '@octokit/rest';
import { RedisCache } from '../cache/redis-cache';
import { DistributedCircuitBreaker } from '../resilience/distributed-circuit-breaker';

export class DistributedGitHubClient {
    private octokit: Octokit;
    private cache: RedisCache;
    private circuitBreaker: DistributedCircuitBreaker;
    private readonly serviceKey: string;

    constructor(options: {
        auth: string;
        proxyUrl?: string;
        cache: RedisCache;
        circuitBreaker: DistributedCircuitBreaker;
        userId: string;
    }) {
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
}
```

---

### 5. CONNECTION POOLING & CLIENT MANAGEMENT

#### GitHub Client Pool

```typescript
// src/github/client-pool.ts
import { Octokit } from '@octokit/rest';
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

        // Evict oldest client if pool is full
        if (this.clientPool.size >= this.MAX_POOL_SIZE) {
            const firstKey = this.clientPool.keys().next().value;
            this.clientPool.delete(firstKey);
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
            maxSize: this.MAX_POOL_SIZE
        };
    }
}
```

---

### 6. RATE LIMITING

#### GitHub API Rate Limiter

```typescript
// src/resilience/rate-limiter.ts
import { RedisCache } from '../cache/redis-cache';

export class DistributedRateLimiter {
    private readonly cache: RedisCache;

    constructor(cache: RedisCache) {
        this.cache = cache;
    }

    async checkLimit(userId: string, limit: number, windowSeconds: number): Promise<boolean> {
        const key = `ratelimit:${userId}`;
        const redis = (this.cache as any).redis;
        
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
}

// Middleware for rate limiting
export async function rateLimitMiddleware(
    userId: string,
    limiter: DistributedRateLimiter
): Promise<void> {
    const allowed = await limiter.checkLimit(userId, 60, 60); // 60 req/min
    
    if (!allowed) {
        const remaining = await limiter.getRemainingQuota(userId, 60);
        throw new Error(`Rate limit exceeded. Remaining: ${remaining}. Try again in 1 minute.`);
    }
}
```

---

### 7. MONITORING & OBSERVABILITY

#### Metrics Collection

```typescript
// src/monitoring/metrics.ts
import { RedisCache } from '../cache/redis-cache';
import { PostgresStore } from '../database/postgres-store';

export class MetricsCollector {
    private readonly cache: RedisCache;
    private readonly store: PostgresStore;

    constructor(cache: RedisCache, store: PostgresStore) {
        this.cache = cache;
        this.store = store;
    }

    async recordApiCall(
        userId: string,
        endpoint: string,
        durationMs: number,
        statusCode: number,
        errorMessage?: string
    ): Promise<void> {
        // Store in PostgreSQL for historical analysis
        const query = `
            INSERT INTO api_metrics (user_id, endpoint, duration_ms, status_code, error_message)
            VALUES ($1, $2, $3, $4, $5)
        `;
        await this.store.pool.query(query, [userId, endpoint, durationMs, statusCode, errorMessage]);

        // Update real-time metrics in Redis
        await this.incrementCounter(`metrics:calls:total`);
        await this.incrementCounter(`metrics:calls:${endpoint}`);
        
        if (statusCode >= 400) {
            await this.incrementCounter(`metrics:errors:total`);
        }
        
        await this.recordLatency(endpoint, durationMs);
    }

    private async incrementCounter(key: string): Promise<void> {
        const redis = (this.cache as any).redis;
        await redis.incr(key);
    }

    private async recordLatency(endpoint: string, durationMs: number): Promise<void> {
        const key = `metrics:latency:${endpoint}`;
        const redis = (this.cache as any).redis;
        
        // Store in sorted set for percentile calculations
        await redis.zadd(key, Date.now(), `${Date.now()}:${durationMs}`);
        await redis.expire(key, 3600); // Keep 1 hour of data
    }

    async getMetrics(): Promise<any> {
        const redis = (this.cache as any).redis;
        
        const totalCalls = await redis.get('metrics:calls:total') || 0;
        const totalErrors = await redis.get('metrics:errors:total') || 0;
        
        return {
            totalCalls,
            totalErrors,
            errorRate: totalCalls > 0 ? (totalErrors / totalCalls * 100).toFixed(2) : 0,
            timestamp: new Date().toISOString()
        };
    }
}
```

**Integration with Prometheus/Grafana:**

```typescript
// src/monitoring/prometheus.ts
import { register, Counter, Histogram, Gauge } from 'prom-client';

export const httpRequestsTotal = new Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests',
    labelNames: ['method', 'route', 'status']
});

export const httpRequestDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duration of HTTP requests in seconds',
    labelNames: ['method', 'route'],
    buckets: [0.1, 0.3, 0.5, 0.7, 1, 3, 5, 7, 10]
});

export const githubApiCalls = new Counter({
    name: 'github_api_calls_total',
    help: 'Total number of GitHub API calls',
    labelNames: ['endpoint', 'status']
});

export const cacheHitRate = new Gauge({
    name: 'cache_hit_rate',
    help: 'Cache hit rate percentage'
});

export const activeConnections = new Gauge({
    name: 'active_connections',
    help: 'Number of active connections'
});

// Export metrics endpoint
export function getPrometheusMetrics() {
    return register.metrics();
}
```

**Package Updates:**

```json
{
  "dependencies": {
    "prom-client": "^15.1.0"
  }
}
```

---

### 8. INFRASTRUCTURE & DEPLOYMENT

#### Docker Compose for Local Development

```yaml
# docker-compose.yml
version: '3.8'

services:
  # MCP Server
  mcp-server:
    build: .
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - REDIS_URL=redis://redis:6379
      - DATABASE_URL=postgresql://postgres:password@postgres:5432/mcp
      - ENCRYPTION_KEY=${ENCRYPTION_KEY}
      - GITHUB_PROXY_URL=${GITHUB_PROXY_URL}
    depends_on:
      - redis
      - postgres
    deploy:
      replicas: 3
      resources:
        limits:
          cpus: '1'
          memory: 1G
        reservations:
          cpus: '0.5'
          memory: 512M

  # Redis for caching
  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
    volumes:
      - redis-data:/data
    command: redis-server --appendonly yes --maxmemory 2gb --maxmemory-policy allkeys-lru

  # PostgreSQL for persistent storage
  postgres:
    image: postgres:16-alpine
    ports:
      - "5432:5432"
    environment:
      - POSTGRES_DB=mcp
      - POSTGRES_USER=postgres
      - POSTGRES_PASSWORD=password
    volumes:
      - postgres-data:/var/lib/postgresql/data
      - ./migrations:/docker-entrypoint-initdb.d
    command: postgres -c max_connections=200 -c shared_buffers=256MB

  # Nginx Load Balancer
  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
    depends_on:
      - mcp-server

  # Prometheus for metrics
  prometheus:
    image: prom/prometheus:latest
    ports:
      - "9090:9090"
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml
      - prometheus-data:/prometheus
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.path=/prometheus'

  # Grafana for visualization
  grafana:
    image: grafana/grafana:latest
    ports:
      - "3001:3000"
    environment:
      - GF_SECURITY_ADMIN_PASSWORD=admin
    volumes:
      - grafana-data:/var/lib/grafana
      - ./grafana/dashboards:/etc/grafana/provisioning/dashboards
    depends_on:
      - prometheus

volumes:
  redis-data:
  postgres-data:
  prometheus-data:
  grafana-data:
```

#### Nginx Configuration

```nginx
# nginx.conf
events {
    worker_connections 4096;
}

http {
    upstream mcp_backend {
        least_conn;
        server mcp-server:3000 max_fails=3 fail_timeout=30s;
        keepalive 32;
    }

    server {
        listen 80;
        
        # Rate limiting
        limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;
        limit_req zone=api_limit burst=20 nodelay;

        location / {
            proxy_pass http://mcp_backend;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            
            # Timeouts
            proxy_connect_timeout 60s;
            proxy_send_timeout 60s;
            proxy_read_timeout 60s;
        }

        location /health {
            access_log off;
            proxy_pass http://mcp_backend/health;
        }
    }
}
```

#### Kubernetes Deployment (Production)

```yaml
# k8s/deployment.yml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: mcp-server
spec:
  replicas: 5
  selector:
    matchLabels:
      app: mcp-server
  template:
    metadata:
      labels:
        app: mcp-server
    spec:
      containers:
      - name: mcp-server
        image: your-registry/mcp-server:latest
        ports:
        - containerPort: 3000
        resources:
          requests:
            memory: "512Mi"
            cpu: "500m"
          limits:
            memory: "1Gi"
            cpu: "1000m"
        env:
        - name: REDIS_URL
          valueFrom:
            secretKeyRef:
              name: mcp-secrets
              key: redis-url
        - name: DATABASE_URL
          valueFrom:
            secretKeyRef:
              name: mcp-secrets
              key: database-url
        livenessProbe:
          httpGet:
            path: /health
            port: 3000
          initialDelaySeconds: 30
          periodSeconds: 10
        readinessProbe:
          httpGet:
            path: /health
            port: 3000
          initialDelaySeconds: 10
          periodSeconds: 5
---
apiVersion: v1
kind: Service
metadata:
  name: mcp-server
spec:
  selector:
    app: mcp-server
  ports:
  - port: 80
    targetPort: 3000
  type: LoadBalancer
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: mcp-server-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: mcp-server
  minReplicas: 5
  maxReplicas: 20
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 80
```

---

### 9. LOGGING & ERROR TRACKING

```typescript
// src/monitoring/logger.ts
import winston from 'winston';

export const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    transports: [
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple()
            )
        }),
        new winston.transports.File({
            filename: 'logs/error.log',
            level: 'error',
            maxsize: 10485760, // 10MB
            maxFiles: 10
        }),
        new winston.transports.File({
            filename: 'logs/combined.log',
            maxsize: 10485760,
            maxFiles: 10
        })
    ]
});

// Sentry integration for error tracking
import * as Sentry from '@sentry/node';

Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0.1
});
```

**Package Updates:**

```json
{
  "dependencies": {
    "winston": "^3.11.0",
    "@sentry/node": "^7.99.0"
  }
}
```

---

## Performance Optimizations

### 1. **Batch Operations**

```typescript
// src/tools/batch-operations.ts
export class BatchOperations {
    async batchGetRepositories(
        userId: string,
        repoIds: string[]
    ): Promise<any[]> {
        // Use Promise.all for parallel fetching
        const promises = repoIds.map(id => 
            this.getRepository({ userId, repoId: id })
        );
        return Promise.all(promises);
    }
}
```

### 2. **Streaming Responses**

```typescript
// For large datasets, stream instead of buffering
export async function streamWorkflowLogs(
    owner: string,
    repo: string,
    jobId: number
): Promise<ReadableStream> {
    // Return stream instead of buffered data
    return new ReadableStream({
        async start(controller) {
            // Stream data in chunks
        }
    });
}
```

### 3. **Database Indexing**

```sql
-- Add indexes for common queries
CREATE INDEX idx_api_metrics_user_endpoint ON api_metrics(user_id, endpoint);
CREATE INDEX idx_api_metrics_created_at_desc ON api_metrics(created_at DESC);

-- Partitioning for large tables
CREATE TABLE api_metrics_2026_03 PARTITION OF api_metrics
    FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
```

---

## Cost Estimation

### Infrastructure Costs (AWS Pricing)

**For 2000 users, 5M writes/day:**

1. **Application Servers (ECS Fargate)**
   - 5 instances × t3.large (2 vCPU, 8GB RAM)
   - Cost: ~$250/month

2. **PostgreSQL (RDS)**
   - db.r5.xlarge (4 vCPU, 32GB RAM)
   - Multi-AZ for HA
   - Cost: ~$500/month

3. **Redis (ElastiCache)**
   - cache.r5.large (2 vCPU, 13.5GB RAM)
   - Multi-AZ
   - Cost: ~$200/month

4. **Load Balancer (ALB)**
   - Cost: ~$30/month

5. **CloudWatch Logs & Monitoring**
   - Cost: ~$50/month

6. **Data Transfer**
   - Cost: ~$100/month

**Total: ~$1,130/month** for AWS infrastructure

---

## Migration Plan

### Phase 1: Foundation (Week 1-2)
- [ ] Set up PostgreSQL database
- [ ] Set up Redis cluster
- [ ] Migrate token storage to PostgreSQL
- [ ] Implement RedisCache class
- [ ] Update AuthManager to use PostgreSQL

### Phase 2: Transport & Scaling (Week 3-4)
- [ ] Implement HTTP server
- [ ] Add rate limiting
- [ ] Implement connection pooling
- [ ] Add distributed circuit breaker
- [ ] Deploy with Docker Compose

### Phase 3: Monitoring (Week 5)
- [ ] Set up Prometheus
- [ ] Configure Grafana dashboards
- [ ] Implement metrics collection
- [ ] Add logging with Winston
- [ ] Set up Sentry for error tracking

### Phase 4: Production (Week 6)
- [ ] Deploy to Kubernetes
- [ ] Configure auto-scaling
- [ ] Set up CI/CD pipeline
- [ ] Load testing with 2000 concurrent users
- [ ] Performance tuning

### Phase 5: Optimization (Week 7-8)
- [ ] Implement batch operations
- [ ] Add streaming support
- [ ] Optimize database queries
- [ ] Fine-tune cache TTLs
- [ ] Security audit

---

## Testing Strategy

### Load Testing

```javascript
// load-test.js - Using k6
import http from 'k6/http';
import { check, sleep } from 'k6';

export let options = {
    stages: [
        { duration: '2m', target: 500 },   // Ramp up to 500 users
        { duration: '5m', target: 2000 },  // Ramp up to 2000 users
        { duration: '10m', target: 2000 }, // Stay at 2000 for 10 mins
        { duration: '2m', target: 0 },     // Ramp down
    ],
    thresholds: {
        http_req_duration: ['p(95)<500'], // 95% of requests under 500ms
        http_req_failed: ['rate<0.01'],   // Less than 1% errors
    },
};

export default function () {
    let payload = JSON.stringify({
        name: 'list_repositories',
        arguments: { userId: `user_${__VU}` }
    });

    let params = {
        headers: { 'Content-Type': 'application/json' },
    };

    let res = http.post('http://localhost:3000/mcp/call-tool', payload, params);
    
    check(res, {
        'status is 200': (r) => r.status === 200,
        'response time < 500ms': (r) => r.timings.duration < 500,
    });

    sleep(1);
}
```

**Run test:**
```bash
k6 run --vus 2000 --duration 30m load-test.js
```

---

## Security Enhancements

### 1. **API Key Authentication**

```typescript
// src/auth/api-key-auth.ts
export class ApiKeyAuth {
    async validateApiKey(apiKey: string): Promise<boolean> {
        // Validate against database
        const hashedKey = crypto.createHash('sha256').update(apiKey).digest('hex');
        const result = await db.query(
            'SELECT 1 FROM api_keys WHERE key_hash = $1 AND active = true',
            [hashedKey]
        );
        return result.rows.length > 0;
    }
}
```

### 2. **Request Signing**

```typescript
// Verify request signatures to prevent tampering
export function verifySignature(request: any, signature: string): boolean {
    const payload = JSON.stringify(request);
    const expectedSignature = crypto
        .createHmac('sha256', process.env.WEBHOOK_SECRET!)
        .update(payload)
        .digest('hex');
    return crypto.timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(expectedSignature)
    );
}
```

### 3. **IP Whitelisting**

```typescript
// src/middleware/ip-whitelist.ts
export function ipWhitelistMiddleware(req: Request, res: Response, next: NextFunction) {
    const allowedIps = process.env.ALLOWED_IPS?.split(',') || [];
    const clientIp = req.ip;
    
    if (allowedIps.length > 0 && !allowedIps.includes(clientIp)) {
        return res.status(403).json({ error: 'IP not whitelisted' });
    }
    
    next();
}
```

---

## Summary

### Critical Changes Required

1. ✅ **Replace SQLite** → PostgreSQL (handles concurrent writes)
2. ✅ **Add Redis** → Distributed caching (sub-ms latency)
3. ✅ **Replace Stdio** → HTTP/WebSocket (horizontal scaling)
4. ✅ **Add Connection Pooling** → Reuse Octokit instances
5. ✅ **Distributed Circuit Breaker** → Redis-backed state
6. ✅ **Rate Limiting** → Protect against abuse
7. ✅ **Monitoring** → Prometheus + Grafana
8. ✅ **Load Balancing** → Nginx/ALB for traffic distribution

### Performance Targets

- **Latency**: p95 < 500ms, p99 < 1s
- **Throughput**: 500+ requests/second
- **Availability**: 99.9% uptime
- **Error Rate**: < 0.1%

### Next Steps

1. Review this plan and prioritize changes
2. Set up development environment with Docker Compose
3. Begin Phase 1 migration (database setup)
4. Run load tests at each phase
5. Deploy to production incrementally

---

**Questions or need clarification on any section?**
