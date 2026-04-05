import { GitHubClient } from '../github/client';
import { DistributedGitHubClient } from '../github/distributed-client';
import { z } from 'zod';

export const RunWorkflowSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    workflow_id: z.union([z.string(), z.number()]),
    ref: z.string(),
    inputs: z.record(z.string(), z.any()).optional()
});

export const GetWorkflowRunSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    run_id: z.number()
});

export const ListWorkflowRunJobsSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    run_id: z.number()
});

export const CancelWorkflowRunSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    run_id: z.number()
});

export const RerunWorkflowRunSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    run_id: z.number()
});

export const GetJobLogsSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    job_id: z.number()
});

export class ActionTools {
    constructor(private github: GitHubClient | DistributedGitHubClient) {}

    public async runWorkflow(args: z.infer<typeof RunWorkflowSchema>) {
        // Workflow dispatch is usually not cached for performance reasons, but let's use the client for resilience
        return this.github.call(`workflow:run:${args.owner}/${args.repo}:${args.workflow_id}`, async (octokit) => {
            const { status } = await octokit.actions.createWorkflowDispatch({
                owner: args.owner,
                repo: args.repo,
                workflow_id: args.workflow_id,
                ref: args.ref,
                inputs: args.inputs
            });
            return { status, success: status === 204 };
        }, 0); // No TTL for dispatch
    }

    public async getWorkflowRun(args: z.infer<typeof GetWorkflowRunSchema>) {
        return this.github.call(`workflow_run:get:${args.owner}/${args.repo}:${args.run_id}`, async (octokit) => {
            const { data } = await octokit.actions.getWorkflowRun({
                owner: args.owner,
                repo: args.repo,
                run_id: args.run_id
            });
            return {
                id: data.id,
                name: data.name,
                status: data.status,
                conclusion: data.conclusion,
                html_url: data.html_url,
                created_at: data.created_at,
                updated_at: data.updated_at
            };
        }, 30); // Short TTL for status checks
    }

    public async listWorkflowRunJobs(args: z.infer<typeof ListWorkflowRunJobsSchema>) {
        return this.github.call(`workflow_run_jobs:list:${args.owner}/${args.repo}:${args.run_id}`, async (octokit) => {
            const { data } = await octokit.actions.listJobsForWorkflowRun({
                owner: args.owner,
                repo: args.repo,
                run_id: args.run_id
            });
            return data.jobs.map(job => ({
                id: job.id,
                name: job.name,
                status: job.status,
                conclusion: job.conclusion,
                started_at: job.started_at,
                completed_at: job.completed_at,
                steps: job.steps?.map(s => ({
                    name: s.name,
                    status: s.status,
                    conclusion: s.conclusion,
                    number: s.number
                }))
            }));
        }, 30);
    }

    public async cancelWorkflowRun(args: z.infer<typeof CancelWorkflowRunSchema>) {
        return this.github.call(`workflow_run:cancel:${args.owner}/${args.repo}:${args.run_id}`, async (octokit) => {
            const { status } = await octokit.actions.cancelWorkflowRun({
                owner: args.owner,
                repo: args.repo,
                run_id: args.run_id
            });
            return { status, success: status === 202 };
        }, 0);
    }

    public async rerunWorkflowRun(args: z.infer<typeof RerunWorkflowRunSchema>) {
        return this.github.call(`workflow_run:rerun:${args.owner}/${args.repo}:${args.run_id}`, async (octokit) => {
            const { status } = await octokit.actions.reRunWorkflow({
                owner: args.owner,
                repo: args.repo,
                run_id: args.run_id
            });
            return { status, success: status === 201 };
        }, 0);
    }

    public async getJobLogs(args: z.infer<typeof GetJobLogsSchema>) {
        return this.github.call(`job:logs:${args.job_id}`, async (octokit) => {
            const { data } = await octokit.actions.downloadJobLogsForWorkflowRun({
                owner: args.owner,
                repo: args.repo,
                job_id: args.job_id
            });
            return data;
        }, 3600); // Logs can be cached longer
    }
}
