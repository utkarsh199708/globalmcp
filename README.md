# Global MCP - Enterprise GitHub MCP Server

Enterprise-scale Model Context Protocol (MCP) server for GitHub with support for 2000+ concurrent users and 5 million writes per day.

## Features

✅ **Distributed Architecture**
- PostgreSQL for persistent token storage
- Redis for high-performance caching
- Horizontal scaling with multiple server instances

✅ **Resilience & Reliability**
- Distributed circuit breaker pattern
- Graceful degradation with stale cache fallback
- Connection pooling for GitHub API clients

✅ **Performance**
- Sub-millisecond cache reads
- Rate limiting (60 req/min per user)
- Request/response compression

✅ **Monitoring**
- Prometheus-compatible metrics endpoint
- Health check endpoint
- Real-time performance tracking

✅ **Security**
- AES-256-GCM token encryption
- Helmet.js security headers
- Rate limiting at IP and user levels

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│   Client    │────▶│  Load        │────▶│  MCP        │
│  (HTTP/WS)  │     │  Balancer    │     │  Server     │
└─────────────┘     └──────────────┘     └─────────────┘
                                                │
                          ┌─────────────────────┼──────────────┐
                          │                     │              │
                    ┌─────▼─────┐        ┌──────▼─────┐  ┌────▼─────┐
                    │PostgreSQL │        │   Redis    │  │  GitHub  │
                    │  (Tokens) │        │  (Cache)   │  │   API    │
                    └───────────┘        └────────────┘  └──────────┘
```

## Quick Start

### Prerequisites

- Node.js 20+
- Docker & Docker Compose
- PostgreSQL 16+ (or use Docker)
- Redis 7+ (or use Docker)

### Option 1: Docker Compose (Recommended)

1. **Clone and setup:**
```bash
git clone https://github.com/utkarsh199708/globalmcp.git
cd globalmcp
```

2. **Configure environment:**
```bash
cp .env.example .env
# Edit .env and set ENCRYPTION_KEY to a secure random string (min 32 chars)
```

3. **Start all services:**
```bash
docker-compose up -d
```

The server will be available at `http://localhost:3000`

### Option 2: Local Development

1. **Install dependencies:**
```bash
npm install
```

2. **Start PostgreSQL and Redis:**
```bash
# Using Docker
docker run -d --name postgres -p 5432:5432 \
  -e POSTGRES_DB=mcp -e POSTGRES_PASSWORD=password postgres:16-alpine

docker run -d --name redis -p 6379:6379 redis:7-alpine
```

3. **Configure environment:**
```bash
cp .env.example .env
# Edit .env with your database credentials
```

4. **Build and start:**
```bash
npm run build
npm start
```

Or for development with auto-reload:
```bash
npm run dev
```

## API Endpoints

### Health Check
```bash
curl http://localhost:3000/health
```

### List Tools
```bash
curl -X POST http://localhost:3000/mcp/list-tools \
  -H "Content-Type: application/json"
```

### Call Tool
```bash
curl -X POST http://localhost:3000/mcp/call-tool \
  -H "Content-Type: application/json" \
  -d '{
    "name": "list_repositories",
    "arguments": {
      "userId": "user123"
    }
  }'
```

### Metrics (Prometheus)
```bash
curl http://localhost:3000/metrics
```

### Status
```bash
curl http://localhost:3000/status
```

## Authentication Setup

Before using the MCP server, you need to store GitHub tokens for your users:

```bash
# Using the seed script
npm run dev
# Then use scripts/seed-token.ts to add tokens
```

Or use the HTTP API to add tokens programmatically:

```typescript
import { DistributedAuthManager } from './src/auth/distributed-auth-manager';

const authManager = new DistributedAuthManager(
  process.env.ENCRYPTION_KEY,
  postgresStore,
  redisCache
);

await authManager.saveToken('user123', 'ghp_YourGitHubToken');
```

## Available Tools

### Repository Tools
- `list_repositories` - List user's repositories
- `get_repository` - Get repository details

### Workflow Tools
- `list_workflows` - List workflows in a repository
- `list_workflow_runs` - List workflow runs

