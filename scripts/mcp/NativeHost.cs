using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class NativeHost
{
    private const int MaxRequestBytes = 64 * 1024;
    private const int MaxResponseBytes = 1024 * 1024;
    private const int MaxNativeBytes = MaxResponseBytes + MaxRequestBytes;
    private const int TimeoutMilliseconds = 15000;
    private static readonly object StateLock = new object();
    private static readonly object OutputLock = new object();
    private static readonly HashSet<NamedPipeServerStream> Pipes = new HashSet<NamedPipeServerStream>();
    private static readonly Dictionary<string, TaskCompletionSource<object>> Pending =
        new Dictionary<string, TaskCompletionSource<object>>(StringComparer.OrdinalIgnoreCase);
    private static readonly Encoding Utf8 = new UTF8Encoding(false, true);
    private static readonly Stream Input = Console.OpenStandardInput();
    private static readonly Stream Output = Console.OpenStandardOutput();
    private static readonly SemaphoreSlim Capacity = new SemaphoreSlim(15, 15);
    private static readonly CancellationTokenSource Shutdown = new CancellationTokenSource();
    private static string InstanceId;
    private static bool Stopped;

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        internal int Length;
        internal IntPtr Descriptor;
        [MarshalAs(UnmanagedType.Bool)]
        internal bool InheritHandle;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafePipeHandle CreateNamedPipe(string name, uint openMode, uint pipeMode,
        uint maxInstances, uint outBufferSize, uint inBufferSize, uint defaultTimeout,
        ref SecurityAttributes securityAttributes);

    private sealed class BridgeException : Exception
    {
        internal readonly string Code;
        internal BridgeException(string code) { Code = code; }
    }

    private sealed class RequestState
    {
        internal string Id;
        internal bool Registered;
        internal bool Closed;
        internal readonly TaskCompletionSource<object> Completion = new TaskCompletionSource<object>();
    }

    public static int Main()
    {
        try
        {
            var hello = ReadNative(MaxRequestBytes);
            if (hello == null || Text(hello, "kind") != "hello") return 1;
            if (!VersionOne(hello))
            {
                WriteNative(new { kind = "error", code = "version_mismatch" });
                return 1;
            }
            InstanceId = Text(hello, "instanceId");
            if (!IsUuid(InstanceId))
            {
                WriteNative(new { kind = "error", code = "invalid_request" });
                return 1;
            }
            NamedPipeServerStream listener;
            try
            {
                listener = CreatePipe(true);
            }
            catch
            {
                WriteNative(new { kind = "error", code = "pipe_unavailable" });
                return 1;
            }
            WriteNative(new { kind = "ready", version = 1, instanceId = InstanceId });
            Accept(listener);
            Dictionary<string, object> message;
            while ((message = ReadNative()) != null)
            {
                if (Text(message, "kind") != "result") continue;
                var id = Text(message, "id");
                if (id == null) continue;
                TaskCompletionSource<object> completion;
                lock (StateLock)
                {
                    Pending.TryGetValue(id, out completion);
                }
                if (completion != null) completion.TrySetResult(ValidateResult(message));
            }
            return 0;
        }
        catch
        {
            return 1;
        }
        finally
        {
            Stop();
        }
    }

    private static JavaScriptSerializer Json()
    {
        return new JavaScriptSerializer { MaxJsonLength = MaxNativeBytes, RecursionLimit = 64 };
    }

    private static string Text(Dictionary<string, object> value, string key)
    {
        object item;
        return value != null && value.TryGetValue(key, out item) ? item as string : null;
    }

    private static bool VersionOne(Dictionary<string, object> value)
    {
        object version;
        return value.TryGetValue("version", out version) && version is int && (int)version == 1;
    }

    private static bool IsUuid(string value)
    {
        Guid parsed;
        return Guid.TryParseExact(value, "D", out parsed);
    }

    private static void ValidateRequest(Dictionary<string, object> message)
    {
        if (message == null) throw new BridgeException("invalid_request");
        if (!VersionOne(message)) throw new BridgeException("version_mismatch");
        object credentialsValue;
        object requestValue;
        object input;
        if (!IsUuid(Text(message, "id")) ||
            !message.TryGetValue("credentials", out credentialsValue) ||
            !message.TryGetValue("request", out requestValue))
            throw new BridgeException("invalid_request");
        var credentials = credentialsValue as Dictionary<string, object>;
        var request = requestValue as Dictionary<string, object>;
        if (credentials == null || request == null ||
            !String.Equals(Text(credentials, "instanceId"), InstanceId, StringComparison.OrdinalIgnoreCase) ||
            !IsUuid(Text(credentials, "clientId")) ||
            String.IsNullOrWhiteSpace(Text(credentials, "token")) ||
            String.IsNullOrWhiteSpace(Text(request, "tool")) ||
            !request.TryGetValue("input", out input) || !(input is Dictionary<string, object>))
            throw new BridgeException("invalid_request");
    }

    private static object ValidateResult(Dictionary<string, object> message)
    {
        object resultValue;
        object ok;
        object data;
        object errorValue;
        if (message.TryGetValue("result", out resultValue))
        {
            var result = resultValue as Dictionary<string, object>;
            if (result != null && result.TryGetValue("ok", out ok) && ok is bool)
            {
                if ((bool)ok && result.TryGetValue("data", out data) && data is Dictionary<string, object>)
                    return new { ok = true, data = data };
                if (!(bool)ok && result.TryGetValue("error", out errorValue))
                {
                    var error = errorValue as Dictionary<string, object>;
                    if (!String.IsNullOrWhiteSpace(Text(error, "code")) && Text(error, "message") != null)
                        return new { ok = false, error = new { code = Text(error, "code"), message = Text(error, "message") } };
                }
            }
        }
        return Error("invalid_result");
    }

    private static NamedPipeServerStream CreatePipe(bool first = false)
    {
        lock (StateLock)
        {
            if (Stopped) throw new IOException();
            SecurityIdentifier user;
            using (var identity = WindowsIdentity.GetCurrent()) user = identity.User;
            var security = new PipeSecurity();
            security.SetOwner(user);
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new PipeAccessRule(
                new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
                PipeAccessRights.FullControl, AccessControlType.Deny));
            security.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.FullControl, AccessControlType.Allow));
            var descriptor = GCHandle.Alloc(security.GetSecurityDescriptorBinaryForm(), GCHandleType.Pinned);
            try
            {
                var attributes = new SecurityAttributes
                {
                    Length = Marshal.SizeOf(typeof(SecurityAttributes)),
                    Descriptor = descriptor.AddrOfPinnedObject(),
                    InheritHandle = false
                };
                // 首实例标志原子拒绝同名抢占；远程拒绝位与 NetworkSid ACL 双重约束访问来源。
                const uint overlappedDuplex = 0x40000003;
                const uint firstInstance = 0x00080000;
                const uint rejectRemoteClients = 0x00000008;
                var handle = CreateNamedPipe(@"\\.\pipe\siftmark-bridge-" + InstanceId,
                    overlappedDuplex | (first ? firstInstance : 0), rejectRemoteClients,
                    16, 4096, 4096, 0, ref attributes);
                if (handle.IsInvalid)
                {
                    handle.Dispose();
                    throw new IOException();
                }
                try
                {
                    var pipe = new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
                    Pipes.Add(pipe);
                    return pipe;
                }
                catch
                {
                    handle.Dispose();
                    throw;
                }
            }
            finally
            {
                descriptor.Free();
            }
        }
    }

    private static async void Accept(NamedPipeServerStream listener)
    {
        try
        {
            while (true)
            {
                await Capacity.WaitAsync(Shutdown.Token);
                bool transferred = false;
                try
                {
                    await Task.Factory.FromAsync(listener.BeginWaitForConnection, listener.EndWaitForConnection, null);
                    var connected = listener;
                    listener = CreatePipe();
                    transferred = true;
                    Serve(connected);
                }
                finally
                {
                    if (!transferred) Capacity.Release();
                }
            }
        }
        catch
        {
            Stop();
        }
    }

    private static async void Serve(NamedPipeServerStream pipe)
    {
        var state = new RequestState();
        var lifetime = new CancellationTokenSource();
        var deadline = Task.Delay(TimeoutMilliseconds, lifetime.Token);
        try
        {
            object result;
            bool timedOut = false;
            try
            {
                var operation = ProcessRequest(pipe, state);
                ObserveFailure(operation);
                timedOut = await Task.WhenAny(operation, deadline) != operation;
                result = timedOut ? Error("timeout") : await operation;
            }
            catch (BridgeException error)
            {
                result = Error(error.Code);
            }
            catch
            {
                // 系统异常不回显输入，避免把 token 或原始 JSON 带入错误信息。
                result = Error("invalid_request");
            }
            // 同一个截止时间覆盖读行、等扩展和回写；超时错误只留一个短暂回写窗口。
            await Task.WhenAny(WritePipe(pipe, result), timedOut ? Task.Delay(250) : deadline);
        }
        finally
        {
            lifetime.Cancel();
            lifetime.Dispose();
            lock (StateLock)
            {
                state.Closed = true;
                if (state.Registered) Pending.Remove(state.Id);
                Pipes.Remove(pipe);
            }
            pipe.Dispose();
            state.Completion.TrySetCanceled();
            // 保留一个监听实例；高并发时等已有请求释放，避免创建第 17 条管道导致整桥退出。
            Capacity.Release();
        }
    }

    private static async Task<object> ProcessRequest(NamedPipeServerStream pipe, RequestState state)
    {
        await Task.Yield();
        var line = await ReadLine(pipe);
        var message = Json().Deserialize<Dictionary<string, object>>(line);
        ValidateRequest(message);
        state.Id = Text(message, "id");
        lock (StateLock)
        {
            if (Stopped || state.Closed) throw new IOException();
            if (Pending.ContainsKey(state.Id)) throw new BridgeException("duplicate_request");
            Pending.Add(state.Id, state.Completion);
            state.Registered = true;
        }
        WriteNative(new
        {
            kind = "call", id = state.Id, version = 1,
            credentials = message["credentials"], request = message["request"]
        });
        return await state.Completion.Task;
    }

    private static void ObserveFailure(Task operation)
    {
        operation.ContinueWith(task => GC.KeepAlive(task.Exception),
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously);
    }

    private static object Error(string code)
    {
        return new { ok = false, error = new { code = code, message = "Bridge request failed." } };
    }

    private static async Task<string> ReadLine(NamedPipeServerStream pipe)
    {
        using (var payload = new MemoryStream())
        {
            var buffer = new byte[4096];
            while (true)
            {
                int read = await pipe.ReadAsync(buffer, 0, buffer.Length);
                if (read == 0) throw new BridgeException("invalid_request");
                int newline = Array.IndexOf(buffer, (byte)10, 0, read);
                int count = newline < 0 ? read : newline;
                // 在线累计原始字节，未换行的大包也不能无限占用内存。
                if (payload.Length + count > MaxRequestBytes) throw new BridgeException("request_too_large");
                payload.Write(buffer, 0, count);
                if (newline >= 0) return Utf8.GetString(payload.ToArray());
            }
        }
    }

    private static async Task WritePipe(NamedPipeServerStream pipe, object result)
    {
        try
        {
            string json;
            try
            {
                json = Json().Serialize(result);
                if (Utf8.GetByteCount(json) > MaxResponseBytes)
                    throw new BridgeException("response_too_large");
            }
            catch
            {
                // 转义可能放大字节数，序列化器自身的长度异常也必须转成固定错误。
                json = Json().Serialize(Error("response_too_large"));
            }
            var response = Utf8.GetBytes(json + "\n");
            await pipe.WriteAsync(response, 0, response.Length);
        }
        catch
        {
            // 客户端断开或 host 退出时，写入失败不能逃出异步回调。
        }
    }

    private static Dictionary<string, object> ReadNative(int maxBytes = MaxNativeBytes)
    {
        var header = new byte[4];
        if (!ReadExactly(header)) return null;
        uint length = (uint)(header[0] | header[1] << 8 | header[2] << 16 | header[3] << 24);
        // 浏览器回包还包含 kind/id 包络，限制与 pipe 上的 result 字节预算分别计算。
        if (length == 0 || length > maxBytes) throw new IOException();
        var payload = new byte[(int)length];
        if (!ReadExactly(payload)) throw new IOException();
        return Json().Deserialize<Dictionary<string, object>>(Utf8.GetString(payload));
    }

    private static bool ReadExactly(byte[] buffer)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int read = Input.Read(buffer, offset, buffer.Length - offset);
            if (read == 0)
            {
                if (offset != 0) throw new IOException();
                return false;
            }
            offset += read;
        }
        return true;
    }

    private static void WriteNative(object message)
    {
        var payload = Utf8.GetBytes(Json().Serialize(message));
        if (payload.Length > MaxResponseBytes) throw new BridgeException("response_too_large");
        var header = new byte[] { (byte)payload.Length, (byte)(payload.Length >> 8),
            (byte)(payload.Length >> 16), (byte)(payload.Length >> 24) };
        lock (OutputLock)
        {
            Output.Write(header, 0, header.Length);
            Output.Write(payload, 0, payload.Length);
            Output.Flush();
        }
    }

    private static void Stop()
    {
        NamedPipeServerStream[] pipes;
        TaskCompletionSource<object>[] completions;
        lock (StateLock)
        {
            if (Stopped) return;
            Stopped = true;
            pipes = new NamedPipeServerStream[Pipes.Count];
            Pipes.CopyTo(pipes);
            Pipes.Clear();
            completions = new TaskCompletionSource<object>[Pending.Count];
            Pending.Values.CopyTo(completions, 0);
            Pending.Clear();
        }
        foreach (var pipe in pipes) pipe.Dispose();
        Shutdown.Cancel();
        // 完成任务会同步恢复 Serve，必须在快照完成后再触发，避免修改正在枚举的集合。
        foreach (var completion in completions) completion.TrySetCanceled();
    }
}
