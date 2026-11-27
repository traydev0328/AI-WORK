// TRAY Control Deck — optional elevated sensor helper (spec §03: privileged sensors isolated behind a narrow IPC).
// Reads LibreHardwareMonitor sensors with admin rights and serves READ-ONLY snapshots over a pipe that only the
// interactive user (SID passed by the installer task) can open. It accepts no commands.
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json.Nodes;
using TrayDeck.Platform.Windows.Sensors;

var ownerSid = args.SkipWhile(a => a != "--owner").Skip(1).FirstOrDefault();
using var mutex = new Mutex(true, @"Global\TrayControlDeck.SensorHelper", out var first);
if (!first) return;
using var sampler = new LhmSampler();
string snapshot = "[]";
var cts = new CancellationTokenSource();
_ = Task.Run(async () =>
{
    while (!cts.IsCancellationRequested)
    {
        try
        {
            var arr = new JsonArray(sampler.Sample().Select(r => (JsonNode)new JsonObject { ["id"] = r.Id, ["hw"] = r.Hardware, ["hwName"] = r.HardwareName, ["type"] = r.Type, ["name"] = r.Name, ["v"] = r.Value }).ToArray());
            Volatile.Write(ref snapshot, arr.ToJsonString());
        }
        catch { }
        await Task.Delay(1500);
    }
});
var sec = new PipeSecurity();
if (ownerSid != null) sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(ownerSid), PipeAccessRights.Read, AccessControlType.Allow));
sec.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User!, PipeAccessRights.FullControl, AccessControlType.Allow));
while (true)
{
    using var server = NamedPipeServerStreamAcl.Create(LhmSensorProvider.HelperPipe, PipeDirection.Out, 4, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 1 << 20, sec);
    await server.WaitForConnectionAsync();
    try { using var w = new StreamWriter(server); await w.WriteLineAsync(Volatile.Read(ref snapshot)); await w.FlushAsync(); } catch { }
}
