using System.Globalization;
using System.Net.Http;
using System.Text.Json.Nodes;

namespace TrayDeck.Core.Telemetry;

/// <summary>
/// Optional weather (opt-in): current conditions from Open-Meteo (free, no API key, no account). Only the coordinates the
/// user chose in Studio — rounded to 0.01° (~1 km) — are sent, every 15 minutes, and only while weather is enabled.
/// Sensors: weather.temp/feels/humidity/wind/code/isDay/max/min. When disabled or offline they report UNAVAILABLE (never 0).
/// Data: Open-Meteo.com (CC BY 4.0) — attribution shown in Studio settings and the weather tile.
/// </summary>
public sealed class WeatherProvider(Func<WeatherConfig> config, HttpClient? http = null) : ISensorProvider
{
    public string Name => "weather";
    public int IntervalMs => 30_000;
    public static readonly TimeSpan Refresh = TimeSpan.FromMinutes(15);
    private readonly HttpClient _http = http ?? new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
    private WeatherNow? _now; private DateTime _fetched = DateTime.MinValue; private string? _error; private WeatherConfig? _lastCfg;
    private double _lastMs;

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>(
    [
        new("weather.temp", Name, "날씨", "현재 기온", "temperature", "°C", AccuracyNote: "Open-Meteo 모델 값 (관측소 실측 아님)"),
        new("weather.feels", Name, "날씨", "체감 온도", "temperature", "°C"),
        new("weather.humidity", Name, "날씨", "습도", "percent", "%"),
        new("weather.wind", Name, "날씨", "풍속", "speed", "km/h"),
        new("weather.code", Name, "날씨", "날씨 코드 (WMO)", "enum", "code"),
        new("weather.isDay", Name, "날씨", "낮/밤", "bool", "bool"),
        new("weather.max", Name, "날씨", "오늘 최고", "temperature", "°C"),
        new("weather.min", Name, "날씨", "오늘 최저", "temperature", "°C"),
    ]);

    public async Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var cfg = config();
        if (!cfg.Enabled || cfg.Lat is null || cfg.Lon is null) { _now = null; _error = "꺼짐 — Studio 설정에서 위치를 지정하세요"; return All(null); }
        if (_lastCfg != cfg) { _fetched = DateTime.MinValue; _lastCfg = cfg; }
        if (DateTime.UtcNow - _fetched > Refresh)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try { _now = Parse(await _http.GetStringAsync(Url(cfg.Lat.Value, cfg.Lon.Value), ct)); _error = null; _fetched = DateTime.UtcNow; }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                _error = "가져오기 실패: " + ex.Message;
                _fetched = DateTime.UtcNow - Refresh + TimeSpan.FromMinutes(2); // retry in 2 min
                if (_now is { } old && DateTime.UtcNow - old.At > TimeSpan.FromHours(2)) _now = null; // too old → unavailable
            }
            _lastMs = sw.Elapsed.TotalMilliseconds;
        }
        return All(_now, cfg.Place);
    }

    private static IReadOnlyList<SensorReading> All(WeatherNow? n, string? place = null)
    {
        SensorReading R(string id, double? v, string? text = null) => n is null ? new(id, null, SensorStatus.UNAVAILABLE) : new(id, v, v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK, text);
        return [R("weather.temp", n?.Temp, place), R("weather.feels", n?.Feels), R("weather.humidity", n?.Humidity), R("weather.wind", n?.Wind),
            R("weather.code", n?.Code, n is null ? null : Describe((int)(n.Code ?? -1))), R("weather.isDay", n?.IsDay), R("weather.max", n?.Max), R("weather.min", n?.Min)];
    }

    public static string Url(double lat, double lon) => string.Create(CultureInfo.InvariantCulture,
        $"https://api.open-meteo.com/v1/forecast?latitude={Math.Round(lat, 2)}&longitude={Math.Round(lon, 2)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto");

    public static WeatherNow Parse(string json)
    {
        var o = JsonNode.Parse(json) as JsonObject ?? throw new FormatException("weather json");
        var c = o["current"] as JsonObject ?? throw new FormatException("no current");
        var d = o["daily"] as JsonObject;
        static double? N(JsonNode? x) => x is JsonValue v && v.TryGetValue<double>(out var r) && double.IsFinite(r) ? r : null;
        return new WeatherNow(N(c["temperature_2m"]), N(c["apparent_temperature"]), N(c["relative_humidity_2m"]), N(c["wind_speed_10m"]), N(c["weather_code"]), N(c["is_day"]),
            N(d?["temperature_2m_max"]?.AsArray().FirstOrDefault()), N(d?["temperature_2m_min"]?.AsArray().FirstOrDefault()), DateTime.UtcNow);
    }

    /// <summary>WMO weather interpretation codes → Korean.</summary>
    public static string Describe(int code) => code switch
    {
        0 => "맑음", 1 => "대체로 맑음", 2 => "구름 조금", 3 => "흐림", 45 or 48 => "안개",
        51 or 53 or 55 => "이슬비", 56 or 57 => "어는 이슬비", 61 => "약한 비", 63 => "비", 65 => "강한 비", 66 or 67 => "어는 비",
        71 => "약한 눈", 73 => "눈", 75 => "강한 눈", 77 => "싸락눈", 80 or 81 => "소나기", 82 => "강한 소나기", 85 or 86 => "눈 소나기",
        95 => "뇌우", 96 or 99 => "우박 동반 뇌우", _ => "알 수 없음"
    };

    /// <summary>Place search (Open-Meteo geocoding, free). Returns name/admin/country/lat/lon.</summary>
    public async Task<JsonArray> GeocodeAsync(string query, CancellationToken ct)
    {
        var url = "https://geocoding-api.open-meteo.com/v1/search?count=6&language=ko&format=json&name=" + Uri.EscapeDataString(query.Trim()[..Math.Min(60, query.Trim().Length)]);
        var o = JsonNode.Parse(await _http.GetStringAsync(url, ct)) as JsonObject;
        var res = new JsonArray();
        foreach (var r in o?["results"]?.AsArray() ?? [])
            res.Add(new JsonObject { ["name"] = r?["name"]?.ToString(), ["admin"] = r?["admin1"]?.ToString(), ["country"] = r?["country"]?.ToString(), ["lat"] = r?["latitude"]?.GetValue<double>(), ["lon"] = r?["longitude"]?.GetValue<double>() });
        return res;
    }

    public void ForceRefresh() => _fetched = DateTime.MinValue;
    public ProviderHealth Health() => new(Name, _error is null || !(_lastCfg?.Enabled ?? false), _error ?? (_now is null ? "대기" : $"{_now.At.ToLocalTime():HH:mm} 갱신 · Open-Meteo"), 8, _lastMs);
    public ValueTask DisposeAsync() { _http.Dispose(); return ValueTask.CompletedTask; }
}

public sealed record WeatherConfig(bool Enabled, double? Lat, double? Lon, string? Place);
public sealed record WeatherNow(double? Temp, double? Feels, double? Humidity, double? Wind, double? Code, double? IsDay, double? Max, double? Min, DateTime At);
