import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export class AuthManager {
    private readonly algorithm = 'aes-256-cbc';
    private readonly key: Buffer;
    private readonly ivLength = 16;
    private readonly tokenPath: string;

    constructor(encryptionKey: string, storageDir: string) {
        // Ensure key is 32 bytes for aes-256
        this.key = crypto.scryptSync(encryptionKey, 'salt', 32);
        this.tokenPath = path.join(storageDir, 'tokens.enc');
        
        if (!fs.existsSync(storageDir)) {
            fs.mkdirSync(storageDir, { recursive: true });
        }
    }

    /**
     * Store an encrypted token for a user.
     */
    public async saveToken(userId: string, token: string): Promise<void> {
        const iv = crypto.randomBytes(this.ivLength);
        const cipher = crypto.createCipheriv(this.algorithm, this.key, iv);
        let encrypted = cipher.update(token, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        
        const data = {
            iv: iv.toString('hex'),
            content: encrypted
        };

        const currentTokens = this.loadAllTokens();
        currentTokens[userId] = data;
        
        fs.writeFileSync(this.tokenPath, JSON.stringify(currentTokens, null, 2));
    }

    /**
     * Retrieve and decrypt a token for a user.
     */
    public getToken(userId: string): string | null {
        const tokens = this.loadAllTokens();
        const data = tokens[userId];
        
        if (!data) return null;

        try {
            const iv = Buffer.from(data.iv, 'hex');
            const decipher = crypto.createDecipheriv(this.algorithm, this.key, iv);
            let decrypted = decipher.update(data.content, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            return decrypted;
        } catch (error) {
            console.error('Failed to decrypt token:', error);
            return null;
        }
    }

    private loadAllTokens(): Record<string, { iv: string; content: string }> {
        if (!fs.existsSync(this.tokenPath)) {
            return {};
        }
        try {
            return JSON.parse(fs.readFileSync(this.tokenPath, 'utf8'));
        } catch {
            return {};
        }
    }
}
