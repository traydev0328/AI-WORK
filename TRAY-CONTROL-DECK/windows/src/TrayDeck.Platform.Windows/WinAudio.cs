using System.Diagnostics;
using System.Numerics;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;

namespace TrayDeck.Platform.Windows;

/// <summary>Windows Core Audio: default endpoint volume/mute, capture mute, per-process audio sessions.</summary>
public sealed class WinAudio : IAudioController
{
    private static MMDevice? Default(DataFlow flow, Role role)
    {
        try { using var e = new MMDeviceEnumerator(); return e.HasDefaultAudioEndpoint(flow, role) ? e.GetDefaultAudioEndpoint(flow, role) : null; }
        catch { return null; }
    }

    public (double volume, bool muted)? GetMaster()
    {
        using var d = Default(DataFlow.Render, Role.Multimedia);
        return d is null ? null : (d.AudioEndpointVolume.MasterVolumeLevelScalar, d.AudioEndpointVolume.Mute);
    }

    public OpResult SetMaster(double v)
    {
        using var d = Default(DataFlow.Render, Role.Multimedia);
        if (d is null) return OpResult.Fail(ErrorCodes.TargetNotFound, "기본 출력 장치가 없습니다");
        d.AudioEndpointVolume.MasterVolumeLevelScalar = (float)Math.Clamp(v, 0, 1);
        if (v > 0 && d.AudioEndpointVolume.Mute) d.AudioEndpointVolume.Mute = false;
        return OpResult.Success;
    }

    public OpResult SetMasterMute(bool? mute)
    {
        using var d = Default(DataFlow.Render, Role.Multimedia);
        if (d is null) return OpResult.Fail(ErrorCodes.TargetNotFound, "기본 출력 장치가 없습니다");
        d.AudioEndpointVolume.Mute = mute ?? !d.AudioEndpointVolume.Mute;
        return OpResult.Success;
    }

    public (double volume, bool muted)? GetMic()
    {
        using var d = Default(DataFlow.Capture, Role.Communications) ?? Default(DataFlow.Capture, Role.Multimedia);
        return d is null ? null : (d.AudioEndpointVolume.MasterVolumeLevelScalar, d.AudioEndpointVolume.Mute);
    }

    public OpResult SetMicMute(bool? mute)
    {
        using var d = Default(DataFlow.Capture, Role.Communications) ?? Default(DataFlow.Capture, Role.Multimedia);
        if (d is null) return OpResult.Fail(ErrorCodes.TargetNotFound, "마이크가 없습니다");
        d.AudioEndpointVolume.Mute = mute ?? !d.AudioEndpointVolume.Mute;
        return OpResult.Success;
    }

    private static IEnumerable<(AudioSessionControl s, string proc, int pid)> SessionsRaw(MMDevice d)
    {
        d.AudioSessionManager.RefreshSessions();
        var col = d.AudioSessionManager.Sessions;
        for (int i = 0; i < col.Count; i++)
        {
            var s = col[i];
            int pid = (int)s.GetProcessID;
            string name;
            if (s.IsSystemSoundsSession) name = "SystemSounds";
            else { try { using var p = Process.GetProcessById(pid); name = p.ProcessName; } catch { continue; } }
            yield return (s, name, pid);
        }
    }

    public IReadOnlyList<AudioSessionInfo> Sessions()
    {
        using var d = Default(DataFlow.Render, Role.Multimedia);
        if (d is null) return [];
        return SessionsRaw(d).Select(x => new AudioSessionInfo(x.proc, x.pid, string.IsNullOrEmpty(x.s.DisplayName) ? x.proc : x.s.DisplayName, x.s.SimpleAudioVolume.Volume, x.s.SimpleAudioVolume.Mute)).ToList();
    }

    public OpResult SetAppVolume(string process, double v) => ForApp(process, s => s.SimpleAudioVolume.Volume = (float)Math.Clamp(v, 0, 1));
    public OpResult SetAppMute(string process, bool? mute) => ForApp(process, s => s.SimpleAudioVolume.Mute = mute ?? !s.SimpleAudioVolume.Mute);

    private static OpResult ForApp(string process, Action<AudioSessionControl> f)
    {
        using var d = Default(DataFlow.Render, Role.Multimedia);
        if (d is null) return OpResult.Fail(ErrorCodes.TargetNotFound, "기본 출력 장치가 없습니다");
        var name = Path.GetFileNameWithoutExtension(process);
        int n = 0;
        foreach (var (s, proc, _) in SessionsRaw(d)) if (proc.Equals(name, StringComparison.OrdinalIgnoreCase)) { f(s); n++; }
        return n > 0 ? OpResult.Success : OpResult.Fail(ErrorCodes.TargetNotFound, $"'{name}'의 오디오 세션이 없습니다 (소리를 재생 중이어야 표시됩니다)");
    }

    public IReadOnlyList<AudioDeviceInfo> Devices()
    {
        try
        {
            using var e = new MMDeviceEnumerator();
            var defR = e.HasDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia) ? e.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID : null;
            var defC = e.HasDefaultAudioEndpoint(DataFlow.Capture, Role.Communications) ? e.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Communications).ID : null;
            return e.EnumerateAudioEndPoints(DataFlow.All, DeviceState.Active).Select(d => new AudioDeviceInfo(d.ID, d.FriendlyName, d.ID == defR || d.ID == defC, d.DataFlow.ToString())).ToList();
        }
        catch { return []; }
    }

    /// <summary>No public API switches the default endpoint; open the official settings page instead (spec §17.3).</summary>
    public OpResult OpenDeviceSettings()
    {
        try { using var _ = Process.Start(new ProcessStartInfo("ms-settings:sound") { UseShellExecute = true }); return OpResult.Success; }
        catch (Exception ex) { return OpResult.Fail(ErrorCodes.ActionFailed, ex.Message); }
    }
}

