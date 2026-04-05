import * as crypto from 'crypto';
import { PostgresStore } from '../database/postgres-store';
import { RedisCache } from '../cache/redis-cache';

export class DistributedAuthManager {
    private readonly algorithm = 'aes-256-gcm';
    private readonly key: Buffer;
    private readonly ivLength = 16;
    private readonly authTagLength = 16;
    private readonly store: PostgresStore;
    private readonly cache: RedisCache;

    constructor(encryptionKey: string, store: PostgresStore, cache: RedisCache) {
        this.key = crypto.scryptSync(encryptionKey, 'salt', 32);
        this.store = store;
        this.cache = cache;
    }

    public async saveToken(userId: string, token: string): Promise<void> {
        const iv = crypto.randomBytes(this.ivLength);
        const cipher = crypto.createCipheriv(this.algorithm, this.key, iv);
        
        let encrypted = cipher.update(token, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        const authTag = cipher.getAuthTag().toString('hex');
        
        const encryptedData = encrypted + authTag;
        
        // Save to PostgreSQL
        await this.store.saveToken(userId, encryptedData, iv.toString('hex'));
        
        // Cache decrypted token for 1 hour
        await this.cache.set(`token:${userId}`, token, 3600);
    }

    public async getToken(userId: string): Promise<string | null> {
        // Try cache first
        const cached = await this.cache.get(`token:${userId}`);
        if (cached) return cached;

        // Fallback to database
        const data = await this.store.getToken(userId);
        if (!data) return null;

        try {
            const iv = Buffer.from(data.iv, 'hex');
            const encryptedData = data.token;
            const authTag = Buffer.from(encryptedData.slice(-32), 'hex');
            const encrypted = encryptedData.slice(0, -32);
            
            const decipher = crypto.createDecipheriv(this.algorithm, this.key, iv);
            decipher.setAuthTag(authTag);
            
            let decrypted = decipher.update(encrypted, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            
            // Cache for next time
            await this.cache.set(`token:${userId}`, decrypted, 3600);
            
            return decrypted;
        } catch (error) {
            console.error('Failed to decrypt token:', error);
            return null;
        }
    }

    public async deleteToken(userId: string): Promise<void> {
        await this.store.deleteToken(userId);
        await this.cache.invalidate(`token:${userId}`);
    }

    public async invalidateToken(userId: string): Promise<void> {
        await this.cache.invalidate(`token:${userId}`);
    }
}
