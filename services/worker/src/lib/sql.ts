/** Thin, typed wrapper over Durable Object SQLite storage (prepared statements only). */
export type SqlParam = string | number | null | ArrayBuffer | Uint8Array | boolean | undefined;

export class Sql {
  constructor(private readonly storage: DurableObjectStorage) {}

  private norm(params: SqlParam[]): (string | number | null | ArrayBuffer)[] {
    return params.map((p) => {
      if (p === undefined) return null;
      if (typeof p === 'boolean') return p ? 1 : 0;
      if (p instanceof Uint8Array) return p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer;
      return p;
    });
  }
  all<T = Record<string, unknown>>(query: string, ...params: SqlParam[]): T[] {
    return this.storage.sql.exec(query, ...this.norm(params)).toArray() as T[];
  }
  one<T = Record<string, unknown>>(query: string, ...params: SqlParam[]): T | null {
    const rows = this.storage.sql.exec(query, ...this.norm(params)).toArray();
    return (rows[0] as T) ?? null;
  }
  /**
   * Execute a statement and return the number of affected rows.
   * (rowsWritten also counts index writes, so DML is counted via RETURNING instead.)
   */
  run(query: string, ...params: SqlParam[]): number {
    const q = query.trim();
    if (/^(UPDATE|DELETE|INSERT)\b/i.test(q) && !/\bRETURNING\b/i.test(q) && !/\b\w+_fts\b/i.test(q)) return this.storage.sql.exec(`${q} RETURNING 1`, ...this.norm(params)).toArray().length;
    return this.storage.sql.exec(query, ...this.norm(params)).rowsWritten;
  }
  scalar<T = number>(query: string, ...params: SqlParam[]): T {
    const r = this.storage.sql.exec(query, ...this.norm(params)).toArray()[0];
    return (r ? Object.values(r)[0] : null) as T;
  }
  tx<T>(fn: () => T): T {
    return this.storage.transactionSync(fn);
  }
  /** Apply numbered migrations exactly once (schema_version in meta). */
  migrate(migrations: string[]): number {
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    const cur = Number(this.one<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v ?? 0);
    for (let i = cur; i < migrations.length; i++) {
      this.tx(() => {
        for (const stmt of migrations[i].split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) this.storage.sql.exec(stmt);
        this.storage.sql.exec("INSERT INTO meta(k,v) VALUES('schema_version',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", String(i + 1));
      });
    }
    return migrations.length;
  }
  get dbSize(): number {
    return this.storage.sql.databaseSize;
  }
}
