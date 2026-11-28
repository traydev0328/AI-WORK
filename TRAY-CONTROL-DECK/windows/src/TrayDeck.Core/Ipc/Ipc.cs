using System.IO.Pipes;
using System.Text;
using System.Text.Json.Nodes;

namespace TrayDeck.Core.Ipc;

/// <summary>
/// Studio ↔ Engine local IPC: JSON lines over a named pipe. Request {id, method, params} → {id, result | error}.
/// Engine pushes {event, body}. On Windows the pipe is created with a current-user-only ACL (see Platform.Windows).
/// </summary>
public sealed class IpcServer : IAsyncDisposable
{
    public delegate Task<JsonNode?> Handler(JsonObject p);
    private readonly Dictionary<string, Handler> _methods = new(StringComparer.Ordinal);
    private readonly string _pipeName;
    private readonly Func<string, NamedPipeServerStream>? _factory;
    private readonly CancellationTokenSource _cts = new();
    private readonly List<Conn> _conns = [];
    private Task? _accept;
    private readonly Action<string, string>? _log;

    private sealed class Conn(NamedPipeServerStream s)
    {
        public readonly NamedPipeServerStream Stream = s;
        public readonly SemaphoreSlim WriteLock = new(1, 1);
    }

    public IpcServer(string pipeName, Func<string, NamedPipeServerStream>? secureFactory = null, Action<string, string>? log = null)
    {
        _pipeName = pipeName; _factory = secureFactory; _log = log;
    }

    public void Register(string method, Handler h) => _methods[method] = h;
    public void Register(string method, Func<JsonObject, JsonNode?> h) => _methods[method] = p => Task.FromResult(h(p));
    public IEnumerable<string> Methods => _methods.Keys;

    public void Start() => _accept = Task.Run(AcceptLoop);

    private async Task AcceptLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            NamedPipeServerStream? s = null;
            try
            {
                s = _factory?.Invoke(_pipeName) ?? new NamedPipeServerStream(_pipeName, PipeDirection.InOut, 8, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await s.WaitForConnectionAsync(_cts.Token);
                var c = new Conn(s);
                lock (_conns) _conns.Add(c);
                _ = Task.Run(() => Serve(c));
            }
            catch (OperationCanceledException) { s?.Dispose(); break; }
            catch (Exception ex) { s?.Dispose(); _log?.Invoke("IPC_ACCEPT_FAILED", ex.Message); await Task.Delay(500); }
        }
    }

    private async Task Serve(Conn c)
    {
        try
        {
            using var reader = new StreamReader(c.Stream, Encoding.UTF8, false, 65536, leaveOpen: true);
            while (!_cts.IsCancellationRequested && c.Stream.IsConnected)
            {
                var line = await reader.ReadLineAsync(_cts.Token);
                if (line is null) break;
                if (line.Length > 64 << 20) break;
                _ = Task.Run(() => Dispatch(c, line));
            }
        }
        catch { }
        finally
        {
            lock (_conns) _conns.Remove(c);
            try { c.Stream.Dispose(); } catch { }
        }
    }

    private async Task Dispatch(Conn c, string line)
    {
        JsonObject resp;
        JsonNode? id = null;
        try
        {
            var req = JsonNode.Parse(line) as JsonObject ?? throw new InvalidDataException("bad request");
            id = req["id"]?.DeepClone();
            var method = req["method"]?.ToString() ?? "";
            if (!_methods.TryGetValue(method, out var h)) throw new InvalidOperationException("unknown method " + method);
            var result = await h(req["params"] as JsonObject ?? new JsonObject());
            resp = new JsonObject { ["id"] = id, ["result"] = result };
        }
        catch (Exception ex)
        {
            resp = new JsonObject { ["id"] = id, ["error"] = ex.Message };
        }
        await Write(c, resp.ToJsonString());
    }

    private static async Task Write(Conn c, string text)
    {
        await c.WriteLock.WaitAsync();
        try
        {
            var bytes = Encoding.UTF8.GetBytes(text + "\n");
            await c.Stream.WriteAsync(bytes);
            await c.Stream.FlushAsync();
        }
        catch { }
        finally { c.WriteLock.Release(); }
    }

    public void Push(string ev, JsonObject body)
    {
        var text = new JsonObject { ["event"] = ev, ["body"] = body.DeepClone() }.ToJsonString();
        List<Conn> conns;
        lock (_conns) conns = [.. _conns];
        foreach (var c in conns) _ = Write(c, text);
    }

    public int ClientCount { get { lock (_conns) return _conns.Count; } }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        lock (_conns) foreach (var c in _conns) try { c.Stream.Dispose(); } catch { }
        if (_accept != null) try { await _accept.WaitAsync(TimeSpan.FromSeconds(2)); } catch { }
    }
}

public sealed class IpcClient : IAsyncDisposable
{
    private readonly NamedPipeClientStream _pipe;
    private readonly Dictionary<string, TaskCompletionSource<JsonNode?>> _pending = [];
    private readonly SemaphoreSlim _write = new(1, 1);
    private long _id;
    private Task? _read;
    public event Action<string, JsonObject>? Event;
    public event Action? Disconnected;
    public bool Connected => _pipe.IsConnected;

    public IpcClient(string pipeName) => _pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

    public async Task ConnectAsync(int timeoutMs)
    {
        await _pipe.ConnectAsync(timeoutMs);
        _read = Task.Run(ReadLoop);
    }

    private async Task ReadLoop()
    {
        try
        {
            using var r = new StreamReader(_pipe, Encoding.UTF8, false, 65536, leaveOpen: true);
            while (await r.ReadLineAsync() is { } line)
            {
                var o = JsonNode.Parse(line) as JsonObject;
                if (o is null) continue;
                if (o["event"] is { } ev) { Event?.Invoke(ev.ToString(), o["body"] as JsonObject ?? new JsonObject()); continue; }
                var id = o["id"]?.ToString() ?? "";
                TaskCompletionSource<JsonNode?>? t;
                lock (_pending) { _pending.Remove(id, out t); }
                if (t is null) continue;
                if (o["error"] is { } err) t.TrySetException(new InvalidOperationException(err.ToString()));
                else t.TrySetResult(o["result"]?.DeepClone());
            }
        }
        catch { }
        lock (_pending) { foreach (var t in _pending.Values) t.TrySetException(new IOException("엔진 연결이 끊어졌습니다")); _pending.Clear(); }
        Disconnected?.Invoke();
    }

    public async Task<JsonNode?> CallAsync(string method, JsonObject? p = null, int timeoutMs = 30_000)
    {
        var id = Interlocked.Increment(ref _id).ToString();
        var tcs = new TaskCompletionSource<JsonNode?>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_pending) _pending[id] = tcs;
        var bytes = Encoding.UTF8.GetBytes(new JsonObject { ["id"] = id, ["method"] = method, ["params"] = p ?? new JsonObject() }.ToJsonString() + "\n");
        await _write.WaitAsync();
        try { await _pipe.WriteAsync(bytes); await _pipe.FlushAsync(); }
        finally { _write.Release(); }
        return await tcs.Task.WaitAsync(TimeSpan.FromMilliseconds(timeoutMs));
    }

    public async ValueTask DisposeAsync()
    {
        await _pipe.DisposeAsync();
        if (_read != null) try { await _read.WaitAsync(TimeSpan.FromSeconds(1)); } catch { }
    }
}
