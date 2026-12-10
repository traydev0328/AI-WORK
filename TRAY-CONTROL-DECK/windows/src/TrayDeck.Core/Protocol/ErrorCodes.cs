namespace TrayDeck.Core.Protocol;

public sealed record ErrorInfo(string Code, string MessageKo, string HintKo, bool Retryable);

/// <summary>Spec §18.2 error codes with Korean user text, remedy and retry policy.</summary>
public static class ErrorCodes
{
    public const string AuthRequired = "AUTH_REQUIRED", PairingExpired = "PAIRING_EXPIRED", PairingReused = "PAIRING_REUSED",
        PairingInvalid = "PAIRING_INVALID", PairingDenied = "PAIRING_DENIED",
        DeviceRevoked = "DEVICE_REVOKED", HostKeyChanged = "HOST_KEY_CHANGED", NetworkUnreachable = "NETWORK_UNREACHABLE",
        DiscoveryBlocked = "DISCOVERY_BLOCKED", VersionMismatch = "VERSION_MISMATCH", InvalidMessage = "INVALID_MESSAGE",
        PayloadTooLarge = "PAYLOAD_TOO_LARGE", RateLimited = "RATE_LIMITED", RevisionStale = "REVISION_STALE",
        TileNotFound = "TILE_NOT_FOUND", ActionDisabled = "ACTION_DISABLED", CapabilityUnsupported = "CAPABILITY_UNSUPPORTED",
        PermissionRequired = "PERMISSION_REQUIRED", SessionLocked = "SESSION_LOCKED", TargetNotFound = "TARGET_NOT_FOUND",
        FocusRejected = "FOCUS_REJECTED", UserCancelled = "USER_CANCELLED", ActionTimeout = "ACTION_TIMEOUT",
        UnknownOutcome = "UNKNOWN_OUTCOME", SensorUnavailable = "SENSOR_UNAVAILABLE", AssetHashMismatch = "ASSET_HASH_MISMATCH",
        DiskFull = "DISK_FULL", SyncFailed = "SYNC_FAILED", MediaDecoderUnsupported = "MEDIA_DECODER_UNSUPPORTED",
        WolUnconfirmed = "WOL_UNCONFIRMED", InstallPrerequisiteMissing = "INSTALL_PREREQUISITE_MISSING",
        RequestConflict = "REQUEST_CONFLICT", ConfirmationRequired = "CONFIRMATION_REQUIRED", RemotePaused = "REMOTE_PAUSED",
        ActionFailed = "ACTION_FAILED", Internal = "INTERNAL_ERROR";

