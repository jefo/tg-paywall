declare module "pg" {
	export interface PoolConfig {
		connectionString?: string;
		max?: number;
		connectionTimeoutMillis?: number;
		statement_timeout?: number;
		ssl?: boolean | { rejectUnauthorized?: boolean };
	}

	export interface QueryResult<R = any> {
		rows: R[];
		rowCount: number | null;
	}

	export interface PoolClient {
		query<R = any>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
		release(err?: Error | boolean): void;
	}

	export class Pool {
		constructor(config?: PoolConfig);
		connect(): Promise<PoolClient>;
		query<R = any>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
		end(): Promise<void>;
	}
}
