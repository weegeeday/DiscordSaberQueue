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
            while (SongCore.Loader.AreSongsLoading)
                yield return null;

            yield return null;

            var target = SongCore.Loader.GetLevelById(level.levelID) ?? level;
            var nav = Active<LevelCollectionNavigationController>().FirstOrDefault();
            var view = Active<LevelCollectionViewController>().FirstOrDefault();

            if (nav == null && view == null)
            {
                _siraLog.Warn("Could not find an active level collection for the requested map.");
                yield break;
            }

            // If the song was just downloaded, the active table may still hold the pre-refresh array.
            bool inCurrentTable = view != null
                && view._levelCollectionTableView != null
                && view._levelCollectionTableView._beatmapLevels != null
                && view._levelCollectionTableView._beatmapLevels.Any(l =>
                    l != null && string.Equals(l.levelID, target.levelID, System.StringComparison.OrdinalIgnoreCase));

            if (!inCurrentTable && nav != null && SongCore.Loader.CustomLevelsPack != null)
            {
                _siraLog.Info($"Refreshing CustomLevelsPack in-place to display newly loaded map {target.levelID}.");
                nav.SetDataForPack(
                    SongCore.Loader.CustomLevelsPack,
                    true,
                    nav._showPracticeButtonInDetailView,
                    string.IsNullOrEmpty(nav._actionButtonTextInDetailView) ? "PLAY" : nav._actionButtonTextInDetailView,
                    true
                );
                yield return null;
            }

            if (nav != null)
                nav.SelectLevel(target);
            if (view != null)
                view.SelectLevel(target);

            yield return null;

            var activeDetail = Active<StandardLevelDetailViewController>().FirstOrDefault();
            if (activeDetail?.beatmapLevel == null ||
                !string.Equals(activeDetail.beatmapLevel.levelID, target.levelID, System.StringComparison.OrdinalIgnoreCase))
            {
                _siraLog.Warn($"SelectLevel completed for {target.levelID}, but detail view shows '{activeDetail?.beatmapLevel?.levelID ?? "null"}'.");
            }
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
