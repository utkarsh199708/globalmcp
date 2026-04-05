import sqlite3 from 'sqlite3';
import { open, Database } from 'sqlite';
import * as crypto from 'crypto';

export interface CacheEntry {
    id: string;
    data: string;
    expires_at: number;
}

export class LocalCache {
    private db: Database | null = null;
    private readonly dbPath: string;

    constructor(dbPath: string) {
        this.dbPath = dbPath;
    }

    public async init(): Promise<void> {
        this.db = await open({
            filename: this.dbPath,
            driver: sqlite3.Database
        });

        await this.db.exec(`
            CREATE TABLE IF NOT EXISTS api_cache (
                id TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            )
        `);
    }

    private generateId(key: string): string {
        return crypto.createHash('sha256').update(key).digest('hex');
    }

    public async get(key: string): Promise<any | null> {
        if (!this.db) throw new Error('Cache not initialized');
        
        const id = this.generateId(key);
        const row = await this.db.get('SELECT data, expires_at FROM api_cache WHERE id = ?', id);
        
        if (!row) return null;

        if (Date.now() > row.expires_at) {
            // Optional: Serve stale cache in case of downstream failure (Graceful Degradation)
            // But let's return null here for standard use.
            return null; 
        }

        return JSON.parse(row.data);
    }

    /**
     * Get stale data from cache. Useful for Graceful Degradation.
     */
    public async getStale(key: string): Promise<any | null> {
        if (!this.db) throw new Error('Cache not initialized');
        const id = this.generateId(key);
        const row = await this.db.get('SELECT data FROM api_cache WHERE id = ?', id);
        return row ? JSON.parse(row.data) : null;
    }

    public async set(key: string, data: any, ttlSeconds: number): Promise<void> {
        if (!this.db) throw new Error('Cache not initialized');
        
        const id = this.generateId(key);
        const expiresAt = Date.now() + (ttlSeconds * 1000);
        
        await this.db.run(
            'INSERT OR REPLACE INTO api_cache (id, data, expires_at) VALUES (?, ?, ?)',
            id,
            JSON.stringify(data),
            expiresAt
        );
    }

    public async clearExpired(): Promise<void> {
        if (!this.db) throw new Error('Cache not initialized');
        await this.db.run('DELETE FROM api_cache WHERE expires_at < ?', Date.now());
    }
}
