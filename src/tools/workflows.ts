import { GitHubClient } from '../github/client';
import { DistributedGitHubClient } from '../github/distributed-client';
import { z } from 'zod';

export const ListWorkflowsSchema = z.object({
    owner: z.string(),
    repo: z.string()
});

export const ListWorkflowRunsSchema = z.object({
    owner: z.string(),
    repo: z.string(),
    workflow_id: z.union([z.string(), z.number()])
});

export class WorkflowTools {
    constructor(private github: GitHubClient | DistributedGitHubClient) {}

    public async listWorkflows(args: z.infer<typeof ListWorkflowsSchema>) {
        return this.github.call(`workflows:list:${args.owner}/${args.repo}`, async (octokit) => {
            const { data } = await octokit.actions.listRepoWorkflows({
                owner: args.owner,
                repo: args.repo
            });
            return data.workflows.map(wf => ({
                id: wf.id,
                name: wf.name,
                path: wf.path,
                state: wf.state
            }));
        });
    }

    public async listWorkflowRuns(args: z.infer<typeof ListWorkflowRunsSchema>) {
        return this.github.call(`workflow_runs:list:${args.owner}/${args.repo}:${args.workflow_id}`, async (octokit) => {
            const { data } = await octokit.actions.listWorkflowRuns({
                owner: args.owner,
                repo: args.repo,
                workflow_id: args.workflow_id
            });
            return data.workflow_runs.map(run => ({
                id: run.id,
                name: run.name,
                status: run.status,
                conclusion: run.conclusion,
                html_url: run.html_url
            }));
        });
    }
}
