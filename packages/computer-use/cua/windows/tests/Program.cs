// Run with dotnet run --project windows/tests/HeldInputChecks.csproj from the CUA package.
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

static void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

var owner = Guid.NewGuid();
var peer = Guid.NewGuid();
var target = new HeldInputs.Target("app", 72);
var child = target with { Recipient = 11 };
var events = new List<string>();
var blocked = false;
var holds = new HeldInputs(input =>
{
    if (blocked) throw new NativeFailure("INPUT_BLOCKED", "Synthetic receiver refused input");
    if (input.Up) events.Add("system");
});
bool Up(string label) { events.Add(label); return true; }
void SystemDown() => holds.Down(owner, target, 65, "a", new(1, false), new(1, true), default);
void KeyDown(Guid connection, HeldInputs.Target recipient, string label) =>
    holds.RecordWindowEvent(connection, recipient, 65, "a", true, true, () => Up(label));

KeyDown(owner, target, "no-post");
Check(holds.Get(owner).Length == 0, "A rejected post has no recipient or hold");
KeyDown(peer, child, "peer");
KeyDown(owner, child, "first");
KeyDown(owner, child, "duplicate");
SystemDown();
KeyDown(owner, child with { Recipient = 22 }, "second");
holds.RecordWindowEvent(owner, child, 1, "left", false, true, () => Up("mouse"));
var reminder = JsonSerializer.SerializeToElement(holds.Get(owner));
Check(reminder.GetArrayLength() == 4 && reminder[0].GetProperty("mode").GetString() == "window"
    && reminder[1].GetProperty("mode").GetString() == "system"
    && reminder[3].GetProperty("button").GetString() == "left", "Reminders identify accepted presses and their routes");
holds.RecordWindowEvent(owner, child, 1, "left", false, false, () => false);
Check(holds.Release(owner, default).Length == 3 && events.SequenceEqual(["second", "system", "first"]),
    "Cleanup follows reverse dispatch order and skips an explicit up");
Check(holds.Release(owner, default).Length == 0 && holds.Get(peer).Length == 1,
    "Repeated cleanup preserves another connection's hold");

events.Clear();
SystemDown();
holds.RecordWindowEvent(owner, child, 1, "left", false, true, () => false);
holds.RecordWindowEvent(owner, child, 65, "a", true, true, () => throw new NativeFailure("WINDOW_CHANGED", "Closed"));
Check(holds.Release(owner, default).Length == 1 && events.SequenceEqual(["system"]) && holds.Get(owner).Length == 0,
    "A lost control and an unposted release leave no false acknowledgement or stale reminder");

events.Clear();
SystemDown();
blocked = true;
try
{
    holds.Release(owner, default);
    throw new InvalidOperationException("A failed system release needs a retry");
}
catch (NativeFailure error) when (error.Code == "INPUT_CLEANUP_FAILED")
{
    Check(holds.Get(owner).Length == 1, "A blocked system up remains available for disconnect cleanup");
}
blocked = false;
KeyDown(owner, child, "window");
using var queue = new SemaphoreSlim(1, 1);
await holds.ReleaseOnDisconnect(owner, queue, 5000, (release, token) =>
{
    token.ThrowIfCancellationRequested();
    Check(queue.CurrentCount == 0, "The desktop queue must cover the complete release");
    release();
    return Task.CompletedTask;
});
Check(events.SequenceEqual(["window", "system"]) && queue.CurrentCount == 1 && holds.Get(owner).Length == 0,
    "Disconnect releases through the desktop dispatcher and returns its queue slot");
Check(holds.Release(peer, default).Length == 1 && events.Last() == "peer", "The peer owns its release");
Console.WriteLine("Held input checks passed.");

namespace DeepSeek.Cua.Protocol
{
    internal sealed class NativeFailure(string code, string message) : Exception(message)
    {
        internal string Code => code;
    }
}

namespace DeepSeek.Cua.Windows
{
    internal static class Win32
    {
        internal readonly record struct Input(uint Type, bool Up);
    }
}
