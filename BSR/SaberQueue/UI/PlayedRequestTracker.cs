using SaberQueue.Interfaces;
using SaberQueue.Managers;
using SiraUtil.Logging;
using System;
using System.Linq;
using Zenject;

namespace SaberQueue.UI
{
    internal sealed class PlayedRequestTracker : IInitializable, IDisposable
    {
        private readonly SiraLog _siraLog;
        private readonly IRequestManager _requestManager;
        private readonly RequestQueueService _requestQueueService;
        private readonly StandardLevelDetailViewController _levelDetailViewController;

        public PlayedRequestTracker(
            SiraLog siraLog,
            IRequestManager requestManager,
            RequestQueueService requestQueueService,
            StandardLevelDetailViewController levelDetailViewController)
        {
            _siraLog = siraLog;
            _requestManager = requestManager;
            _requestQueueService = requestQueueService;
            _levelDetailViewController = levelDetailViewController;
        }

        public void Initialize()
        {
            _levelDetailViewController.didPressActionButtonEvent += OnPlayPressed;
        }

        public void Dispose()
        {
            if (_levelDetailViewController != null)
                _levelDetailViewController.didPressActionButtonEvent -= OnPlayPressed;
        }

        private void OnPlayPressed(StandardLevelDetailViewController viewController)
        {
            var level = viewController.beatmapLevel;
            if (level == null || string.IsNullOrEmpty(level.levelID))
                return;

            var matched = _requestQueueService.Requests.FirstOrDefault(item =>
            {
                var hash = item.map.LatestVersion.Hash;
                if (string.IsNullOrEmpty(hash))
                    return false;

                var expectedId = $"custom_level_{hash.ToUpperInvariant()}";
                return level.levelID.Equals(expectedId, StringComparison.OrdinalIgnoreCase)
                    || level.levelID.StartsWith(expectedId, StringComparison.OrdinalIgnoreCase);
            });

            if (matched != null)
            {
                _siraLog.Info($"Marking SaberQueue request {matched.request.Key} as played (started from song select).");
                _requestManager.MarkAsRead(matched.request);
            }
        }
    }
}
