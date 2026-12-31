using SaberQueue.Interfaces;
using SaberQueue.Models;
using SaberQueue.UI;
using IPA.Utilities;
using SiraUtil.Logging;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Zenject;

namespace SaberQueue.Managers
{
    internal sealed class RequestQueueService : IInitializable, ITickable, IDisposable
    {
        private static readonly TimeSpan ResolveTimeout = TimeSpan.FromSeconds(30);

        private readonly SiraLog _siraLog;
        private readonly MapStore _mapStore;
        private readonly IRequestManager _requestManager;
        private readonly SaberQueueRequestSource _saberQueueSource;
        private readonly WebImageAsyncLoader _webImageAsyncLoader;
        private readonly CancellationTokenSource _disposeTokenSource = new CancellationTokenSource();
        private readonly Queue<RequestEventArgs> _pendingRequests = new Queue<RequestEventArgs>();
        private readonly List<RequestCellInfo> _requests = new List<RequestCellInfo>();

        private bool _currentRequestWasCancelled;
        private bool _isDisposed;
        private RequestEventArgs? _currentRequest;

        internal event Action? Changed;

        internal IReadOnlyList<RequestCellInfo> Requests => _requests;

        public RequestQueueService(
            SiraLog siraLog,
            MapStore mapStore,
            IRequestManager requestManager,
            SaberQueueRequestSource saberQueueSource,
            WebImageAsyncLoader webImageAsyncLoader)
        {
            _siraLog = siraLog;
            _mapStore = mapStore;
            _requestManager = requestManager;
            _saberQueueSource = saberQueueSource;
            _webImageAsyncLoader = webImageAsyncLoader;
        }

        public void Initialize()
        {
            _requestManager.SongRequested += SongRequested;
            _requestManager.SongSkipped += SongRemoved;
            _requestManager.SongAccepted += SongRemoved;
            _saberQueueSource.StateChanged += OnServerStateChanged;
        }

        public void Tick()
        {
            if (_currentRequest != null || _pendingRequests.Count == 0)
                return;

            _currentRequest = _pendingRequests.Dequeue();
            _currentRequestWasCancelled = false;
            _ = ResolveNextAsync(_currentRequest);
        }

        internal async Task<RequestCellInfo?> ResolveAsync(RequestEventArgs request, CancellationToken cancellationToken)
        {
            using var timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(_disposeTokenSource.Token, cancellationToken);
            timeoutSource.CancelAfter(ResolveTimeout);

            if (await _mapStore.GetMapAsync(request.Key, timeoutSource.Token) is not Map map)
                return null;

            await UnityGame.SwitchToMainThreadAsync();
            var cover = await _webImageAsyncLoader.LoadSpriteAsync(map.LatestVersion.CoverURL, timeoutSource.Token);
            return new RequestCellInfo(request, map, cover);
        }

        private void OnServerStateChanged()
        {
            if (_isDisposed || _requests.Count == 0)
                return;

            var queuedItems = _saberQueueSource.QueuedItems;
            if (queuedItems.Count == 0)
                return;

            var orderById = new Dictionary<long, int>();
            for (int i = 0; i < queuedItems.Count; i++)
                orderById[queuedItems[i].Id] = i;

            var sorted = _requests
                .OrderBy(item => item.request.ServerRequestId.HasValue && orderById.TryGetValue(item.request.ServerRequestId.Value, out var pos) ? pos : int.MaxValue)
                .ToList();

            bool changed = false;
            for (int i = 0; i < _requests.Count; i++)
            {
                if (!ReferenceEquals(_requests[i], sorted[i]))
                {
                    changed = true;
                    break;
                }
            }

            if (changed)
            {
                _requests.Clear();
                _requests.AddRange(sorted);
                Changed?.Invoke();
            }
        }

        private async Task ResolveNextAsync(RequestEventArgs request)
        {
            try
            {
                var resolved = await ResolveAsync(request, CancellationToken.None);
                await UnityGame.SwitchToMainThreadAsync();

                if (resolved != null && !_currentRequestWasCancelled && !_requests.Any(item => Matches(item.request, request)))
                {
                    _requests.Add(resolved);
                    SortToServerOrder();
                    Changed?.Invoke();
                }
            }
            catch (OperationCanceledException) when (!_disposeTokenSource.IsCancellationRequested)
            {
                _siraLog.Warn($"Timed out resolving request {request.Key}.");
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception exception)
            {
                _siraLog.Error($"Failed to resolve request {request.Key}.");
                _siraLog.Error(exception);
            }
            finally
            {
                _currentRequest = null;
                _currentRequestWasCancelled = false;
            }
        }

        private void SortToServerOrder()
        {
            var queuedItems = _saberQueueSource.QueuedItems;
            if (queuedItems.Count == 0 || _requests.Count <= 1)
                return;

            var orderById = new Dictionary<long, int>();
            for (int i = 0; i < queuedItems.Count; i++)
                orderById[queuedItems[i].Id] = i;

            var sorted = _requests
                .OrderBy(item => item.request.ServerRequestId.HasValue && orderById.TryGetValue(item.request.ServerRequestId.Value, out var pos) ? pos : int.MaxValue)
                .ToList();

            _requests.Clear();
            _requests.AddRange(sorted);
        }

        private void SongRequested(object sender, RequestEventArgs request)
        {
            MainThreadInvoker.Invoke(() => Enqueue(request));
        }

        private void SongRemoved(object sender, RequestEventArgs request)
        {
            MainThreadInvoker.Invoke(() => Remove(request));
        }

        private void Enqueue(RequestEventArgs request)
        {
            if (_isDisposed || Contains(request))
                return;

            _pendingRequests.Enqueue(request);
        }

        private bool Contains(RequestEventArgs request)
        {
            return (_currentRequest != null && Matches(_currentRequest, request))
                || _pendingRequests.Any(item => Matches(item, request))
                || _requests.Any(item => Matches(item.request, request));
        }

        private void Remove(RequestEventArgs request)
        {
            if (_isDisposed)
                return;

            if (_currentRequest != null && Matches(_currentRequest, request))
                _currentRequestWasCancelled = true;

            var remaining = _pendingRequests.Where(item => !Matches(item, request)).ToArray();
            _pendingRequests.Clear();
            foreach (var item in remaining)
                _pendingRequests.Enqueue(item);

            if (_requests.RemoveAll(item => Matches(item.request, request)) > 0)
                Changed?.Invoke();
        }

        private static bool Matches(RequestEventArgs left, RequestEventArgs right)
        {
            if (left.ServerRequestId.HasValue && right.ServerRequestId.HasValue)
                return left.ServerRequestId.Value == right.ServerRequestId.Value;

            return left.RequestTime == right.RequestTime
                && string.Equals(left.Requester.ID, right.Requester.ID, StringComparison.OrdinalIgnoreCase);
        }

        public void Dispose()
        {
            _isDisposed = true;
            _disposeTokenSource.Cancel();
            _requestManager.SongRequested -= SongRequested;
            _requestManager.SongSkipped -= SongRemoved;
            _requestManager.SongAccepted -= SongRemoved;
            _saberQueueSource.StateChanged -= OnServerStateChanged;
        }
    }
}
