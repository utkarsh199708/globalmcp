import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { AuthManager } from './auth/manager';
import { LocalCache } from './cache/local-cache';
import { GitHubClient } from './github/client';
import { RepoTools, ListRepositoriesSchema, GetRepositorySchema } from './tools/repos';
import { WorkflowTools, ListWorkflowsSchema, ListWorkflowRunsSchema } from './tools/workflows';
import { ActionTools, RunWorkflowSchema, GetJobLogsSchema } from './tools/actions';

dotenv.config();

const STORAGE_DIR = path.join(process.cwd(), '.mcp-storage');
const DB_PATH = path.join(STORAGE_DIR, 'cache.sqlite');
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-secret-key';

async function main() {
  const localCache = new LocalCache(DB_PATH);
  await localCache.init();

  const authManager = new AuthManager(ENCRYPTION_KEY, STORAGE_DIR);

  const server = new Server(
    {
      name: 'github-enterprise-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Help function to get client for a request
  const getClient = (userId: string) => {
    const token = authManager.getToken(userId);
    if (!token) throw new Error(`No token found for user ${userId}. Please authenticate.`);
    return new GitHubClient({
      auth: token,
      localCache,
      proxyUrl: process.env.GITHUB_PROXY_URL
    });
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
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
            inputs: { type: 'object', description: 'Optional input parameters for the workflow', additionalProperties: true },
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
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const userId = (args as any)?.userId;
    
    if (!userId) {
        throw new Error('userId is required for all tools');
    }

    const client = getClient(userId);
    const repos = new RepoTools(client);
    const workflows = new WorkflowTools(client);
    const actions = new ActionTools(client);

    try {
      switch (name) {
        case 'list_repositories':
          return { content: [{ type: 'text', text: JSON.stringify(await repos.listRepositories(args as any)) }] };
        case 'get_repository':
          return { content: [{ type: 'text', text: JSON.stringify(await repos.getRepository(args as any)) }] };
        case 'list_workflows':
          return { content: [{ type: 'text', text: JSON.stringify(await workflows.listWorkflows(args as any)) }] };
        case 'run_workflow':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.runWorkflow(args as any)) }] };
        case 'get_workflow_run':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.getWorkflowRun(args as any)) }] };
        case 'list_workflow_run_jobs':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.listWorkflowRunJobs(args as any)) }] };
        case 'cancel_workflow_run':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.cancelWorkflowRun(args as any)) }] };
        case 'rerun_workflow_run':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.rerunWorkflowRun(args as any)) }] };
        case 'list_workflow_runs':
          return { content: [{ type: 'text', text: JSON.stringify(await workflows.listWorkflowRuns(args as any)) }] };
        case 'get_job_logs':
          return { content: [{ type: 'text', text: JSON.stringify(await actions.getJobLogs(args as any)) }] };
        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } catch (error: any) {
      return {
        content: [{ type: 'text', text: `Error: ${error.message}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('GitHub Enterprise MCP server running on stdio');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
