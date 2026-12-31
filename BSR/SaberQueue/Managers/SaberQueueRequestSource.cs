using IPA.Loader;
using Newtonsoft.Json;
using SaberQueue.Interfaces;
using SaberQueue.Models;
using SiraUtil.Logging;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace SaberQueue.Managers
{
    internal sealed class SaberQueueRequestSource : ISaberQueueRequestSource, IDisposable
    {
        private const string UserAgent = "SaberQueue-BeatSaber/1.0";
        private static readonly TimeSpan PingInterval = TimeSpan.FromSeconds(25);

        public event EventHandler<RequestEventArgs>? SongRequested;
        public event EventHandler<RequestEventArgs>? RequestCancelled;
        public event Action? StateChanged;

        private readonly Config _config;
        private readonly SiraLog _siraLog;
        private readonly HttpClient _httpClient;
        private readonly Dictionary<long, RequestEventArgs> _activeQueued = new Dictionary<long, RequestEventArgs>();
        private readonly SemaphoreSlim _sessionLock = new SemaphoreSlim(1, 1);

        private CancellationTokenSource? _sessionCts;
        private Task? _connectionTask;
        private bool _isDisposed;
        private bool _suppressNextOpenPush;

        public string? RoomKey { get; private set; }
        public string? RoomSecret { get; private set; }
        public string? ManageUrl { get; private set; }
        public RoomConnectionStatus Status { get; private set; } = RoomConnectionStatus.Offline;
        public string StatusMessage { get; private set; } = "Offline";
        public RoomState? CurrentState { get; private set; }
        public bool HasActiveSession => !string.IsNullOrEmpty(RoomKey) && !string.IsNullOrEmpty(RoomSecret);

        public IReadOnlyList<QueueItem> QueuedItems => CurrentState?.Queue
            .Where(item => string.Equals(item.Status, "queued", StringComparison.OrdinalIgnoreCase))
            .OrderBy(item => item.Position)
            .ThenBy(item => item.Id)
            .ToArray() ?? Array.Empty<QueueItem>();

        public IReadOnlyList<QueueItem> PlayedItems => CurrentState?.Queue
            .Where(item => string.Equals(item.Status, "played", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(item => item.RequestedAt)
            .ThenByDescending(item => item.Id)
            .ToArray() ?? Array.Empty<QueueItem>();

        public SaberQueueRequestSource(Config config, SiraLog siraLog)
        {
            _config = config;
            _siraLog = siraLog;
            _httpClient = new HttpClient
            {
                Timeout = TimeSpan.FromSeconds(15)
            };
            _httpClient.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", UserAgent);
        }

        private string NormalizedBaseUrl => (_config.BaseUrl ?? "https://bsr.weegeeday.com").Trim().TrimEnd('/');

        public Task Run()
        {
            return StartSessionAsync();
        }

        public Task Stop()
        {
            return EndSessionAsync(closeOnServer: true);
        }

        public async Task StartSessionAsync()
        {
            if (_isDisposed)
                return;

            await _sessionLock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (HasActiveSession)
                    return;

                SetStatus(RoomConnectionStatus.Connecting, "Starting session...");

                var response = await SendAsync(HttpMethod.Post, "/api/rooms", content: null, includeSecret: false, CancellationToken.None).ConfigureAwait(false);
                var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    _siraLog.Warn($"Failed to create SaberQueue room: {(int)response.StatusCode} {body}");
                    SetStatus(RoomConnectionStatus.Offline, $"Failed ({(int)response.StatusCode})");
                    return;
                }

                var created = JsonConvert.DeserializeObject<CreateRoomResponse>(body);
                if (created == null || string.IsNullOrWhiteSpace(created.Key) || string.IsNullOrWhiteSpace(created.Secret))
                {
                    SetStatus(RoomConnectionStatus.Offline, "Invalid server response");
                    return;
                }

                RoomKey = created.Key.Trim().ToUpperInvariant();
                RoomSecret = created.Secret;
                ManageUrl = string.IsNullOrWhiteSpace(created.ManageUrl)
                    ? $"{NormalizedBaseUrl}/manage?key={Uri.EscapeDataString(RoomKey)}&secret={Uri.EscapeDataString(RoomSecret)}"
                    : created.ManageUrl;

                _activeQueued.Clear();
                CurrentState = null;

                _sessionCts?.Cancel();
                _sessionCts?.Dispose();
                _sessionCts = new CancellationTokenSource();
                var token = _sessionCts.Token;
                _connectionTask = Task.Run(() => RunWebSocketLoopAsync(RoomKey, RoomSecret, token), token);

                _siraLog.Info($"SaberQueue room created: {RoomKey}");
                NotifyStateChanged();
            }
            catch (Exception ex)
            {
                _siraLog.Error("Error starting SaberQueue session.");
                _siraLog.Error(ex);
                SetStatus(RoomConnectionStatus.Offline, "Connection error");
            }
            finally
            {
                _sessionLock.Release();
            }
        }

        public async Task EndSessionAsync(bool closeOnServer = true, string reason = "Offline")
        {
            string? key;
            string? secret;
            CancellationTokenSource? cts;
            Task? connTask;

            await _sessionLock.WaitAsync().ConfigureAwait(false);
            try
            {
                key = RoomKey;
                secret = RoomSecret;
                cts = _sessionCts;
                connTask = _connectionTask;

                _sessionCts = null;
                _connectionTask = null;
                RoomKey = null;
                RoomSecret = null;
                ManageUrl = null;
                CurrentState = null;

                var toCancel = _activeQueued.Values.ToArray();
                _activeQueued.Clear();
                foreach (var item in toCancel)
                    RequestCancelled?.Invoke(this, item);

                SetStatus(closeOnServer ? RoomConnectionStatus.Offline : RoomConnectionStatus.Closed, reason);
            }
            finally
            {
                _sessionLock.Release();
            }

            cts?.Cancel();
            if (connTask != null)
            {
                try
                {
                    await Task.WhenAny(connTask, Task.Delay(1500)).ConfigureAwait(false);
                }
                catch
                {
                }
            }
            cts?.Dispose();

            if (closeOnServer && !string.IsNullOrEmpty(key) && !string.IsNullOrEmpty(secret))
            {
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Delete, $"{NormalizedBaseUrl}/api/rooms/{Uri.EscapeDataString(key!)}/close");
                    req.Headers.TryAddWithoutValidation("X-Room-Secret", secret);
                    req.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
                    using var res = await _httpClient.SendAsync(req).ConfigureAwait(false);
                    _siraLog.Info($"SaberQueue room {key} closed ({(int)res.StatusCode}).");
                }
                catch (Exception ex)
                {
                    _siraLog.Warn($"Failed to close SaberQueue room {key}: {ex.Message}");
                }
            }
        }

        public async Task SetQueueOpenAsync(bool open)
        {
            if (_suppressNextOpenPush || !HasActiveSession)
                return;

            try
            {
                await PostJsonAsync($"/api/rooms/{Uri.EscapeDataString(RoomKey!)}/settings", new { open }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to update queue open state: {ex.Message}");
            }
        }

        public async Task MarkPlayedAsync(long requestId, bool played)
        {
            if (!HasActiveSession)
                return;

            try
            {
                await PostJsonAsync($"/api/rooms/{Uri.EscapeDataString(RoomKey!)}/requests/{requestId}/played", new { played }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to mark request {requestId} played={played}: {ex.Message}");
            }
        }

        public async Task RemoveRequestAsync(long requestId)
        {
            if (!HasActiveSession)
                return;

            try
            {
                using var res = await SendAsync(HttpMethod.Delete, $"/api/rooms/{Uri.EscapeDataString(RoomKey!)}/requests/{requestId}", null, true, CancellationToken.None).ConfigureAwait(false);
                if (!res.IsSuccessStatusCode)
                    _siraLog.Warn($"Failed to remove request {requestId}: {(int)res.StatusCode}");
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to remove request {requestId}: {ex.Message}");
            }
        }

        public async Task MoveRequestAsync(long requestId, string direction)
        {
            if (!HasActiveSession)
                return;

            try
            {
                await PostJsonAsync($"/api/rooms/{Uri.EscapeDataString(RoomKey!)}/requests/{requestId}/move", new { direction }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to move request {requestId} {direction}: {ex.Message}");
            }
        }

        private async Task RunWebSocketLoopAsync(string roomKey, string roomSecret, CancellationToken cancellationToken)
        {
            int attempt = 0;
            while (!cancellationToken.IsCancellationRequested && !_isDisposed)
            {
                using var ws = new ClientWebSocket();
                ws.Options.SetRequestHeader("User-Agent", UserAgent);

                try
                {
                    SetStatus(attempt == 0 ? RoomConnectionStatus.Connecting : RoomConnectionStatus.Reconnecting,
                        attempt == 0 ? "Connecting..." : "Reconnecting...");

                    var wsUri = BuildWebSocketUri(roomKey, roomSecret);
                    await ws.ConnectAsync(wsUri, cancellationToken).ConfigureAwait(false);

                    attempt = 0;
                    SetStatus(RoomConnectionStatus.Connected, "Connected");
                    _ = SyncInstalledModsAsync(roomKey, roomSecret, cancellationToken);

                    using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    var pingTask = RunPingLoopAsync(ws, linkedCts.Token);
                    await ReceiveLoopAsync(ws, linkedCts.Token).ConfigureAwait(false);
                    linkedCts.Cancel();
                    try
                    {
                        await pingTask.ConfigureAwait(false);
                    }
                    catch (OperationCanceledException)
                    {
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _siraLog.Warn($"SaberQueue WebSocket error: {ex.Message}");
                }

                if (cancellationToken.IsCancellationRequested || _isDisposed || !HasActiveSession)
                    break;

                attempt++;
                var delaySeconds = Math.Min(30, 2 * Math.Pow(2, Math.Min(attempt - 1, 4)));
                SetStatus(RoomConnectionStatus.Reconnecting, $"Reconnecting ({(int)delaySeconds}s)...");
                try
                {
                    await Task.Delay(TimeSpan.FromSeconds(delaySeconds), cancellationToken).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }

        private async Task RunPingLoopAsync(ClientWebSocket ws, CancellationToken cancellationToken)
        {
            var pingBytes = Encoding.UTF8.GetBytes("ping");
            while (!cancellationToken.IsCancellationRequested && ws.State == WebSocketState.Open)
            {
                await Task.Delay(PingInterval, cancellationToken).ConfigureAwait(false);
                if (ws.State != WebSocketState.Open)
                    break;
                await ws.SendAsync(new ArraySegment<byte>(pingBytes), WebSocketMessageType.Text, true, cancellationToken).ConfigureAwait(false);
            }
        }

        private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken cancellationToken)
        {
            var buffer = new byte[8192];
            using var ms = new MemoryStream();

            while (!cancellationToken.IsCancellationRequested && ws.State == WebSocketState.Open)
            {
                ms.SetLength(0);
                WebSocketReceiveResult result;
                do
                {
                    result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), cancellationToken).ConfigureAwait(false);
                    if (result.MessageType == WebSocketMessageType.Close)
                        return;
                    ms.Write(buffer, 0, result.Count);
                } while (!result.EndOfMessage);

                if (result.MessageType != WebSocketMessageType.Text)
                    continue;

                var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                HandleServerMessage(json);
            }
        }

        private void HandleServerMessage(string json)
        {
            WsEnvelope? envelope;
            try
            {
                envelope = JsonConvert.DeserializeObject<WsEnvelope>(json);
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to parse SaberQueue WebSocket message: {ex.Message}");
                return;
            }

            if (envelope == null)
                return;

            if (string.Equals(envelope.Type, "room_closed", StringComparison.OrdinalIgnoreCase))
            {
                _siraLog.Info($"SaberQueue room closed by server: {envelope.Reason}");
                _ = EndSessionAsync(closeOnServer: false, reason: "Room closed");
                return;
            }

            if (!string.Equals(envelope.Type, "state", StringComparison.OrdinalIgnoreCase) || envelope.State == null)
                return;

            var state = envelope.State;
            CurrentState = state;

            if (_config.QueueOpened != state.Open)
            {
                _suppressNextOpenPush = true;
                try
                {
                    _config.QueueOpened = state.Open;
                }
                finally
                {
                    _suppressNextOpenPush = false;
                }
            }

            var incomingQueued = state.Queue
                .Where(item => string.Equals(item.Status, "queued", StringComparison.OrdinalIgnoreCase))
                .OrderBy(item => item.Position)
                .ThenBy(item => item.Id)
                .ToList();

            var incomingIds = new HashSet<long>(incomingQueued.Select(item => item.Id));

            var removedIds = _activeQueued.Keys.Where(id => !incomingIds.Contains(id)).ToArray();
            foreach (var id in removedIds)
            {
                var args = _activeQueued[id];
                _activeQueued.Remove(id);
                RequestCancelled?.Invoke(this, args);
            }

            foreach (var item in incomingQueued)
            {
                if (_activeQueued.ContainsKey(item.Id))
                    continue;

                var requestTime = item.RequestedAt > 0
                    ? DateTimeOffset.FromUnixTimeMilliseconds(item.RequestedAt).LocalDateTime
                    : DateTime.Now;
                var requester = new GenericRequester(
                    string.IsNullOrEmpty(item.RequesterId) ? item.RequesterName : item.RequesterId,
                    string.IsNullOrEmpty(item.RequesterName) ? "Viewer" : item.RequesterName,
                    Power.None
                );
                var args = new RequestEventArgs(item.BsrKey, requester, requestTime, serverRequestId: item.Id);
                _activeQueued[item.Id] = args;
                SongRequested?.Invoke(this, args);
            }

            NotifyStateChanged();
        }

        private async Task SyncInstalledModsAsync(string roomKey, string roomSecret, CancellationToken cancellationToken)
        {
            var mods = new InstalledModsPayload
            {
                Noodle = HasPlugin("NoodleExtensions"),
                Chroma = HasPlugin("Chroma"),
                MappingExtensions = HasPlugin("MappingExtensions"),
                Cinema = HasPlugin("Cinema")
            };

            try
            {
                var json = JsonConvert.SerializeObject(new { mods });
                using var req = new HttpRequestMessage(HttpMethod.Post, $"{NormalizedBaseUrl}/api/rooms/{Uri.EscapeDataString(roomKey)}/settings")
                {
                    Content = new StringContent(json, Encoding.UTF8, "application/json")
                };
                req.Headers.TryAddWithoutValidation("X-Room-Secret", roomSecret);
                req.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
                using var res = await _httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
                _siraLog.Info($"Synced installed mods to SaberQueue (noodle={mods.Noodle}, chroma={mods.Chroma}, me={mods.MappingExtensions}, cinema={mods.Cinema}) -> {(int)res.StatusCode}");
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to sync installed mods: {ex.Message}");
            }
        }

        private static bool HasPlugin(string pluginName)
        {
            return PluginManager.GetPluginFromId(pluginName) != null || PluginManager.GetPlugin(pluginName) != null;
        }

        private Uri BuildWebSocketUri(string roomKey, string roomSecret)
        {
            var baseUri = new Uri(NormalizedBaseUrl);
            var wsScheme = string.Equals(baseUri.Scheme, "https", StringComparison.OrdinalIgnoreCase) ? "wss" : "ws";
            var path = $"/api/rooms/{Uri.EscapeDataString(roomKey)}/ws";
            var query = $"role=mod&secret={Uri.EscapeDataString(roomSecret)}";
            return new UriBuilder(baseUri)
            {
                Scheme = wsScheme,
                Port = baseUri.IsDefaultPort ? -1 : baseUri.Port,
                Path = path,
                Query = query
            }.Uri;
        }

        private async Task PostJsonAsync(string path, object payload)
        {
            var json = JsonConvert.SerializeObject(payload);
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var res = await SendAsync(HttpMethod.Post, path, content, true, CancellationToken.None).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
                _siraLog.Warn($"SaberQueue POST {path} returned {(int)res.StatusCode}");
        }

        private Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, HttpContent? content, bool includeSecret, CancellationToken cancellationToken)
        {
            var req = new HttpRequestMessage(method, $"{NormalizedBaseUrl}{path}")
            {
                Content = content
            };
            req.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
            if (includeSecret && !string.IsNullOrEmpty(RoomSecret))
                req.Headers.TryAddWithoutValidation("X-Room-Secret", RoomSecret);

            return _httpClient.SendAsync(req, cancellationToken);
        }

        private void SetStatus(RoomConnectionStatus status, string message)
        {
            Status = status;
            StatusMessage = message;
            NotifyStateChanged();
        }

        private void NotifyStateChanged()
        {
            MainThreadInvoker.Invoke(() => StateChanged?.Invoke());
        }

        public void Dispose()
        {
            if (_isDisposed)
                return;
            _isDisposed = true;
            try
            {
                EndSessionAsync(closeOnServer: true).GetAwaiter().GetResult();
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Error during SaberQueue shutdown: {ex.Message}");
            }
            _httpClient.Dispose();
            _sessionLock.Dispose();
        }
    }
}