/// <summary>
/// WASAPI loopback → FFT band levels (0..1). Only band summaries leave this class; audio is never stored.
/// Runs only after explicit user consent (Studio setting) and only while a tablet shows a visualizer.
/// </summary>
public sealed class WasapiSpectrum : IAudioSpectrumSource
{
    private WasapiLoopbackCapture? _cap;
    private Action<float[]?>? _cb;
    private const int N = 2048;
    private readonly float[] _ring = new float[N];
    private int _pos, _sinceFft;
    private float[] _smooth = [];
    private int _bands;
    private long _lastAudible = Environment.TickCount64, _lastData = Environment.TickCount64;
    private System.Threading.Timer? _silenceTimer;
    private int _sampleRate = 48000;
    public bool Running => _cap != null;

    public bool Start(int bands, Action<float[]?> onFrame)
    {
        Stop();
        try
        {
            _bands = bands; _smooth = new float[bands]; _cb = onFrame;
            _cap = new WasapiLoopbackCapture();
            _sampleRate = _cap.WaveFormat.SampleRate;
            _cap.DataAvailable += OnData;
            _cap.RecordingStopped += (_, _) => { };
            _cap.StartRecording();
            _silenceTimer = new System.Threading.Timer(_ =>
            {
                if (Environment.TickCount64 - Math.Max(_lastAudible, 0) > 400 || Environment.TickCount64 - _lastData > 400) _cb?.Invoke(null);
            }, null, 250, 250);
            return true;
        }
        catch { Stop(); return false; }
    }

    private void OnData(object? s, WaveInEventArgs e)
    {
        _lastData = Environment.TickCount64;
        var wf = _cap!.WaveFormat;
        int ch = wf.Channels;
        bool isFloat = wf.Encoding == WaveFormatEncoding.IeeeFloat || (wf.Encoding == WaveFormatEncoding.Extensible && wf.BitsPerSample == 32);
        int bps = wf.BitsPerSample / 8;
        int frames = e.BytesRecorded / (bps * ch);
        double sumSq = 0;
        for (int i = 0; i < frames; i++)
        {
            float m = 0;
            for (int c = 0; c < ch; c++)
            {
                int off = (i * ch + c) * bps;
                m += isFloat ? BitConverter.ToSingle(e.Buffer, off) : bps == 2 ? BitConverter.ToInt16(e.Buffer, off) / 32768f : 0;
            }
            m /= ch;
            sumSq += m * m;
            _ring[_pos] = m; _pos = (_pos + 1) % N;
            if (++_sinceFft >= N / 2) { _sinceFft = 0; Analyze(); }
        }
        if (frames > 0 && Math.Sqrt(sumSq / frames) > 1e-4) _lastAudible = Environment.TickCount64;
    }

    private void Analyze()
    {
        if (Environment.TickCount64 - _lastAudible > 400) return; // silence: timer reports null, no fake bars
        var buf = new Complex[N];
        for (int i = 0; i < N; i++)
        {
            double w = 0.5 * (1 - Math.Cos(2 * Math.PI * i / (N - 1))); // Hann
            buf[i] = new Complex(_ring[(_pos + i) % N] * w, 0);
        }
        Fft(buf);
        var res = new float[_bands];
        double fMin = 40, fMax = Math.Min(16000, _sampleRate / 2.0);
        for (int b = 0; b < _bands; b++)
        {
            double f0 = fMin * Math.Pow(fMax / fMin, b / (double)_bands), f1 = fMin * Math.Pow(fMax / fMin, (b + 1) / (double)_bands);
            int i0 = Math.Max(1, (int)(f0 * N / _sampleRate)), i1 = Math.Max(i0 + 1, (int)(f1 * N / _sampleRate));
            double mag = 0;
            for (int i = i0; i < i1 && i < N / 2; i++) mag = Math.Max(mag, buf[i].Magnitude);
            double db = 20 * Math.Log10(mag / (N / 4.0) + 1e-9);
            float v = (float)Math.Clamp((db + 70) / 60, 0, 1);
            _smooth[b] = v > _smooth[b] ? v : _smooth[b] * 0.82f + v * 0.18f;
            res[b] = _smooth[b];
        }
        _cb?.Invoke(res);
    }

    private static void Fft(Complex[] a)
    {
        int n = a.Length;
        for (int i = 1, j = 0; i < n; i++)
        {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) (a[i], a[j]) = (a[j], a[i]);
        }
        for (int len = 2; len <= n; len <<= 1)
        {
            double ang = -2 * Math.PI / len;
            var wl = new Complex(Math.Cos(ang), Math.Sin(ang));
            for (int i = 0; i < n; i += len)
            {
                var w = Complex.One;
                for (int j = 0; j < len / 2; j++)
                {
                    var u = a[i + j]; var v = a[i + j + len / 2] * w;
                    a[i + j] = u + v; a[i + j + len / 2] = u - v; w *= wl;
                }
            }
        }
    }

    public void Stop()
    {
        _silenceTimer?.Dispose(); _silenceTimer = null;
        try { _cap?.StopRecording(); } catch { }
        _cap?.Dispose(); _cap = null;
    }
}
