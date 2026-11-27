using Windows.Media.Control;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;

namespace TrayDeck.Platform.Windows;

/// <summary>Global System Media Transport Controls (spec §08.1). Commands are gated by the session's reported capabilities.</summary>
public sealed class WinMedia : IMediaController, IDisposable
{
    private GlobalSystemMediaTransportControlsSessionManager? _mgr;
    private readonly SemaphoreSlim _init = new(1, 1);
    private string? _thumbKey; private byte[]? _thumb;

    private async Task<GlobalSystemMediaTransportControlsSessionManager?> Mgr()
    {
        if (_mgr != null) return _mgr;
        await _init.WaitAsync();
        try { return _mgr ??= await GlobalSystemMediaTransportControlsSessionManager.RequestAsync(); }
        catch { return null; }
        finally { _init.Release(); }
    }

    private async Task<MediaSessionState?> Describe(GlobalSystemMediaTransportControlsSession s)
    {
        var pb = s.GetPlaybackInfo();
        var tl = s.GetTimelineProperties();
        GlobalSystemMediaTransportControlsSessionMediaProperties? props = null;
        try { props = await s.TryGetMediaPropertiesAsync(); } catch { }
        var key = $"{s.SourceAppUserModelId}|{props?.Title}|{props?.Artist}";
        if (key != _thumbKey)
        {
            _thumbKey = key; _thumb = null;
            if (props?.Thumbnail is { } tref)
                try
                {
                    using var stream = await tref.OpenReadAsync();
                    if (stream.Size is > 0 and < 2_000_000)
                    {
                        using var ns = stream.AsStreamForRead();
                        using var ms = new MemoryStream(); await ns.CopyToAsync(ms); _thumb = ms.ToArray();
                    }
                }
                catch { }
        }
        var c = pb.Controls;
        double? dur = tl.EndTime > tl.StartTime ? (tl.EndTime - tl.StartTime).TotalSeconds : null;
        double? pos = dur is null ? null : (tl.Position - tl.StartTime).TotalSeconds;
        return new MediaSessionState(s.SourceAppUserModelId, s.SourceAppUserModelId, props?.Title, props?.Artist, props?.AlbumTitle, pb.PlaybackStatus.ToString(),
            pos, dur, tl.LastUpdatedTime.UtcDateTime, pb.PlaybackRate, c.IsPlayEnabled, c.IsPauseEnabled, c.IsNextEnabled, c.IsPreviousEnabled, c.IsPlaybackPositionEnabled, _thumb);
    }

    public async Task<MediaSessionState?> GetCurrentAsync()
    {
        var m = await Mgr();
        var s = m?.GetCurrentSession();
        return s is null ? null : await Describe(s);
    }

    public async Task<IReadOnlyList<MediaSessionState>> GetSessionsAsync()
    {
        var m = await Mgr();
        if (m is null) return [];
        var list = new List<MediaSessionState>();
        foreach (var s in m.GetSessions()) if (await Describe(s) is { } d) list.Add(d with { Thumbnail = null });
        return list;
    }

    public async Task<OpResult> CommandAsync(string command, double? arg = null)
    {
        var m = await Mgr();
        if (m is null) return OpResult.Unsupported("미디어 세션 API를 사용할 수 없습니다");
        var s = m.GetCurrentSession();
        if (s is null) return OpResult.Fail(ErrorCodes.TargetNotFound, "제어할 수 있는 재생 중 미디어가 없습니다 (앱이 Windows 미디어 컨트롤을 지원해야 합니다)");
        var c = s.GetPlaybackInfo().Controls;
        bool ok;
        switch (command)
        {
            case "toggle": if (!c.IsPlayPauseToggleEnabled && !c.IsPlayEnabled && !c.IsPauseEnabled) return Unsup("재생/일시정지"); ok = await s.TryTogglePlayPauseAsync(); break;
            case "play": if (!c.IsPlayEnabled) return Unsup("재생"); ok = await s.TryPlayAsync(); break;
            case "pause": if (!c.IsPauseEnabled) return Unsup("일시정지"); ok = await s.TryPauseAsync(); break;
            case "stop": if (!c.IsStopEnabled) return Unsup("정지"); ok = await s.TryStopAsync(); break;
            case "next": if (!c.IsNextEnabled) return Unsup("다음 트랙"); ok = await s.TrySkipNextAsync(); break;
            case "previous": if (!c.IsPreviousEnabled) return Unsup("이전 트랙"); ok = await s.TrySkipPreviousAsync(); break;
            case "seekBy":
            case "seekTo":
            {
                if (!c.IsPlaybackPositionEnabled) return Unsup("위치 이동");
                var tl = s.GetTimelineProperties();
                var target = command == "seekTo" ? tl.StartTime + TimeSpan.FromSeconds(arg ?? 0) : tl.Position + TimeSpan.FromSeconds(arg ?? 0);
                if (target < tl.StartTime) target = tl.StartTime;
                if (tl.EndTime > tl.StartTime && target > tl.EndTime) target = tl.EndTime;
                ok = await s.TryChangePlaybackPositionAsync(target.Ticks);
                break;
            }
            case "rate":
                if (!c.IsPlaybackRateEnabled) return Unsup("재생 속도");
                ok = await s.TryChangePlaybackRateAsync(arg ?? 1.0);
                break;
            default: return OpResult.Unsupported(command);
        }
        return ok ? OpResult.Success : OpResult.Fail(ErrorCodes.ActionFailed, $"'{s.SourceAppUserModelId}'가 명령을 거부했습니다");
        OpResult Unsup(string what) => OpResult.Unsupported($"현재 앱({s.SourceAppUserModelId})이 '{what}' 기능을 제공하지 않습니다");
    }

    public void Dispose() { _mgr = null; }
}