    private static readonly Dictionary<string, ErrorInfo> Map = new()
    {
        [AuthRequired] = new(AuthRequired, "인증이 필요합니다.", "앱을 다시 연결하거나 QR로 다시 페어링해 주세요.", true),
        [PairingExpired] = new(PairingExpired, "QR 코드가 만료되었습니다.", "PC Studio에서 새 QR 코드를 만들어 다시 스캔해 주세요.", false),
        [PairingReused] = new(PairingReused, "이미 사용된 QR 코드입니다.", "PC Studio에서 새 QR 코드를 만들어 주세요.", false),
        [PairingInvalid] = new(PairingInvalid, "올바르지 않은 페어링 정보입니다.", "PC에 표시된 최신 QR 코드를 스캔해 주세요.", false),
        [PairingDenied] = new(PairingDenied, "PC에서 연결을 거절했습니다.", "PC에서 승인 버튼을 눌러 주세요.", false),
        [DeviceRevoked] = new(DeviceRevoked, "PC에서 이 기기의 연결이 해제되었습니다.", "다시 사용하려면 QR로 새로 페어링해 주세요.", false),
        [HostKeyChanged] = new(HostKeyChanged, "PC 보안 키가 저장된 값과 다릅니다.", "의도한 변경이 아니라면 연결하지 마세요. 재페어링이 필요합니다.", false),
        [NetworkUnreachable] = new(NetworkUnreachable, "PC에 연결할 수 없습니다.", "같은 Wi-Fi/LAN인지, PC 엔진이 실행 중인지, 방화벽이 개인 네트워크를 허용하는지 확인해 주세요.", true),
        [DiscoveryBlocked] = new(DiscoveryBlocked, "네트워크에서 PC를 찾지 못했습니다.", "공유기 AP 격리/게스트 Wi-Fi 여부를 확인하거나 수동 주소를 사용해 주세요.", true),
        [VersionMismatch] = new(VersionMismatch, "PC와 태블릿 앱의 버전이 호환되지 않습니다.", "두 프로그램을 최신 버전으로 업데이트해 주세요.", false),
        [InvalidMessage] = new(InvalidMessage, "잘못된 요청입니다.", "앱을 업데이트하거나 다시 연결해 주세요.", false),
        [PayloadTooLarge] = new(PayloadTooLarge, "요청 크기가 너무 큽니다.", "", false),
        [RateLimited] = new(RateLimited, "요청이 너무 많습니다.", "잠시 후 다시 시도해 주세요.", true),
        [RevisionStale] = new(RevisionStale, "PC에서 조작대가 변경되었습니다.", "최신 화면을 동기화한 뒤 다시 눌러 주세요.", false),
        [TileNotFound] = new(TileNotFound, "버튼을 찾을 수 없습니다.", "조작대를 다시 동기화해 주세요.", false),
        [ActionDisabled] = new(ActionDisabled, "비활성화된 동작입니다.", "PC Studio에서 동작을 검토하고 활성화해 주세요.", false),
        [CapabilityUnsupported] = new(CapabilityUnsupported, "이 PC/장치에서 지원하지 않는 기능입니다.", "진단 화면에서 지원 범위를 확인해 주세요.", false),
        [PermissionRequired] = new(PermissionRequired, "권한이 필요합니다.", "PC에서 필요한 권한을 허용해 주세요.", false),
        [SessionLocked] = new(SessionLocked, "PC가 잠겨 있어 입력 명령을 실행할 수 없습니다.", "PC 잠금을 해제한 뒤 다시 시도해 주세요.", false),
        [TargetNotFound] = new(TargetNotFound, "대상 프로그램/파일을 찾을 수 없습니다.", "PC Studio에서 경로를 다시 설정해 주세요.", false),
        [FocusRejected] = new(FocusRejected, "Windows가 창 활성화를 거부했습니다.", "작업 표시줄에서 대상 창을 직접 선택해 주세요.", true),
        [UserCancelled] = new(UserCancelled, "사용자가 취소했습니다.", "", false),
        [ActionTimeout] = new(ActionTimeout, "작업 시간이 초과되었습니다.", "대상 프로그램 상태를 확인해 주세요.", false),
        [UnknownOutcome] = new(UnknownOutcome, "실행 결과를 확인할 수 없습니다.", "PC에서 실제 상태를 확인해 주세요. 자동으로 다시 실행하지 않습니다.", false),
        [SensorUnavailable] = new(SensorUnavailable, "센서를 읽을 수 없습니다.", "센서 진단 화면을 확인해 주세요.", false),
        [AssetHashMismatch] = new(AssetHashMismatch, "전송된 파일이 손상되었습니다.", "동기화를 다시 시도합니다.", true),
        [DiskFull] = new(DiskFull, "저장 공간이 부족합니다.", "기기 저장 공간을 확보한 뒤 다시 동기화해 주세요.", true),
        [SyncFailed] = new(SyncFailed, "동기화에 실패했습니다.", "이전 조작대를 유지합니다. 다시 시도해 주세요.", true),
        [MediaDecoderUnsupported] = new(MediaDecoderUnsupported, "이 기기에서 재생할 수 없는 영상 형식입니다.", "H.264/AAC MP4로 변환해 주세요.", false),
        [WolUnconfirmed] = new(WolUnconfirmed, "PC 켜짐을 확인하지 못했습니다.", "BIOS/NIC의 Wake-on-LAN 설정과 같은 LAN 여부를 확인해 주세요.", false),
        [InstallPrerequisiteMissing] = new(InstallPrerequisiteMissing, "필수 구성요소가 없습니다.", "설치 프로그램을 다시 실행해 주세요.", false),
        [RequestConflict] = new(RequestConflict, "동일한 요청 ID가 다른 내용으로 재사용되었습니다.", "", false),
        [ConfirmationRequired] = new(ConfirmationRequired, "확인이 필요한 동작입니다.", "확인 대화상자에서 실행을 승인해 주세요.", false),
        [RemotePaused] = new(RemotePaused, "PC에서 원격 조작이 일시 중지되었습니다.", "PC 트레이 메뉴에서 원격 조작을 다시 켜 주세요.", false),
        [ActionFailed] = new(ActionFailed, "동작 실행에 실패했습니다.", "자세한 내용은 PC 로그를 확인해 주세요.", false),
        [Internal] = new(Internal, "내부 오류가 발생했습니다.", "PC 진단 로그를 확인해 주세요.", false),
    };

    public static ErrorInfo Get(string code) => Map.TryGetValue(code, out var e) ? e : new ErrorInfo(code, code, "", false);
    public static IReadOnlyCollection<ErrorInfo> All => Map.Values;
}
