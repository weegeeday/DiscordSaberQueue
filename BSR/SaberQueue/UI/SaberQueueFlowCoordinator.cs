using BeatSaberMarkupLanguage;
using HMUI;
using SiraUtil.Logging;
using System.Collections;
using System.Linq;
using UnityEngine;
using Zenject;

namespace SaberQueue.UI
{
    internal class SaberQueueFlowCoordinator : FlowCoordinator, IInitializable
    {
        public void Initialize() { }
        private SiraLog _siraLog = null!;
        private bool _openedSettings = false;

        private ButtonManager _buttonManager = null!;
        private OpenSettingsView _openSettingsView = null!;
        private SaberQueueRequestView _cherryRequestView = null!;
        private SaberQueueSettingsView _cherrySettingsView = null!;
        private FlowCoordinator _presentingFlowCoordinator = null!;
        private MainFlowCoordinator _mainFlowCoordinator = null!;

        [Inject]
        protected void Construct(SiraLog siraLog, ButtonManager buttonManager, OpenSettingsView openSettingsView, SaberQueueRequestView saberQueueRequestView, SaberQueueSettingsView saberQueueSettingsView, MainFlowCoordinator mainFlowCoordinator)
        {
            _siraLog = siraLog;
            _buttonManager = buttonManager;
            _openSettingsView = openSettingsView;
            _cherryRequestView = saberQueueRequestView;
            _cherrySettingsView = saberQueueSettingsView;
            _mainFlowCoordinator = mainFlowCoordinator;
        }

        public override void DidActivate(bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling)
        {
            if (firstActivation)
            {
                SetTitle("SaberQueue Request Manager");
                showBackButton = true;
            }
            if (addedToHierarchy)
            {
                ViewController view = _openSettingsView;
                if (_openedSettings) view = _cherrySettingsView;
                ProvideInitialViewControllers(_cherryRequestView, view);
            }
        }

        protected void Start()
        {
            _buttonManager.WasClicked += CherryWasClicked;
            _cherryRequestView.SelectLevelRequested += SelectLevel;
            _openSettingsView.OpenSettingsButtonClicked += OpenSettingsButtonWasClicked;
        }

        private void OpenSettingsButtonWasClicked()
        {
            _openedSettings = true;
            SetLeftScreenViewController(_cherrySettingsView, ViewController.AnimationType.In);
        }

        private void SelectLevel(BeatmapLevel level)
        {
            _presentingFlowCoordinator.DismissFlowCoordinator(this, () =>
            {
                _presentingFlowCoordinator.StartCoroutine(SelectLevelWhenReady(level));
            });
        }

        private IEnumerator SelectLevelWhenReady(BeatmapLevel level)
        {
            // Wait until SongCore finishes reloading so the level collection contains the new map.
            float waited = 0f;
            while (SongCore.Loader.AreSongsLoading && waited < 10f)
            {
                waited += Time.unscaledDeltaTime;
                yield return null;
            }

            // Give the reactivated song select view a frame to finish rebuilding its table.
            yield return null;

            var target = SongCore.Loader.GetLevelById(level.levelID) ?? level;

            bool selected = false;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                foreach (var controller in Active<LevelCollectionNavigationController>())
                {
                    controller.SelectLevel(target);
                    selected = true;
                }

                foreach (var controller in Active<LevelCollectionViewController>())
                {
                    controller.SelectLevel(target);
                    selected = true;
                }

                // Stop retrying as soon as the song selection screen actually shows the requested level.
                var activeDetail = Active<StandardLevelDetailViewController>().FirstOrDefault();
                if (activeDetail != null && activeDetail.beatmapLevel != null &&
                    string.Equals(activeDetail.beatmapLevel.levelID, target.levelID, System.StringComparison.OrdinalIgnoreCase))
                {
                    yield break;
                }

                // Wait a couple frames before retrying in case BetterSongList/SongCore updates asynchronously.
                yield return null;
                yield return null;
                target = SongCore.Loader.GetLevelById(level.levelID) ?? target;
            }

            if (!selected)
                _siraLog.Warn("Could not find an active level collection for the requested map.");
            else
                _siraLog.Warn($"Requested map {target.levelID} did not become selected after retrying.");
        }

        private static T[] Active<T>() where T : Component
        {
            return Resources.FindObjectsOfTypeAll<T>()
                .Where(item => item != null && item.gameObject != null && item.gameObject.activeInHierarchy)
                .ToArray();
        }

        protected void OnDestroy()
        {
            _buttonManager.WasClicked -= CherryWasClicked;
            _cherryRequestView.SelectLevelRequested -= SelectLevel;
            _openSettingsView.OpenSettingsButtonClicked -= OpenSettingsButtonWasClicked;
        }

        private void CherryWasClicked()
        {
            _presentingFlowCoordinator = _mainFlowCoordinator.YoungestChildFlowCoordinatorOrSelf();
            _presentingFlowCoordinator.PresentFlowCoordinator(this, animationDirection: ViewController.AnimationDirection.Vertical);
        }

        public override void BackButtonWasPressed(ViewController topViewController)
        {
            _presentingFlowCoordinator.DismissFlowCoordinator(this);
        }
    }
}
