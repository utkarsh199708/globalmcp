import express, { Request, Response, NextFunction } from 'express';
import compression from 'compression';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { PostgresStore } from '../database/postgres-store';
import { RedisCache } from '../cache/redis-cache';

declare global {
    var mcpRequestCount: number;
    var mcpErrorCount: number;
}

global.mcpRequestCount = 0;
global.mcpErrorCount = 0;

export interface HttpServerConfig {
    port: number;
    postgresStore: PostgresStore;
    redisCache: RedisCache;
    requestHandler: (name: string, args: any) => Promise<any>;
    listToolsHandler: () => Promise<any>;
}

export class HttpMcpServer {
    private app: express.Application;
    private config: HttpServerConfig;
    
    constructor(config: HttpServerConfig) {
        this.app = express();
        this.config = config;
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
        
        // Global rate limiting - 100 requests per minute per IP
        const limiter = rateLimit({
            windowMs: 60 * 1000,
            max: 100,
            standardHeaders: true,
            legacyHeaders: false,
            message: 'Too many requests from this IP'
        });
        this.app.use(limiter);

        // Per-user rate limiting for tool calls
        const userLimiter = rateLimit({
            windowMs: 60 * 1000,
            max: 60, // 60 requests per minute per user
            keyGenerator: (req: Request) => req.body?.arguments?.userId || req.ip || 'unknown',
            skip: (req: Request) => !req.body?.arguments?.userId
        });
        this.app.use('/mcp/call-tool', userLimiter);

        // Request logging
        this.app.use((req: Request, res: Response, next: NextFunction) => {
            const start = Date.now();
            res.on('finish', () => {
                const duration = Date.now() - start;
                console.log(`${req.method} ${req.path} - ${res.statusCode} - ${duration}ms`);
            });
            next();
        });
    }

    private setupRoutes(): void {
        // Health check
        this.app.get('/health', async (req: Request, res: Response) => {
            const dbHealthy = await this.config.postgresStore.healthCheck();
            const status = dbHealthy ? 'healthy' : 'unhealthy';
            const statusCode = dbHealthy ? 200 : 503;
            
            res.status(statusCode).json({ 
                status, 
                timestamp: new Date().toISOString(),
                database: dbHealthy ? 'connected' : 'disconnected'
            });
        });

        // MCP list tools endpoint
        this.app.post('/mcp/list-tools', async (req: Request, res: Response) => {
            try {
                global.mcpRequestCount++;
                const response = await this.config.listToolsHandler();
                res.json(response);
            } catch (error: any) {
                global.mcpErrorCount++;
                res.status(500).json({ error: error.message });
            }
        });

        // MCP call tool endpoint
        this.app.post('/mcp/call-tool', async (req: Request, res: Response) => {
            const startTime = Date.now();
            try {
                const { name, arguments: args } = req.body;
                const userId = args?.userId;

                if (!name) {
                    return res.status(400).json({ error: 'Tool name is required' });
                }

                if (!userId) {
                    return res.status(400).json({ error: 'userId is required' });
                }

                global.mcpRequestCount++;
                const response = await this.config.requestHandler(name, args);
                
                // Record metrics
                const duration = Date.now() - startTime;
                await this.config.postgresStore.recordMetric(userId, name, duration, 200);
                
                res.json(response);
            } catch (error: any) {
                global.mcpErrorCount++;
                const duration = Date.now() - startTime;
                const userId = req.body?.arguments?.userId || 'unknown';
                
                await this.config.postgresStore.recordMetric(
                    userId, 
                    req.body?.name || 'unknown', 
                    duration, 
                    500, 
                    error.message
                );
                
                res.status(500).json({ error: error.message });
            }
        });

        // Metrics endpoint (Prometheus-compatible)
        this.app.get('/metrics', async (req: Request, res: Response) => {
            res.set('Content-Type', 'text/plain');
            res.send(`
# HELP mcp_requests_total Total number of MCP requests
# TYPE mcp_requests_total counter
mcp_requests_total ${global.mcpRequestCount}

# HELP mcp_errors_total Total number of MCP errors
# TYPE mcp_errors_total counter
mcp_errors_total ${global.mcpErrorCount}

# HELP mcp_error_rate Error rate percentage
# TYPE mcp_error_rate gauge
mcp_error_rate ${global.mcpRequestCount > 0 ? (global.mcpErrorCount / global.mcpRequestCount * 100).toFixed(2) : 0}
            `.trim());
        });

        // Status endpoint
        this.app.get('/status', async (req: Request, res: Response) => {
            res.json({
                uptime: process.uptime(),
                memory: process.memoryUsage(),
                requests: global.mcpRequestCount,
                errors: global.mcpErrorCount,
                errorRate: global.mcpRequestCount > 0 
                    ? (global.mcpErrorCount / global.mcpRequestCount * 100).toFixed(2) + '%' 
                    : '0%'
            });
        });

        // 404 handler
        this.app.use((req: Request, res: Response) => {
            res.status(404).json({ error: 'Not found' });
        });
    }

    public listen(): void {
        const httpServer = createServer(this.app);
        
        // WebSocket support for real-time updates (future enhancement)
        const wss = new WebSocketServer({ server: httpServer });
        
        wss.on('connection', (ws) => {
            console.log('WebSocket client connected');
            
            ws.on('message', async (message) => {
                try {
                    const data = JSON.parse(message.toString());
                    const { name, arguments: args } = data;
                    
                    const response = await this.config.requestHandler(name, args);
                    ws.send(JSON.stringify({ success: true, data: response }));
                } catch (error: any) {
                    ws.send(JSON.stringify({ success: false, error: error.message }));
                }
            });

            ws.on('close', () => {
                console.log('WebSocket client disconnected');
            });
        });

        httpServer.listen(this.config.port, () => {
            console.log(`HTTP MCP Server listening on port ${this.config.port}`);
            console.log(`Health check: http://localhost:${this.config.port}/health`);
            console.log(`Metrics: http://localhost:${this.config.port}/metrics`);
        });
    }
}
