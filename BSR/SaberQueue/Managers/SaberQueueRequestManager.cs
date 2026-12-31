using SaberQueue.Interfaces;
using SaberQueue.Models;
using SiraUtil.Logging;
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Zenject;

namespace SaberQueue.Managers
{
    internal class SaberQueueRequestManager : IRequestManager, IInitializable, IDisposable
    {
        private readonly SiraLog _siraLog;
        private readonly MapStore _mapStore;
        private readonly RequestKeyResolver _requestKeyResolver;
        private readonly List<IRequestFilter<Map>> _mapRequestFilters;
        private readonly List<ISaberQueueRequestSource> _requestSources;
        private readonly SaberQueueRequestSource _saberQueueSource;
        private readonly CancellationTokenSource _cancellationTokenSource;

        public bool HasNewRequests { get; set; }

        public event EventHandler<RequestEventArgs>? SongSkipped;
        public event EventHandler<RequestEventArgs>? SongAccepted;
        public event EventHandler<RequestEventArgs>? SongRequested;

        public SaberQueueRequestManager(
            SiraLog siraLog,
            MapStore mapStore,
            RequestKeyResolver requestKeyResolver,
            List<IRequestFilter<Map>> mapRequestFilters,
            List<ISaberQueueRequestSource> requestSources,
            SaberQueueRequestSource saberQueueSource)
        {
            _siraLog = siraLog;
            _mapStore = mapStore;
            _requestKeyResolver = requestKeyResolver;
            _mapRequestFilters = mapRequestFilters;
            _requestSources = requestSources;
            _saberQueueSource = saberQueueSource;
            _cancellationTokenSource = new CancellationTokenSource();
        }

        private void RequestReceived(object sender, RequestEventArgs e)
        {
            _ = RequestReceivedAsync(e);
        }

        private void SongCancelled(object sender, RequestEventArgs e)
        {
            MainThreadInvoker.Invoke(() => SongSkipped?.Invoke(sender, e));
        }

        private async Task RequestReceivedAsync(RequestEventArgs e)
        {
            try
            {
                var key = await _requestKeyResolver.ResolveAsync(e.Key, _cancellationTokenSource.Token);
                if (key == null)
                {
                    _siraLog.Warn($"Invalid map reference ({e.Key}) from SaberQueue.");
                    await RemoveFromServerIfApplicableAsync(e);
                    return;
                }

                if (await _mapStore.GetMapAsync(key, _cancellationTokenSource.Token) is not Map map)
                {
                    _siraLog.Warn($"Map ({key}) does not exist on BeatSaver.");
                    await RemoveFromServerIfApplicableAsync(e);
                    return;
                }

                var request = new RequestEventArgs(map.Key, e.Requester, e.RequestTime, e.Difficulty, e.Modifiers, e.Priority, e.ServerRequestId);
                foreach (var filter in _mapRequestFilters)
                {
                    var result = await filter.Resolve(map, request);
                    if (!result.IsValid)
                    {
                        _siraLog.Info($"Filtered out {map.Key} ({result.Error ?? "filter rejected"}).");
                        await RemoveFromServerIfApplicableAsync(request);
                        return;
                    }
                }

                HasNewRequests = true;
                _siraLog.Debug($"{map.Name} has been requested by {e.Requester.Username}.");
                MainThreadInvoker.Invoke(() => SongRequested?.Invoke(this, request));
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception exception)
            {
                _siraLog.Error($"Failed to process map request '{e.Key}'.");
                _siraLog.Error(exception);
            }
        }

        private Task RemoveFromServerIfApplicableAsync(RequestEventArgs request)
        {
            if (request.ServerRequestId.HasValue)
                return _saberQueueSource.RemoveRequestAsync(request.ServerRequestId.Value);
            return Task.CompletedTask;
        }

        public void Remove(RequestEventArgs request)
        {
            SongSkipped?.Invoke(this, request);
            if (request.ServerRequestId.HasValue)
                _ = _saberQueueSource.RemoveRequestAsync(request.ServerRequestId.Value);
        }

        public void MarkAsRead(RequestEventArgs request)
        {
            SongAccepted?.Invoke(this, request);
            if (request.ServerRequestId.HasValue)
                _ = _saberQueueSource.MarkPlayedAsync(request.ServerRequestId.Value, true);
        }

        public void Initialize()
        {
            _ = InitializeAsync();
        }

        public void Dispose()
        {
            _ = DisposeAsync();
        }

        private async Task InitializeAsync()
        {
            foreach (var source in _requestSources)
            {
                source.RequestCancelled += SongCancelled;
                source.SongRequested += RequestReceived;
                await source.Run();
            }
        }

        private async Task DisposeAsync()
        {
            _cancellationTokenSource.Cancel();
            foreach (var source in _requestSources)
            {
                await source.Stop();
                source.SongRequested -= RequestReceived;
                source.RequestCancelled -= SongCancelled;
            }
        }
    }
}
