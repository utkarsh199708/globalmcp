# 🏗️ MCP Architecture & Production Deployment Guide

## Table of Contents
1. [System Architecture](#system-architecture)
2. [Why PostgreSQL?](#why-postgresql)
3. [Why Redis?](#why-redis)
4. [Technology Stack Explained](#technology-stack-explained)
5. [Production Deployment](#production-deployment)
6. [Scaling Strategy](#scaling-strategy)
7. [Monitoring & Maintenance](#monitoring--maintenance)

---

## 1. System Architecture

### High-Level Architecture Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                        CLIENT LAYER                          │
│  (AI Assistants: Claude, ChatGPT, Custom Apps)              │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTP/WebSocket
                            ↓
┌─────────────────────────────────────────────────────────────┐
│                     LOAD BALANCER                            │
│           (Nginx, AWS ELB, Cloudflare)                      │
│  - Routes traffic to multiple servers                        │
│  - SSL/TLS termination                                       │
│  - Health checks                                             │
└───────────────────────────┬─────────────────────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        ↓                   ↓                   ↓
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│  MCP Server 1 │  │  MCP Server 2 │  │  MCP Server N │
│  (Node.js)    │  │  (Node.js)    │  │  (Node.js)    │
│               │  │               │  │               │
│  - HTTP API   │  │  - HTTP API   │  │  - HTTP API   │
│  - Auth       │  │  - Auth       │  │  - Auth       │
│  - Rate Limit │  │  - Rate Limit │  │  - Rate Limit │
│  - Circuit    │  │  - Circuit    │  │  - Circuit    │
│    Breaker    │  │    Breaker    │  │    Breaker    │
└───────┬───────┘  └───────┬───────┘  └───────┬───────┘
        │                  │                  │
        └──────────────────┼──────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ↓                  ↓                  ↓
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│  PostgreSQL  │  │    Redis     │  │   GitHub     │
│   (Primary)  │  │   (Cache)    │  │     API      │
│              │  │              │  │              │
│  - User data │  │  - Sessions  │  │  - Repos     │
│  - Tokens    │  │  - Cache     │  │  - Workflows │
│  - Metadata  │  │  - Rate data │  │  - Actions   │
└──────┬───────┘  └──────────────┘  └──────────────┘
       │
       ↓
┌──────────────┐
│  PostgreSQL  │
│  (Replica)   │
│              │
│  - Read-only │
│  - Backup    │
└──────────────┘
```

### Component Breakdown

#### **1. Client Layer**
- AI assistants (Claude, ChatGPT)
- Custom applications
- Mobile apps
- Communicates via HTTP REST API or WebSocket

#### **2. Load Balancer**
- Distributes traffic across multiple MCP servers
- Performs SSL/TLS termination
- Health checks servers
- Provides DDoS protection

#### **3. MCP Server (Node.js)**
Multiple instances running in parallel:
```
Server Instance:
├── HTTP Server (Express.js)
├── Authentication Manager
├── Rate Limiter
├── Circuit Breaker
├── GitHub Client Pool
└── Prometheus Metrics
```

#### **4. PostgreSQL Database**
- **Primary**: Handles all writes
- **Replicas**: Handle reads (optional)
- Stores:
  - User information
  - Encrypted GitHub tokens
  - Usage metadata
  - Audit logs

#### **5. Redis Cache**
- In-memory data store
- Caches:
  - GitHub API responses
  - User sessions
  - Rate limit counters
  - Frequently accessed data

#### **6. External APIs**
- GitHub REST API
- GitHub GraphQL API (future)

---

## 2. Why PostgreSQL?

### The Choice: PostgreSQL vs Other Databases

```
┌─────────────────┬────────────┬───────────┬──────────────┐
│   Database      │ Use Case   │  Best For │  Our Need    │
├─────────────────┼────────────┼───────────┼──────────────┤
│ PostgreSQL ✅   │ Relational │ Complex   │ PERFECT      │
│                 │ ACID       │ queries   │              │
├─────────────────┼────────────┼───────────┼──────────────┤
│ MySQL           │ Relational │ Simple    │ OK           │
│                 │ ACID       │ queries   │              │
├─────────────────┼────────────┼───────────┼──────────────┤
│ MongoDB         │ Document   │ Flexible  │ NOT IDEAL    │
│                 │ NoSQL      │ schema    │              │
├─────────────────┼────────────┼───────────┼──────────────┤
│ SQLite          │ File-based │ Single    │ TOO SMALL    │
│                 │ Local      │ user      │              │
└─────────────────┴────────────┴───────────┴──────────────┘
```

### Why PostgreSQL is Perfect for MCP

#### **1. ACID Transactions** ✅
```typescript
// Example: Updating a token must be atomic
async updateToken(userId: string, newToken: string) {
    // Start transaction
    await client.query('BEGIN');
    try {
        // Delete old token
        await client.query('DELETE FROM tokens WHERE user_id = $1', [userId]);
        // Insert new token
        await client.query('INSERT INTO tokens VALUES ($1, $2)', [userId, newToken]);
        // Commit - both succeed or both fail
        await client.query('COMMIT');
    } catch (e) {
        // Rollback if anything fails
        await client.query('ROLLBACK');
    }
}
```

**What this means:**
- Either both operations succeed, or neither does
- No "half-updated" data
- Critical for security (tokens)

#### **2. Data Integrity** 🔒
```sql
CREATE TABLE tokens (
    user_id VARCHAR(255) PRIMARY KEY,
    encrypted_token TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Foreign keys ensure data consistency
CREATE TABLE usage_logs (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(255) REFERENCES tokens(user_id),
    action VARCHAR(100),
    timestamp TIMESTAMP
);
```

**Benefits:**
- Can't have usage logs for non-existent users
- Cascading deletes (delete user → auto-delete logs)
- Data consistency guaranteed

#### **3. Advanced Querying** 🔍
```sql
-- Find users who used more than 1000 requests this month
SELECT 
    user_id,
    COUNT(*) as request_count,
    AVG(response_time) as avg_response
FROM usage_logs
WHERE timestamp > NOW() - INTERVAL '30 days'
GROUP BY user_id
HAVING COUNT(*) > 1000
ORDER BY request_count DESC;
```

**Why this matters:**
- Complex analytics
- Usage reporting
- Billing calculations
- Performance monitoring

#### **4. JSON Support** 📦
```sql
-- Store and query JSON data efficiently
CREATE TABLE api_responses (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(255),
    endpoint VARCHAR(255),
    response JSONB,  -- JSON with indexing
    created_at TIMESTAMP DEFAULT NOW()
);

-- Query inside JSON
SELECT * FROM api_responses
WHERE response->>'status' = 'success'
AND response->'data'->>'repo_count' > 10;
```

**Advantage:**
- Structured data (tables) + flexible data (JSON)
- Best of both worlds

#### **5. Scalability Features** 📈

**Horizontal Scaling:**
```
┌──────────────────┐
│  Primary (Write) │  ← Handles all writes
└────────┬─────────┘
         │ Replication
    ┌────┼────┬────┐
    ↓    ↓    ↓    ↓
┌────────┐ ┌────────┐ ┌────────┐
│ Replica│ │ Replica│ │ Replica│  ← Handle reads
└────────┘ └────────┘ └────────┘
```

**Connection Pooling:**
```typescript
// Instead of creating connection per request:
❌ BAD:
for (let i = 0; i < 1000; i++) {
    const client = new Client(); // 1000 connections!
    await client.connect();
}

✅ GOOD:
const pool = new Pool({ max: 20 }); // Reuse 20 connections
for (let i = 0; i < 1000; i++) {
    const client = await pool.connect(); // Reuse from pool
    // ... do work ...
    client.release(); // Return to pool
}
```

#### **6. Partitioning** 🗂️
```sql
-- Split large tables for better performance
CREATE TABLE usage_logs_2024_01 PARTITION OF usage_logs
    FOR VALUES FROM ('2024-01-01') TO ('2024-02-01');

CREATE TABLE usage_logs_2024_02 PARTITION OF usage_logs
    FOR VALUES FROM ('2024-02-01') TO ('2024-03-01');
```

**Why:**
- Queries on recent data are faster
- Old data can be archived
- Better maintenance

#### **7. Full-Text Search** 🔎
```sql
-- Search through millions of records efficiently
CREATE INDEX idx_tokens_search ON tokens 
USING GIN (to_tsvector('english', metadata));

-- Fast search
SELECT * FROM tokens
WHERE to_tsvector('english', metadata) @@ to_tsquery('github & api');
```

---

## 3. Why Redis?

### Redis = Super Fast Memory Cache

```
┌────────────────────────────────────────────┐
│         Request Flow with Redis             │
└────────────────────────────────────────────┘

Request: "Get user's repos"
    │
    ↓
┌─────────────────┐
│ 1. Check Redis  │  ← 0.5ms response!
│    (Cache)      │
└────────┬────────┘
         │
    Found? ──Yes─→ Return data ✅ FAST!
         │
        No
         ↓
┌─────────────────┐
│ 2. Query        │  ← 50ms response
│    PostgreSQL   │
└────────┬────────┘
         │
         ↓
┌─────────────────┐
│ 3. Call GitHub  │  ← 300ms response
│    API          │
└────────┬────────┘
         │
         ↓
┌─────────────────┐
│ 4. Save to      │  ← Cache for next time
│    Redis        │
└────────┬────────┘
         │
         ↓
    Return data
```

### Redis Use Cases in Our MCP

#### **1. API Response Caching** ⚡
```typescript
// First request: 300ms (from GitHub)
// Second request: 2ms (from Redis!)

async getRepositories(userId: string) {
    // Check cache first
    const cached = await redis.get(`repos:${userId}`);
    if (cached) {
        return JSON.parse(cached); // ⚡ SUPER FAST
    }
    
    // Not in cache, fetch from GitHub
    const repos = await github.getRepos(userId);
    
    // Save to cache for 5 minutes
    await redis.setex(`repos:${userId}`, 300, JSON.stringify(repos));
    
    return repos;
}
```

#### **2. Rate Limiting** 🚦
```typescript
// Track requests per user per minute
async checkRateLimit(userId: string): Promise<boolean> {
    const key = `rate:${userId}:${Math.floor(Date.now() / 60000)}`;
    const requests = await redis.incr(key);
    
    if (requests === 1) {
        await redis.expire(key, 60); // Expire after 1 minute
    }
    
    return requests <= 100; // Max 100 requests/minute
}
```

#### **3. Session Management** 🎫
```typescript
// Store user sessions
async createSession(userId: string, data: any) {
    const sessionId = generateId();
    await redis.setex(
        `session:${sessionId}`,
        3600, // 1 hour
        JSON.stringify({ userId, ...data })
    );
    return sessionId;
}
```

#### **4. Pub/Sub for Real-Time** 📡
```typescript
// Real-time notifications across servers
redis.publish('github:webhook', JSON.stringify({
    userId: 'john',
    event: 'workflow_completed',
    status: 'success'
}));

// All servers receive this instantly
redis.subscribe('github:webhook', (message) => {
    const event = JSON.parse(message);
    notifyUser(event.userId, event);
});
```

### Redis vs Memcached

```
┌──────────────┬──────────┬─────────────┬──────────────┐
│   Feature    │  Redis   │  Memcached  │  Our Choice  │
├──────────────┼──────────┼─────────────┼──────────────┤
│ Speed        │ ⚡⚡⚡    │ ⚡⚡⚡       │ Both fast    │
│ Data Types   │ Many     │ Strings     │ Redis ✅     │
│ Persistence  │ Yes      │ No          │ Redis ✅     │
│ Pub/Sub      │ Yes      │ No          │ Redis ✅     │
│ Atomic Ops   │ Yes      │ Limited     │ Redis ✅     │
│ Clustering   │ Yes      │ Client-side │ Redis ✅     │
└──────────────┴──────────┴─────────────┴──────────────┘
```

**Winner: Redis** 🏆

---

## 4. Technology Stack Explained

### Complete Stack Diagram

```
┌─────────────────────────────────────────────────────┐
│                  PRESENTATION LAYER                  │
│  REST API endpoints, WebSocket, Health checks       │
│  Technology: Express.js                             │
└───────────────────────┬─────────────────────────────┘
                        ↓
┌─────────────────────────────────────────────────────┐
│                  APPLICATION LAYER                   │
│  Business Logic, Authentication, Rate Limiting      │
│  Technology: TypeScript, Node.js                    │
└───────────────────────┬─────────────────────────────┘
                        ↓
┌─────────────────────────────────────────────────────┐
│                    DATA LAYER                        │
│  Caching, Database, External APIs                   │
│  Technology: Redis, PostgreSQL, GitHub API          │
└─────────────────────────────────────────────────────┘
```

### Why Each Technology?

#### **Node.js** 
```
✅ Event-driven (handles many connections)
✅ Fast I/O operations
✅ JavaScript everywhere (frontend + backend)
✅ Huge ecosystem (npm packages)
✅ Great for API servers
```

#### **TypeScript**
```
✅ Type safety (catch errors before runtime)
✅ Better IDE support (autocomplete)
✅ Self-documenting code
✅ Easier refactoring
✅ Enterprise standard
```

#### **Express.js**
```
✅ Simple and lightweight
✅ Huge community
✅ Tons of middleware
✅ Industry standard
✅ Easy to learn
```

---

## 5. Production Deployment

### Deployment Options Comparison

```
┌─────────────────┬──────────┬────────┬──────────┬──────────┐
│   Platform      │   Cost   │  Setup │  Scale   │  Control │
├─────────────────┼──────────┼────────┼──────────┼──────────┤
│ AWS/GCP/Azure   │   $$$    │  Hard  │ Excellent│  Full    │
│ Heroku          │   $$     │  Easy  │ Good     │  Limited │
│ Railway         │   $      │  Easy  │ Good     │  Medium  │
│ DigitalOcean    │   $$     │ Medium │ Good     │  Full    │
│ Render          │   $      │  Easy  │ Good     │  Medium  │
│ Fly.io          │   $      │  Easy  │ Good     │  Medium  │
└─────────────────┴──────────┴────────┴──────────┴──────────┘
```

### Option 1: AWS (Recommended for Enterprise)

#### **Architecture on AWS**

```
                    Internet
                       │
                       ↓
        ┌──────────────────────────┐
        │   Route 53 (DNS)         │
        │   mcp.yourdomain.com     │
        └────────────┬─────────────┘
                     ↓
        ┌──────────────────────────┐
        │  CloudFront (CDN)        │
        │  SSL Certificate         │
        └────────────┬─────────────┘
                     ↓
        ┌──────────────────────────┐
        │  Application Load         │
        │  Balancer (ALB)          │
        │  Health checks           │
        └────────────┬─────────────┘
                     │
        ┌────────────┼────────────┐
        ↓            ↓            ↓
┌───────────┐ ┌───────────┐ ┌───────────┐
│  ECS/EKS  │ │  ECS/EKS  │ │  ECS/EKS  │
│  Task 1   │ │  Task 2   │ │  Task 3   │
│  (Docker) │ │  (Docker) │ │  (Docker) │
└─────┬─────┘ └─────┬─────┘ └─────┬─────┘
      │             │             │
      └──────────────┼─────────────┘
                     │
        ┌────────────┼────────────┐
        ↓            ↓            ↓
┌──────────────┐  ┌──────────────┐
│  RDS          │  │ ElastiCache  │
│  PostgreSQL   │  │  (Redis)     │
│  Multi-AZ     │  │  Cluster     │
└──────────────┘  └──────────────┘
```

#### **Step-by-Step AWS Deployment**

**1. Set Up RDS PostgreSQL**
```bash
# Create database
aws rds create-db-instance \
    --db-instance-identifier mcp-postgres \
    --db-instance-class db.t3.medium \
    --engine postgres \
    --engine-version 16.1 \
    --master-username admin \
    --master-user-password YourSecurePassword123! \
    --allocated-storage 100 \
    --multi-az \
    --backup-retention-period 7
```

**2. Set Up ElastiCache Redis**
```bash
# Create Redis cluster
aws elasticache create-cache-cluster \
    --cache-cluster-id mcp-redis \
    --cache-node-type cache.t3.medium \
    --engine redis \
    --engine-version 7.0 \
    --num-cache-nodes 1
```

**3. Create Docker Image**
```bash
# Build image
docker build -t mcp-server:latest .

# Tag for ECR
docker tag mcp-server:latest \
    123456789.dkr.ecr.us-east-1.amazonaws.com/mcp-server:latest

# Push to ECR
docker push 123456789.dkr.ecr.us-east-1.amazonaws.com/mcp-server:latest
```

**4. Deploy with ECS**
```json
{
  "family": "mcp-server",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "1024",
  "memory": "2048",
  "containerDefinitions": [
    {
      "name": "mcp-server",
      "image": "123456789.dkr.ecr.us-east-1.amazonaws.com/mcp-server:latest",
      "portMappings": [
        {
          "containerPort": 3000,
          "protocol": "tcp"
        }
      ],
      "environment": [
        {
          "name": "DATABASE_URL",
          "value": "postgresql://admin:pass@rds-endpoint:5432/mcp"
        },
        {
          "name": "REDIS_URL",
          "value": "redis://elasticache-endpoint:6379"
        },
        {
          "name": "NODE_ENV",
          "value": "production"
        }
      ],
      "secrets": [
        {
          "name": "ENCRYPTION_KEY",
          "valueFrom": "arn:aws:secretsmanager:region:account:secret:mcp-key"
        }
      ],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/mcp-server",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "ecs"
        }
      },
      "healthCheck": {
        "command": ["CMD-SHELL", "curl -f http://localhost:3000/health || exit 1"],
        "interval": 30,
        "timeout": 5,
        "retries": 3,
        "startPeriod": 60
      }
    }
  ]
}
```

**5. Set Up Auto Scaling**
```json
{
  "ServiceName": "mcp-server",
  "ScalableDimension": "ecs:service:DesiredCount",
  "MinCapacity": 2,
  "MaxCapacity": 10,
  "TargetTrackingScalingPolicyConfiguration": {
    "TargetValue": 70.0,
    "PredefinedMetricSpecification": {
      "PredefinedMetricType": "ECSServiceAverageCPUUtilization"
    },
    "ScaleInCooldown": 300,
    "ScaleOutCooldown": 60
  }
}
```

---

### Option 2: Railway (Easy & Affordable)

```bash
# 1. Install Railway CLI
npm install -g @railway/cli

# 2. Login
railway login

# 3. Initialize project
railway init

# 4. Add PostgreSQL
railway add postgres

# 5. Add Redis
railway add redis

# 6. Set environment variables
railway variables set ENCRYPTION_KEY=your-secret-key
railway variables set NODE_ENV=production

# 7. Deploy
railway up
```

**Railway auto-configures:**
- DATABASE_URL ✅
- REDIS_URL ✅
- SSL certificates ✅
- Auto-scaling ✅

---

### Option 3: Docker Compose (Self-Hosted)

```yaml
# docker-compose.prod.yml
version: '3.8'

services:
  mcp-server:
    build: .
    image: mcp-server:latest
    deploy:
      replicas: 3
      restart_policy:
        condition: on-failure
        delay: 5s
        max_attempts: 3
      resources:
        limits:
          cpus: '1'
          memory: 2G
        reservations:
          cpus: '0.5'
          memory: 1G
    ports:
      - "3000-3002:3000"
    environment:
      - NODE_ENV=production
      - DATABASE_URL=postgresql://user:pass@postgres:5432/mcp
      - REDIS_URL=redis://redis:6379
      - ENCRYPTION_KEY=${ENCRYPTION_KEY}
    depends_on:
      - postgres
      - redis
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 40s

  postgres:
    image: postgres:16-alpine
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./init.sql:/docker-entrypoint-initdb.d/init.sql
    environment:
      - POSTGRES_DB=mcp
      - POSTGRES_USER=mcpuser
      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mcpuser"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes --maxmemory 512mb --maxmemory-policy allkeys-lru
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 3s
      retries: 3

  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./ssl:/etc/nginx/ssl:ro
    depends_on:
      - mcp-server

volumes:
  postgres_data:
  redis_data:
```

**Nginx Configuration:**
```nginx
# nginx.conf
upstream mcp_backend {
    least_conn;  # Load balance algorithm
    server mcp-server-1:3000;
    server mcp-server-2:3000;
    server mcp-server-3:3000;
}

server {
    listen 80;
    server_name mcp.yourdomain.com;
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name mcp.yourdomain.com;

    ssl_certificate /etc/nginx/ssl/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/key.pem;
    
    # Security headers
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    
    # Rate limiting
    limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;
    limit_req zone=api burst=20 nodelay;
    
    location / {
        proxy_pass http://mcp_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        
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
```

---

## 6. Scaling Strategy

### Horizontal Scaling (Add More Servers)

```
Load: 100 users          Load: 1000 users       Load: 2000 users
     │                        │                      │
     ↓                        ↓                      ↓
┌─────────┐            ┌─────────┬─────────┐    ┌─────────┬─────────┬─────────┬─────────┐
│ Server 1│            │Server 1 │Server 2 │    │Server 1 │Server 2 │Server 3 │Server 4 │
└─────────┘            └─────────┴─────────┘    └─────────┴─────────┴─────────┴─────────┘
     │                         │                           │
     ↓                         ↓                           ↓
 PostgreSQL              PostgreSQL                  PostgreSQL
   + Redis                 + Redis                    + Redis (Cluster)
```

### Database Scaling

#### **Read Replicas**
```
        Writes (Insert/Update/Delete)
              ↓
    ┌─────────────────┐
    │  Primary DB     │ ← All writes go here
    │  (Read+Write)   │
    └────────┬────────┘
             │ Replication
        ┌────┼────┬────┐
        ↓    ↓    ↓    ↓
    ┌────┐ ┌────┐ ┌────┐
    │Rep1│ │Rep2│ │Rep3│ ← Reads distributed here
    └────┘ └────┘ └────┘
      ↑      ↑      ↑
      └──────┴──────┘
    Read queries (SELECT)
```

**Configuration:**
```typescript
// Connection pooling with read replicas
const primaryPool = new Pool({
    host: 'primary.db.com',
    max: 20,
});

const replicaPools = [
    new Pool({ host: 'replica1.db.com', max: 20 }),
    new Pool({ host: 'replica2.db.com', max: 20 }),
    new Pool({ host: 'replica3.db.com', max: 20 }),
];

// Write operations
async function writeData(data) {
    return primaryPool.query('INSERT INTO ...', [data]);
}

// Read operations - round robin
let replicaIndex = 0;
async function readData(id) {
    const pool = replicaPools[replicaIndex];
    replicaIndex = (replicaIndex + 1) % replicaPools.length;
    return pool.query('SELECT * FROM ... WHERE id = $1', [id]);
}
```

#### **Connection Pool Optimization**
```typescript
// Production settings
const pool = new Pool({
    host: process.env.DB_HOST,
    database: 'mcp',
    max: 50,                    // Maximum connections
    min: 10,                    // Minimum connections
    idleTimeoutMillis: 30000,   // Close idle connections after 30s
    connectionTimeoutMillis: 5000, // Timeout if can't connect
    maxUses: 7500,              // Retire connection after 7500 uses
    allowExitOnIdle: false,     // Don't close pool on idle
});

// Health check
setInterval(async () => {
    try {
        await pool.query('SELECT 1');
        console.log('DB connection healthy');
    } catch (err) {
        console.error('DB connection failed:', err);
        // Alert monitoring system
    }
}, 60000); // Every minute
```

### Redis Scaling

#### **Redis Cluster**
```
┌────────────────────────────────────────────┐
│            Redis Cluster                    │
├────────────┬────────────┬──────────────────┤
│  Master 1  │  Master 2  │  Master 3        │
│  (0-5460)  │(5461-10922)│(10923-16383)     │
│    Slots   │   Slots    │    Slots         │
└─────┬──────┴─────┬──────┴─────┬────────────┘
      │            │            │
      ↓            ↓            ↓
  ┌────────┐  ┌────────┐  ┌────────┐
  │Replica1│  │Replica2│  │Replica3│
  └────────┘  └────────┘  └────────┘
```

**Setup:**
```bash
# Create Redis cluster
redis-cli --cluster create \
    node1:6379 node2:6379 node3:6379 \
    node4:6379 node5:6379 node6:6379 \
    --cluster-replicas 1
```

```typescript
// Connect to cluster
import Redis from 'ioredis';

const redis = new Redis.Cluster([
    { host: 'node1', port: 6379 },
    { host: 'node2', port: 6379 },
    { host: 'node3', port: 6379 },
]);
```

### Auto-Scaling Rules

```typescript
// Metrics-based auto-scaling
const scalingRules = {
    scaleUp: {
        cpuThreshold: 70,      // Scale up if CPU > 70%
        memoryThreshold: 80,   // Scale up if Memory > 80%
        requestRate: 1000,     // Scale up if > 1000 req/sec
        responseTime: 500,     // Scale up if avg > 500ms
    },
    scaleDown: {
        cpuThreshold: 30,      // Scale down if CPU < 30%
        memoryThreshold: 40,   // Scale down if Memory < 40%
        idleTime: 300,         // Scale down if idle for 5 min
    },
    limits: {
        minInstances: 2,       // Always have at least 2
        maxInstances: 20,      // Never exceed 20
        cooldown: 300,         // Wait 5 min between scaling
    }
};
```

---

## 7. Monitoring & Maintenance

### Monitoring Stack

```
┌─────────────────────────────────────────────────┐
│              Monitoring Architecture             │
└─────────────────────────────────────────────────┘

MCP Server → Prometheus → Grafana → Alerts
     │           │           │          │
     ↓           ↓           ↓          ↓
  Metrics    Time Series  Dashboards  PagerDuty
            Database      Visualize   Slack
                                      Email
```

### Key Metrics to Monitor

```typescript
// Prometheus metrics
const metrics = {
    http: {
        requestDuration: new Histogram({
            name: 'http_request_duration_seconds',
            help: 'HTTP request duration',
            labelNames: ['method', 'route', 'status_code'],
            buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5],
        }),
        requestTotal: new Counter({
            name: 'http_requests_total',
            help: 'Total HTTP requests',
            labelNames: ['method', 'route', 'status_code'],
        }),
    },
    database: {
        queryDuration: new Histogram({
            name: 'db_query_duration_seconds',
            help: 'Database query duration',
        }),
        poolSize: new Gauge({
            name: 'db_pool_size',
            help: 'Database connection pool size',
        }),
    },
    redis: {
        hitRate: new Counter({
            name: 'cache_hits_total',
            help: 'Cache hit count',
        }),
        missRate: new Counter({
            name: 'cache_misses_total',
            help: 'Cache miss count',
        }),
    },
    github: {
        apiCalls: new Counter({
            name: 'github_api_calls_total',
            help: 'GitHub API call count',
        }),
        rateLimitRemaining: new Gauge({
            name: 'github_rate_limit_remaining',
            help: 'GitHub API rate limit remaining',
        }),
    },
};
```

### Grafana Dashboard

```
┌──────────────────────────────────────────────────────┐
│            MCP Server Dashboard                       │
├──────────────────────────────────────────────────────┤
│  Total Requests: 1.2M     Active Users: 342         │
│  Avg Response: 45ms       Error Rate: 0.02%         │
├──────────────────────────────────────────────────────┤
│                                                       │
│  [Request Rate Graph]   [Response Time Graph]        │
│                                                       │
│  [CPU Usage]  [Memory]  [DB Connections]            │
│                                                       │
│  [Cache Hit Rate: 94%]  [GitHub API: 4850/5000]     │
│                                                       │
│  Recent Errors:                                      │
│  - None in last hour ✅                              │
└──────────────────────────────────────────────────────┘
```

### Alerting Rules

```yaml
# prometheus-alerts.yml
groups:
  - name: mcp_server
    interval: 30s
    rules:
      - alert: HighErrorRate
        expr: rate(http_requests_total{status_code=~"5.."}[5m]) > 0.05
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "High error rate detected"
          description: "Error rate is {{ $value }} (>5%)"

      - alert: HighResponseTime
        expr: histogram_quantile(0.95, http_request_duration_seconds_bucket) > 1
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "High response time"
          description: "P95 latency is {{ $value }}s"

      - alert: DatabaseConnectionPoolExhausted
        expr: db_pool_size >= db_pool_max_size * 0.9
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "Database connection pool nearly exhausted"

      - alert: RedisDown
        expr: up{job="redis"} == 0
        for: 1m
        labels:
          severity: critical
        annotations:
          summary: "Redis is down"
```

### Logging Strategy

```typescript
// Winston logger configuration
import winston from 'winston';

const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    defaultMeta: {
        service: 'mcp-server',
        environment: process.env.NODE_ENV,
    },
    transports: [
        // Write to files
        new winston.transports.File({
            filename: 'logs/error.log',
            level: 'error',
            maxsize: 10485760, // 10MB
            maxFiles: 5,
        }),
        new winston.transports.File({
            filename: 'logs/combined.log',
            maxsize: 10485760,
            maxFiles: 10,
        }),
        // Send to CloudWatch/ELK
        new CloudWatchTransport({
            logGroupName: '/mcp-server/production',
            logStreamName: `server-${process.env.INSTANCE_ID}`,
        }),
    ],
});

// Add console in development
if (process.env.NODE_ENV !== 'production') {
    logger.add(new winston.transports.Console({
        format: winston.format.simple(),
    }));
}
```

---

## Production Checklist ✅

### Pre-Deployment
- [ ] Environment variables set
- [ ] Secrets stored securely (AWS Secrets Manager)
- [ ] SSL certificates configured
- [ ] Database migrations tested
- [ ] Backups configured
- [ ] Monitoring set up
- [ ] Load testing completed
- [ ] Security audit passed

### Deployment
- [ ] Blue-green deployment strategy
- [ ] Health checks passing
- [ ] Auto-scaling configured
- [ ] Log aggregation working
- [ ] Metrics being collected
- [ ] Alerts configured

### Post-Deployment
- [ ] Monitor error rates
- [ ] Check response times
- [ ] Verify database connections
- [ ] Test failover scenarios
- [ ] Review logs
- [ ] Performance testing

---

## Cost Estimation

### AWS Monthly Costs (2000 concurrent users)

```
┌────────────────────────────┬──────────────┐
│ Service                    │ Monthly Cost │
├────────────────────────────┼──────────────┤
│ ECS Fargate (4 tasks)      │ $120         │
│ RDS PostgreSQL (Multi-AZ)  │ $180         │
│ ElastiCache Redis          │ $45          │
│ Application Load Balancer  │ $25          │
│ Data Transfer              │ $30          │
│ CloudWatch Logs            │ $15          │
│ Secrets Manager            │ $3           │
├────────────────────────────┼──────────────┤
│ Total                      │ ~$418/month  │
└────────────────────────────┴──────────────┘
```

### Railway Costs
```
- Hobby Plan: $5/month (limited scale)
- Pro Plan: $20/month (good for 1000 users)
- Team Plan: Custom pricing
```

---

## Summary

### Architecture Highlights
✅ **Stateless servers** - Easy to scale horizontally
✅ **Centralized data** - PostgreSQL + Redis
✅ **Load balanced** - Distribute traffic evenly
✅ **Auto-scaling** - Handle traffic spikes
✅ **High availability** - Multi-AZ, replicas
✅ **Monitored** - Prometheus + Grafana
✅ **Secure** - SSL, encrypted data, secrets management

### Production-Ready Features
✅ Health checks
✅ Graceful shutdown
✅ Connection pooling
✅ Rate limiting
✅ Circuit breaker
✅ Caching
✅ Logging
✅ Metrics
✅ Auto-scaling
✅ Backups

**You now have everything needed to deploy a production-grade MCP server!** 🚀
