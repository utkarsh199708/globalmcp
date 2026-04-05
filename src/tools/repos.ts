import { GitHubClient } from '../github/client';
import { DistributedGitHubClient } from '../github/distributed-client';
import { z } from 'zod';

export const ListRepositoriesSchema = z.object({
    userId: z.string()
});

export const GetRepositorySchema = z.object({
    owner: z.string(),
    repo: z.string(),
    userId: z.string()
});

export class RepoTools {
    constructor(private github: GitHubClient | DistributedGitHubClient) {}

    public async listRepositories(args: z.infer<typeof ListRepositoriesSchema>) {
        return this.github.call(`repos:list:${args.userId}`, async (octokit) => {
            const { data } = await octokit.repos.listForAuthenticatedUser();
            return data.map(repo => ({
                id: repo.id,
                name: repo.name,
                full_name: repo.full_name,
                description: repo.description,
                stargazers_count: repo.stargazers_count
            }));
        });
    }

    public async getRepository(args: z.infer<typeof GetRepositorySchema>) {
        return this.github.call(`repos:get:${args.owner}/${args.repo}`, async (octokit) => {
            const { data } = await octokit.repos.get({
                owner: args.owner,
                repo: args.repo
            });
            return {
                id: data.id,
                name: data.name,
                full_name: data.full_name,
                description: data.description,
                default_branch: data.default_branch,
                visibility: data.visibility
            };
        });
    }
}
