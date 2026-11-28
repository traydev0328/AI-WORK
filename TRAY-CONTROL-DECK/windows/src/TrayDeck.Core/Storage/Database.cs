using Microsoft.Data.Sqlite;

namespace TrayDeck.Core.Storage;

/// <summary>SQLite store (WAL). Single writer connection guarded by a lock; schema migrations are versioned.</summary>
public sealed class Database : IDisposable
{
    public const int SchemaVersion = 1;
    private readonly SqliteConnection _conn;
    private readonly object _lock = new();
    public string Path { get; }

    public Database(string path)
    {
        Path = path;
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(path))!);
        _conn = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false }.ToString());
        _conn.Open();
        Exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
        Migrate();
    }

    public string IntegrityCheck() => Scalar<string>("PRAGMA integrity_check") ?? "unknown";

    private void Migrate()
    {
        Exec("CREATE TABLE IF NOT EXISTS schema_info (version INTEGER NOT NULL)");
        var v = Scalar<long?>("SELECT MAX(version) FROM schema_info") ?? 0;
        if (v < 1)
        {
            InTransaction(() =>
            {
                Exec("""
                CREATE TABLE settings (key TEXT PRIMARY KEY, typed_value TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE profiles (profile_id TEXT PRIMARY KEY, name TEXT NOT NULL, draft_json TEXT NOT NULL, active_revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
                CREATE TABLE revisions (profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE, revision INTEGER NOT NULL,
                    schema_version INTEGER NOT NULL, snapshot_json TEXT NOT NULL, snapshot_hash TEXT NOT NULL, created_at TEXT NOT NULL, note TEXT,
                    PRIMARY KEY (profile_id, revision));
                CREATE TABLE assets (hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, storage_path TEXT NOT NULL,
                    original_name TEXT, metadata TEXT, tags TEXT, favorite INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
                CREATE TABLE app_catalog (app_id TEXT PRIMARY KEY, name TEXT NOT NULL, launch_type TEXT NOT NULL, launch_target TEXT NOT NULL,
                    icon_hash TEXT, source TEXT, installed INTEGER NOT NULL, last_seen TEXT NOT NULL);
                CREATE TABLE devices (device_id TEXT PRIMARY KEY, friendly_name TEXT NOT NULL, model TEXT, credential_hash TEXT NOT NULL,
                    paired_at TEXT NOT NULL, revoked_at TEXT, last_seen TEXT, last_address TEXT);
                CREATE TABLE command_ledger (device_id TEXT NOT NULL, request_id TEXT NOT NULL, payload_digest TEXT NOT NULL, tile_id TEXT,
                    action_type TEXT, state TEXT NOT NULL, result_json TEXT, ts TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (device_id, request_id));
                CREATE INDEX ix_ledger_state ON command_ledger(state);
                CREATE TABLE execution_steps (execution_id TEXT NOT NULL, step_id TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT, ended_at TEXT, safe_log TEXT);
                CREATE INDEX ix_exec ON execution_steps(execution_id);
                CREATE TABLE telemetry_raw (sensor_id TEXT NOT NULL, ts INTEGER NOT NULL, value REAL, status TEXT NOT NULL);
                CREATE INDEX ix_raw ON telemetry_raw(sensor_id, ts);
                CREATE TABLE telemetry_aggregate (sensor_id TEXT NOT NULL, bucket_start INTEGER NOT NULL, min REAL, max REAL, avg REAL, count INTEGER NOT NULL,
                    PRIMARY KEY (sensor_id, bucket_start));
                CREATE TABLE backups (backup_id TEXT PRIMARY KEY, revision INTEGER, file_path TEXT NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL,
                    kind TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL);
                CREATE TABLE audit_events (event_id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, event_code TEXT NOT NULL,
                    severity TEXT NOT NULL, safe_details TEXT, ts TEXT NOT NULL);
                CREATE INDEX ix_audit_ts ON audit_events(ts);
                INSERT INTO schema_info(version) VALUES (1);
                """);
            });
        }
    }

    public void Exec(string sql, params (string, object?)[] args)
    {
        lock (_lock)
        {
            using var cmd = Cmd(sql, args);
            cmd.ExecuteNonQuery();
        }
    }

    public int ExecCount(string sql, params (string, object?)[] args)
    {
        lock (_lock)
        {
            using var cmd = Cmd(sql, args);
            return cmd.ExecuteNonQuery();
        }
    }

    public T? Scalar<T>(string sql, params (string, object?)[] args)
    {
        lock (_lock)
        {
            using var cmd = Cmd(sql, args);
            var r = cmd.ExecuteScalar();
            if (r is null or DBNull) return default;
            var t = Nullable.GetUnderlyingType(typeof(T)) ?? typeof(T);
            return (T)Convert.ChangeType(r, t);
        }
    }

    public List<T> Query<T>(string sql, Func<SqliteDataReader, T> map, params (string, object?)[] args)
    {
        lock (_lock)
        {
            using var cmd = Cmd(sql, args);
            using var rd = cmd.ExecuteReader();
            var list = new List<T>();
            while (rd.Read()) list.Add(map(rd));
            return list;
        }
    }

    public void InTransaction(Action body)
    {
        lock (_lock)
        {
            using var tx = _conn.BeginTransaction();
            _tx = tx;
            try { body(); tx.Commit(); }
            catch { tx.Rollback(); throw; }
            finally { _tx = null; }
        }
    }

    private SqliteTransaction? _tx;

    private SqliteCommand Cmd(string sql, (string, object?)[] args)
    {
        var cmd = _conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.Transaction = _tx;
        foreach (var (k, v) in args) cmd.Parameters.AddWithValue(k, v ?? DBNull.Value);
        return cmd;
    }

    /// <summary>Consistent online backup via SQLite backup API.</summary>
    public void BackupTo(string file)
    {
        lock (_lock)
        {
            if (File.Exists(file)) File.Delete(file);
            using var dest = new SqliteConnection($"Data Source={file};Pooling=False");
            dest.Open();
            _conn.BackupDatabase(dest);
        }
    }

    public static string Now() => DateTime.UtcNow.ToString("O");

    public void Dispose()
    {
        lock (_lock) { _conn.Close(); _conn.Dispose(); }
        SqliteConnection.ClearAllPools();
    }
}