### Action Tools
- `run_workflow` - Trigger a workflow dispatch
- `get_workflow_run` - Get workflow run details
- `list_workflow_run_jobs` - List jobs for a workflow run
- `cancel_workflow_run` - Cancel a running workflow
- `rerun_workflow_run` - Rerun a workflow
- `get_job_logs` - Get job logs

## Monitoring

### Prometheus Integration

Add to your `prometheus.yml`:

```yaml
scrape_configs:
  - job_name: 'mcp-server'
    static_configs:
      - targets: ['localhost:3000']
    metrics_path: '/metrics'
```

### Key Metrics

- `mcp_requests_total` - Total requests
- `mcp_errors_total` - Total errors
- `mcp_error_rate` - Error rate percentage

### Grafana Dashboard

Import the dashboard from `grafana/dashboards/mcp-dashboard.json` (coming soon)

## Scaling

### Horizontal Scaling

Run multiple instances behind a load balancer:

```bash
# Using Docker Compose scale
docker-compose up -d --scale mcp-server=5
```

### Kubernetes

See `ENTERPRISE_SCALING_PLAN.md` for Kubernetes deployment manifests.

### Performance Targets

- **Latency**: p95 < 500ms, p99 < 1s
- **Throughput**: 500+ requests/second
- **Availability**: 99.9% uptime
- **Concurrent Users**: 2000+
- **Daily Writes**: 5M+

## Configuration

Environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3000 | HTTP server port |
| `DATABASE_URL` | postgresql://... | PostgreSQL connection string |
| `REDIS_URL` | redis://... | Redis connection string |
| `ENCRYPTION_KEY` | (required) | Token encryption key (min 32 chars) |
| `GITHUB_PROXY_URL` | - | Optional GitHub Enterprise URL |
| `NODE_ENV` | development | Environment (development/production) |

## Troubleshooting

### Database connection issues

```bash
# Check PostgreSQL is running
docker ps | grep postgres

# Check connection
psql postgresql://postgres:password@localhost:5432/mcp
```

### Redis connection issues

```bash
# Check Redis is running
docker ps | grep redis

# Test connection
redis-cli ping
```

### High error rates

Check circuit breaker status:
```bash
curl http://localhost:3000/status
```

Reset circuit breaker via Redis:
```bash
redis-cli DEL "cb:*"
```

## Development

### Project Structure

```
globalmcp/
├── src/
│   ├── auth/           # Authentication & token management
│   ├── cache/          # Redis & SQLite cache implementations
│   ├── database/       # PostgreSQL data access
│   ├── github/         # GitHub client & connection pooling
│   ├── resilience/     # Circuit breaker & rate limiting
│   ├── server/         # HTTP server
│   ├── tools/          # MCP tool implementations
│   ├── index.ts        # Original stdio server
│   └── index-http.ts   # HTTP server entry point
├── scripts/            # Utility scripts
├── docker-compose.yml  # Docker orchestration
├── Dockerfile          # Container image
└── package.json        # Dependencies
```

### Running Tests

```bash
npm test
```

### Load Testing

Using k6:

```bash
# Install k6
brew install k6  # macOS
# or download from https://k6.io/

# Run load test (see ENTERPRISE_SCALING_PLAN.md)
k6 run --vus 100 --duration 30s load-test.js
```

## Migration from Original

The original stdio-based server is still available in `src/index.ts`. To migrate:

1. Update your MCP client to use HTTP instead of stdio
2. Add environment variables for PostgreSQL and Redis
3. Migrate existing tokens using the auth manager
4. Start using `index-http.ts` instead of `index.ts`

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## License

ISC

## Support

- GitHub Issues: https://github.com/utkarsh199708/globalmcp/issues
- Email: [your-email@example.com]

## Credits

Built with:
- [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/sdk)
- [@octokit/rest](https://github.com/octokit/rest.js)
- Express.js
- PostgreSQL
- Redis

## Roadmap

- [ ] GraphQL API support
- [ ] WebSocket real-time notifications
- [ ] Multi-region deployment guide
- [ ] Automated backup/restore
- [ ] SAML/OAuth integration
- [ ] Advanced analytics dashboard
