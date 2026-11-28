using System.Text.Json.Nodes;
using System.Windows.Threading;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using Page = TrayDeck.Core.Model.Page;

namespace TrayDeck.Studio;

/// <summary>
/// The draft being edited (spec §10.2): meaningful-unit undo/redo (100), 800 ms debounced atomic draft save,
/// explicit Apply → validated revision. Draft, saved and tablet-applied revisions are tracked separately.
/// </summary>
public sealed class ProfileDoc
{
    public static ProfileDoc I { get; } = new();
    public Profile? P { get; private set; }
    public string? CurrentPageId { get; set; }
    public bool Dirty { get; private set; }
    public bool SavePending { get; private set; }
    public long AppliedRevision { get; private set; }
    public long TabletAckRevision { get; set; }
    public List<ValidationIssue> Issues { get; private set; } = [];
    private readonly LinkedList<string> _undo = new(), _redo = new();
    private readonly DispatcherTimer _save;
    public event Action? Changed;
    public event Action<string>? Status;

    private ProfileDoc()
    {
        _save = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(800) };
        _save.Tick += async (_, _) => { _save.Stop(); await SaveDraft(); };
    }

    public async Task Load()
    {
        P = await App.Engine.Draft();
        var st = await App.Engine.Call("status.get");
        AppliedRevision = st?["revision"]?.GetValue<long>() ?? 0;
        if (P != null && (CurrentPageId is null || P.Pages.All(x => x.PageId != CurrentPageId))) CurrentPageId = P.Pages.OrderBy(x => x.Order).FirstOrDefault()?.PageId;
        _undo.Clear(); _redo.Clear(); Dirty = false;
        Issues = P is null ? [] : ProfileValidator.Validate(P);
        Changed?.Invoke();
    }

    public Page? CurrentPage => P?.Pages.FirstOrDefault(x => x.PageId == CurrentPageId);

    /// <summary>Every edit goes through here so it is undoable and autosaved.</summary>
    public void Mutate(string what, Action<Profile> edit)
    {
        if (P is null) return;
        _undo.AddLast(Json.Serialize(P));
        if (_undo.Count > 100) _undo.RemoveFirst();
        _redo.Clear();
        edit(P);
        Touch(what);
    }

    private void Touch(string what)
    {
        Dirty = true; SavePending = true;
        Issues = ProfileValidator.Validate(P!);
        _save.Stop(); _save.Start();
        Status?.Invoke("편집: " + what);
        Changed?.Invoke();
    }

    public bool CanUndo => _undo.Count > 0;
    public bool CanRedo => _redo.Count > 0;

    public void Undo()
    {
        if (P is null || _undo.Count == 0) return;
        _redo.AddLast(Json.Serialize(P));
        P = Json.Deserialize<Profile>(_undo.Last!.Value); _undo.RemoveLast();
        Touch("실행 취소");
    }

    public void Redo()
    {
        if (P is null || _redo.Count == 0) return;
        _undo.AddLast(Json.Serialize(P));
        P = Json.Deserialize<Profile>(_redo.Last!.Value); _redo.RemoveLast();
        Touch("다시 실행");
    }

    public async Task SaveDraft()
    {
        if (P is null) return;
        try
        {
            await App.Engine.Call("profile.saveDraft", new JsonObject { ["profile"] = Json.ToObject(P) });
            SavePending = false;
            Status?.Invoke($"초안 저장됨 {DateTime.Now:HH:mm:ss}");
            Changed?.Invoke();
        }
        catch (Exception ex) { Status?.Invoke("초안 저장 실패: " + ex.Message); }
    }

    /// <summary>Validates on the engine, commits a new revision and pushes it to tablets. Success is final only after ACK.</summary>
    public async Task<(bool ok, string msg)> Apply()
    {
        if (P is null) return (false, "프로필 없음");
        await SaveDraft();
        var r = await App.Engine.Call("profile.apply", new JsonObject { ["profile"] = Json.ToObject(P), ["note"] = "Studio 적용" });
        bool ok = r?["ok"]?.GetValue<bool>() == true;
        if (ok)
        {
            AppliedRevision = r!["revision"]!.GetValue<long>();
            P.Revision = AppliedRevision;
            Dirty = false;
            Changed?.Invoke();
            return (true, $"r{AppliedRevision} 적용됨 — 태블릿 수신 확인(ACK) 대기 중");
        }
        var issues = r?["issues"]?.AsArray().Select(i => $"• {i?["path"]}: {i?["message"]}").Take(12) ?? [];
        return (false, "검증 실패로 적용하지 않았습니다 (이전 정상 구성 유지):\n" + string.Join("\n", issues));
    }

    /// <summary>First free 1×1 cell on a page, or null.</summary>
    public static (int r, int c)? FreeCell(Page pg)
    {
        for (int r = 0; r < pg.Grid.Rows; r++)
            for (int c = 0; c < pg.Grid.Columns; c++)
                if (!pg.Tiles.Any(t => r >= t.Row && r < t.Row + t.RowSpan && c >= t.Col && c < t.Col + t.ColSpan)) return (r, c);
        return null;
    }

    public static string NewId(string prefix) => prefix + Guid.NewGuid().ToString("N")[..8];

    /// <summary>Adds a tile to the current page (or a new page if full). Returns the tile id.</summary>
    public string AddTile(Tile t, ActionDef? action = null)
    {
        string id = t.TileId;
        Mutate("타일 추가: " + t.Label, p =>
        {
            var pg = p.Pages.FirstOrDefault(x => x.PageId == CurrentPageId) ?? p.Pages[0];
            var cell = FreeCell(pg);
            if (cell is null)
            {
                pg = new Page { PageId = NewId("pg"), Name = "PAGE " + (p.Pages.Count + 1), Order = p.Pages.Max(x => x.Order) + 1 };
                p.Pages.Add(pg);
                CurrentPageId = pg.PageId;
                cell = (0, 0);
            }
            t.Row = cell.Value.r; t.Col = cell.Value.c; t.RowSpan = 1; t.ColSpan = 1;
            if (action != null) { p.Actions.Add(action); t.Bindings["tap"] = new Binding { ActionId = action.ActionId }; }
            pg.Tiles.Add(t);
        });
        return id;
    }
}
