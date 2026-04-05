import { AuthManager } from '../src/auth/manager';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config();

const STORAGE_DIR = path.join(process.cwd(), '.mcp-storage');
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-secret-key';

async function seed() {
    const args = process.argv.slice(2);
    if (args.length < 2) {
        console.error('Usage: ts-node scripts/seed-token.ts <userId> <token>');
        process.exit(1);
    }

    const [userId, token] = args;
    const authManager = new AuthManager(ENCRYPTION_KEY, STORAGE_DIR);
    
    await authManager.saveToken(userId, token);
    console.log(`Successfully saved encrypted token for user: ${userId}`);
}

seed().catch(console.error);
