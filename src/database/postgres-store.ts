import { Pool, PoolClient } from 'pg';

export class PostgresStore {
    public pool: Pool;

    constructor(connectionString: string) {
        this.pool = new Pool({
            connectionString,
            max: 100, // Maximum pool size
            min: 10,  // Minimum pool size
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000,
            statement_timeout: 10000
        });

        this.pool.on('error', (err) => {
            console.error('Unexpected error on idle client', err);
        });

        this.pool.on('connect', () => {
            console.log('PostgreSQL pool connected');
        });
    }

    async init(): Promise<void> {
        // Create tables if they don't exist
        const client = await this.pool.connect();
        try {
            await client.query(`
                CREATE TABLE IF NOT EXISTS user_tokens (
                    user_id VARCHAR(255) PRIMARY KEY,
                    encrypted_token TEXT NOT NULL,
                    iv VARCHAR(64) NOT NULL,
                    created_at TIMESTAMP DEFAULT NOW(),
                    updated_at TIMESTAMP DEFAULT NOW()
                );
            `);

            await client.query(`
                CREATE INDEX IF NOT EXISTS idx_user_tokens_updated_at 
                ON user_tokens(updated_at);
            `);

            await client.query(`
                CREATE TABLE IF NOT EXISTS api_metrics (
                    id SERIAL PRIMARY KEY,
                    user_id VARCHAR(255) NOT NULL,
                    endpoint VARCHAR(255) NOT NULL,
                    duration_ms INTEGER NOT NULL,
                    status_code INTEGER,
                    error_message TEXT,
                    created_at TIMESTAMP DEFAULT NOW()
                );
            `);

            await client.query(`
                CREATE INDEX IF NOT EXISTS idx_api_metrics_user_id 
                ON api_metrics(user_id);
            `);

            await client.query(`
                CREATE INDEX IF NOT EXISTS idx_api_metrics_created_at 
                ON api_metrics(created_at);
            `);

            console.log('PostgreSQL tables initialized');
        } finally {
            client.release();
        }
    }

    async saveToken(userId: string, encryptedToken: string, iv: string): Promise<void> {
        const query = `
            INSERT INTO user_tokens (user_id, encrypted_token, iv, updated_at)
            VALUES ($1, $2, $3, NOW())
            ON CONFLICT (user_id) 
            DO UPDATE SET 
                encrypted_token = $2, 
                iv = $3, 
                updated_at = NOW()
        `;
        await this.pool.query(query, [userId, encryptedToken, iv]);
    }

    async getToken(userId: string): Promise<{ token: string; iv: string } | null> {
        const result = await this.pool.query(
            'SELECT encrypted_token, iv FROM user_tokens WHERE user_id = $1',
            [userId]
        );
        return result.rows[0] ? {
            token: result.rows[0].encrypted_token,
            iv: result.rows[0].iv
        } : null;
    }

    async deleteToken(userId: string): Promise<void> {
        await this.pool.query('DELETE FROM user_tokens WHERE user_id = $1', [userId]);
    }

    async recordMetric(
        userId: string,
        endpoint: string,
        durationMs: number,
        statusCode: number,
        errorMessage?: string
    ): Promise<void> {
        const query = `
            INSERT INTO api_metrics (user_id, endpoint, duration_ms, status_code, error_message)
            VALUES ($1, $2, $3, $4, $5)
        `;
        await this.pool.query(query, [userId, endpoint, durationMs, statusCode, errorMessage || null]);
    }

    async healthCheck(): Promise<boolean> {
        try {
            await this.pool.query('SELECT 1');
            return true;
        } catch {
            return false;
        }
    }

    async disconnect(): Promise<void> {
        await this.pool.end();
    }
}
