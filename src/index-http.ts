import * as dotenv from 'dotenv';
import { PostgresStore } from './database/postgres-store';
import { RedisCache } from './cache/redis-cache';
import { DistributedAuthManager } from './auth/distributed-auth-manager';
import { DistributedCircuitBreaker } from './resilience/distributed-circuit-breaker';
import { GitHubClientPool } from './github/client-pool';
import { HttpMcpServer } from './server/http-server';
import { RepoTools } from './tools/repos';
import { WorkflowTools } from './tools/workflows';
import { ActionTools } from './tools/actions';

dotenv.config();

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:password@localhost:5432/mcp';
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-secret-key-change-in-production';
const GITHUB_PROXY_URL = process.env.GITHUB_PROXY_URL;

async function main() {
    console.log('Starting Enterprise MCP Server...');

    // Initialize infrastructure
    const postgresStore = new PostgresStore(DATABASE_URL);
    await postgresStore.init();
    console.log('PostgreSQL connected and initialized');

    const redisCache = new RedisCache(REDIS_URL);
    console.log('Redis connected');

    const authManager = new DistributedAuthManager(ENCRYPTION_KEY, postgresStore, redisCache);
    const circuitBreaker = new DistributedCircuitBreaker(redisCache);
    const clientPool = new GitHubClientPool(redisCache, circuitBreaker);

    // List tools handler
    const listToolsHandler = async () => {
        return {
            tools: [
                {
                    name: 'list_repositories',
                    description: 'List repositories for the authenticated user',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            userId: { type: 'string', description: 'The local user ID to use for authentication' }
                        },
                        required: ['userId']
                    },
                },
                {
                    name: 'get_repository',
                    description: 'Get details for a specific repository',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'userId']
                    },
                },
                {
                    name: 'list_workflows',
                    description: 'List workflows in a repository',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'userId']
                    },
                },
                {
                    name: 'run_workflow',
                    description: 'Trigger a workflow dispatch',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            workflow_id: { type: 'string' },
                            ref: { type: 'string' },
                            inputs: { type: 'object', additionalProperties: true },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'workflow_id', 'ref', 'userId']
                    },
                },
                {
                    name: 'get_workflow_run',
                    description: 'Get details for a specific workflow run',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            run_id: { type: 'number' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'run_id', 'userId']
                    },
                },
                {
                    name: 'list_workflow_run_jobs',
                    description: 'List jobs for a specific workflow run',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            run_id: { type: 'number' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'run_id', 'userId']
                    },
                },
                {
                    name: 'cancel_workflow_run',
                    description: 'Cancel a workflow run',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            run_id: { type: 'number' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'run_id', 'userId']
                    },
                },
                {
                    name: 'rerun_workflow_run',
                    description: 'Rerun a workflow run',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            run_id: { type: 'number' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'run_id', 'userId']
                    },
                },
                {
                    name: 'list_workflow_runs',
                    description: 'List recent runs for a workflow',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            workflow_id: { type: 'string' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'workflow_id', 'userId']
                    },
                },
                {
                    name: 'get_job_logs',
                    description: 'Download logs for a specific job',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            owner: { type: 'string' },
                            repo: { type: 'string' },
                            job_id: { type: 'number' },
                            userId: { type: 'string' }
                        },
                        required: ['owner', 'repo', 'job_id', 'userId']
                    },
                }
            ]
        };
    };

    // Request handler
    const requestHandler = async (name: string, args: any) => {
        const userId = args?.userId;
        
        if (!userId) {
            throw new Error('userId is required for all tools');
        }

        const token = await authManager.getToken(userId);
        if (!token) {
            throw new Error(`No token found for user ${userId}. Please authenticate first.`);
        }

        const client = clientPool.getClient(userId, token, GITHUB_PROXY_URL);
        const repos = new RepoTools(client);
        const workflows = new WorkflowTools(client);
        const actions = new ActionTools(client);

        switch (name) {
            case 'list_repositories':
                return await repos.listRepositories(args);
            case 'get_repository':
                return await repos.getRepository(args);
            case 'list_workflows':
                return await workflows.listWorkflows(args);
            case 'run_workflow':
                return await actions.runWorkflow(args);
            case 'get_workflow_run':
                return await actions.getWorkflowRun(args);
            case 'list_workflow_run_jobs':
                return await actions.listWorkflowRunJobs(args);
            case 'cancel_workflow_run':
                return await actions.cancelWorkflowRun(args);
            case 'rerun_workflow_run':
                return await actions.rerunWorkflowRun(args);
            case 'list_workflow_runs':
                return await workflows.listWorkflowRuns(args);
            case 'get_job_logs':
                return await actions.getJobLogs(args);
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    };

    // Create and start HTTP server
    const httpServer = new HttpMcpServer({
        port: PORT,
        postgresStore,
        redisCache,
        requestHandler,
        listToolsHandler
    });

    httpServer.listen();

    // Graceful shutdown
    process.on('SIGINT', async () => {
        console.log('\nShutting down gracefully...');
        await postgresStore.disconnect();
        await redisCache.disconnect();
        process.exit(0);
    });

    process.on('SIGTERM', async () => {
        console.log('\nShutting down gracefully...');
        await postgresStore.disconnect();
        await redisCache.disconnect();
        process.exit(0);
    });
}

main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
