using BeatSaberMarkupLanguage.Attributes;
using BeatSaberMarkupLanguage.Components;
using BeatSaberMarkupLanguage.ViewControllers;
using HMUI;
using SaberQueue.Interfaces;
using SaberQueue.Managers;
using SaberQueue.Models;
using SiraUtil.Logging;
using System;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using TMPro;
using Tweening;
using UnityEngine;
using UnityEngine.UI;
using Zenject;

namespace SaberQueue.UI
{
    [ViewDefinition("SaberQueue.Views.request-view.bsml")]
    [HotReload(RelativePathToLayout = @"..\Views\request-view.bsml")]
    internal class SaberQueueRequestView : BSMLAutomaticViewController, IDisposable
    {
        #region BSML Bindings

        [UIValue("detail-view")]
        private RequestDetailView _requestDetailView = null!;

        [UIValue("panel-view")]
        private RequestPanelView _requestPanelView = null!;

        [UIComponent("up-button")]
        protected readonly Button upButton = null!;

        [UIComponent("down-button")]
        protected readonly Button downButton = null!;

        [UIComponent("request-list")]
        protected readonly CustomListTableData requestList = null!;

        [UIComponent("top-panel")]
        protected readonly Backgroundable topPanelBackground = null!;

        [UIComponent("request-queue-text")]
        protected readonly CurvedTextMeshPro requestQueueText = null!;

        [UIComponent("room-code-text")]
        protected readonly CurvedTextMeshPro roomCodeText = null!;

        [UIComponent("connection-status-text")]
        protected readonly CurvedTextMeshPro connectionStatusText = null!;

        [UIComponent("copy-code-button")]
        protected readonly Button copyCodeButton = null!;

        [UIComponent("open-manage-button")]
        protected readonly Button openManageButton = null!;

        [UIComponent("session-button")]
        protected readonly Button sessionButton = null!;

        #endregion

        private bool _isDirty;
        private bool _isInHistory;
        private bool _lastQueueOpened;
        private Config _config = null!;
        private IDenier _denier = null!;
        private SiraLog _siraLog = null!;
        private IRequestManager _requestManager = null!;
        private SaberQueueRequestSource _saberQueueSource = null!;
        private RequestQueueService _requestQueueService = null!;
        private TweeningManager _tweeningManager = null!;
        private SaberQueueLevelManager _cherryLevelManager = null!;

        private RequestCellInfo? _lastSelectedCellInfo;
        private CancellationTokenSource? _downloadCancelSource;
        private CancellationTokenSource? _historyCancelSource;
        public event Action<BeatmapLevel>? SelectLevelRequested;

        private readonly Color _downloadButtonColor = new Color(0.5f, 0.5f, 0.5f);
        private readonly Color _openColor0 = new Color(0.217f, 0.782f, 0f);
        private readonly Color _openColor1 = new Color(0.065f, 0.239f, 0f);
        private readonly Color _closedColor0 = new Color(0.804f, 0.217f, 0.152f);
        private readonly Color _closedColor1 = new Color(0.652f, 0f, 0f);

        [Inject]
        protected void Construct(
            Config config,
            IDenier denier,
            SiraLog siraLog,
            DiContainer container,
            IRequestManager requestManager,
            SaberQueueRequestSource saberQueueSource,
            RequestQueueService requestQueueService,
            TimeTweeningManager tweeningManager,
            SaberQueueLevelManager cherryLevelManager)
        {
            _config = config;
            _denier = denier;
            _siraLog = siraLog;
            _requestManager = requestManager;
            _saberQueueSource = saberQueueSource;
            _requestQueueService = requestQueueService;
            _tweeningManager = tweeningManager;
            _cherryLevelManager = cherryLevelManager;

            _requestDetailView = container.Instantiate<RequestDetailView>();
            _requestPanelView = container.InstantiateComponent<RequestPanelView>(gameObject);

            _requestQueueService.Changed += RequestsChanged;
            _saberQueueSource.StateChanged += OnServerStateChanged;

            _requestPanelView.PlayButtonClicked += PlayButtonClicked;
            _requestPanelView.SkipButtonClicked += SkipButtonClicked;
            _requestPanelView.QueueButtonClicked += QueueButtonClicked;
            _requestPanelView.HistoryButtonClicked += HistoryButtonClicked;
            _requestPanelView.MoveUpButtonClicked += MoveUpButtonClicked;
            _requestPanelView.MoveDownButtonClicked += MoveDownButtonClicked;

            _requestDetailView.BanSongButtonClicked += BanSong;
            _requestDetailView.BanSessionButtonClicked += BanUserSession;
            _requestDetailView.BanForeverButtonClicked += BanUserForever;
        }

        protected override void DidActivate(bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling)
        {
            base.DidActivate(firstActivation, addedToHierarchy, screenSystemEnabling);
            if (_isDirty && !_isInHistory)
                ShowActiveRequests();
            UpdateSessionBar();
            _requestManager.HasNewRequests = false;
        }

        [UIAction("#post-parse")]
        protected void Parsed()
        {
            var tableView = requestList.GetTableView();
            var scroller = tableView._scrollView;

            scroller._pageUpButton = upButton;
            scroller._pageDownButton = downButton;

            var inst = requestList.GetSongListTableCellPrefab();
            if (inst == null)
            {
                inst = requestList.GetTableCell();
                requestList.SetSongListTableCellPrefab(inst);
            }
            var cellBackground = (ImageView)inst._backgroundImage;
            var cellCoverImage = (ImageView)inst._coverImage;

            cellBackground._skew = 0f;
            cellCoverImage._skew = 0f;
            cellCoverImage.SetVerticesDirty();
            cellBackground.SetVerticesDirty();
            upButton.SetSkew(0f);
            downButton.SetSkew(0f);
            copyCodeButton.SetSkew(0f);
            openManageButton.SetSkew(0f);
            sessionButton.SetSkew(0f);

            var songNameText = inst._songNameText;
            var authorNameText = inst._songAuthorText;
            songNameText.fontSizeMin = 1f;
            songNameText.fontSizeMax = 4f;
            songNameText.enableAutoSizing = true;
            songNameText.transform.localPosition = new Vector2(authorNameText.transform.position.x, songNameText.transform.localPosition.y);
            songNameText.fontStyle = FontStyles.Normal;
            authorNameText.fontStyle = FontStyles.Normal;

            var topBackground = (ImageView)topPanelBackground.GetBackground();
            topBackground._skew = 0f;
            topBackground.color = Color.white;
            topBackground.color0 = _config.QueueOpened ? _openColor0 : _closedColor0;
            topBackground.color1 = _config.QueueOpened ? _openColor1 : _closedColor1;
            topBackground.SetVerticesDirty();
            _lastQueueOpened = _config.QueueOpened;

            _requestPanelView.SetPlayButtonText("Play");
            _requestPanelView.SetPlayButtonInteractability(false);
            _requestPanelView.SetSkipButtonText("Skip");
            _requestPanelView.SetSkipButtonInteractability(false);
            _requestPanelView.SetMoveButtonsInteractability(false, false);
            _requestPanelView.SetPlayButtonColor(null);

            _requestDetailView.SetLoading();

            UpdateQueueColors();
            UpdateSessionBar();
            ShowActiveRequests();
        }

        [UIAction("copy-code-clicked")]
        protected void CopyCodeClicked()
        {
            if (string.IsNullOrEmpty(_saberQueueSource.RoomKey))
                return;

            GUIUtility.systemCopyBuffer = _saberQueueSource.RoomKey;
            connectionStatusText.text = "<color=#66FF66>Copied!</color>";
        }

        [UIAction("open-manage-clicked")]
        protected void OpenManageClicked()
        {
            if (string.IsNullOrEmpty(_saberQueueSource.ManageUrl))
                return;

            try
            {
                Process.Start(new ProcessStartInfo(_saberQueueSource.ManageUrl)
                {
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                _siraLog.Warn($"Failed to open manage URL: {ex.Message}");
            }
        }

        [UIAction("session-button-clicked")]
        protected void SessionButtonClicked()
        {
            if (_saberQueueSource.HasActiveSession)
                _ = _saberQueueSource.EndSessionAsync(closeOnServer: true);
            else
                _ = _saberQueueSource.StartSessionAsync();
        }

        [UIAction("selected-request")]
        protected void SelectedCell(TableView _, int index)
        {
            if (_downloadCancelSource != null)
            {
                _downloadCancelSource.Cancel();
                _requestPanelView.SetPlayButtonText("Play");
                _requestPanelView.SetPlayButtonColor(null);
            }

            var data = requestList.GetData();
            if (index < 0 || index >= data.Count)
                return;

            var request = (RequestCellInfo)data[index];

            float durationInSeconds = request.map.LatestVersion.Difficulties.Select(f => f.Seconds).FirstOrDefault();
            _lastSelectedCellInfo = request;
            _requestDetailView.SetData(
                request.map.Name,
                request.map.Uploader.Name,
                request.request,
                request.GetIcon(),
                (float)request.map.MapStats.Rating,
                durationInSeconds
            );

            if (_isInHistory)
            {
                _requestPanelView.SetSkipButtonText("Requeue");
                _requestPanelView.SetSkipButtonInteractability(request.request.ServerRequestId.HasValue);
                _requestPanelView.SetMoveButtonsInteractability(false, false);
            }
            else
            {
                _requestPanelView.SetSkipButtonText("Skip");
                _requestPanelView.SetSkipButtonInteractability(true);
                bool hasId = request.request.ServerRequestId.HasValue;
                _requestPanelView.SetMoveButtonsInteractability(hasId && index > 0, hasId && index < data.Count - 1);
            }

            var levelInstalled = _cherryLevelManager.TryGetLevel(request.map.LatestVersion.Hash, request.map.LatestVersion.State) != null;
            if (levelInstalled)
            {
                _requestPanelView.SetPlayButtonColor(null);
                _requestPanelView.SetPlayButtonText("Play");
                _requestPanelView.SetPlayButtonInteractability(true);
            }
            else
            {
                _requestPanelView.SetPlayButtonText("Download");
                _requestPanelView.SetPlayButtonColor(_downloadButtonColor);
                _requestPanelView.SetPlayButtonInteractability(true);
            }
        }

        private void PlayButtonClicked()
        {
            if (_lastSelectedCellInfo == null)
                return;

            var map = _lastSelectedCellInfo.map;
            BeatmapLevel? level = _cherryLevelManager.TryGetLevel(map.LatestVersion.Hash, map.LatestVersion.State);
            if (level != null)
            {
                ResetSubPanels();
                SelectLevelRequested?.Invoke(level);
                if (_isInHistory) HistoryButtonClicked();
                return;
            }

            if (_downloadCancelSource != null)
                _downloadCancelSource.Cancel();
            else
                _ = DownloadRequest(_lastSelectedCellInfo);
        }

        private async Task DownloadRequest(RequestCellInfo cell)
        {
            using var cancellationTokenSource = new CancellationTokenSource();
            _downloadCancelSource = cancellationTokenSource;
            var progress = new Progress<float>();
            progress.ProgressChanged += Progress_ProgressChanged;
            BeatmapLevel? level = null;
            _requestPanelView.SetPlayButtonText("Fetching...");
            try
            {
                level = await _cherryLevelManager.DownloadLevel($"{cell.map.Key} ({cell.map.MapMetadata.SongName} - {cell.map.Uploader.Name})", cell.map.LatestVersion.Hash, cell.map.LatestVersion.DownloadURL, cell.map.LatestVersion.State, cancellationTokenSource.Token, progress);
            }
            catch (OperationCanceledException) when (cancellationTokenSource.IsCancellationRequested)
            {
            }
            catch (Exception e)
            {
                _siraLog.Error(e);
            }
            if (ReferenceEquals(_downloadCancelSource, cancellationTokenSource))
                _downloadCancelSource = null;
            progress.ProgressChanged -= Progress_ProgressChanged;
            if (level != null)
            {
                // Stay in the request menu and flip the button to Play so the user enters song select when ready.
                _requestPanelView.SetPlayButtonText("Play");
                _requestPanelView.SetPlayButtonColor(null);
                _requestPanelView.SetPlayButtonInteractability(true);
            }
            else
            {
                _requestPanelView.SetPlayButtonText("Download");
                _requestPanelView.SetPlayButtonColor(_downloadButtonColor);
                _requestPanelView.SetPlayButtonInteractability(true);
            }
        }

        private void Progress_ProgressChanged(object sender, float value)
        {
            _requestPanelView.SetPlayButtonText($"Downloading...\n{string.Format("{0:0%}", value)}");
        }

        private void BanSong(RequestEventArgs request)
        {
            _denier.DenySong(request.Key);
            SkipButtonClicked();
        }

        private void BanUserSession(IRequester requester)
        {
            _denier.DenyUser(requester.ID, DateTime.Now.AddHours(_config.SesssionLengthInHours));
            RemoveUserFromQueue(requester);
            ResetSubPanels();
        }

        private void BanUserForever(IRequester requester)
        {
            _denier.DenyUser(requester.ID);
            RemoveUserFromQueue(requester);
            ResetSubPanels();
        }

        private void RemoveUserFromQueue(IRequester requester)
        {
            var requesters = _requestQueueService.Requests
                .Where(request => string.Equals(request.request.Requester.ID, requester.ID, StringComparison.OrdinalIgnoreCase))
                .ToArray();
            for (int i = 0; i < requesters.Length; i++)
                _requestManager.Remove(requesters[i].request);
            ResetSubPanels();
        }

        private void MoveUpButtonClicked()
        {
            if (_lastSelectedCellInfo?.request.ServerRequestId is long id && !_isInHistory)
                _ = _saberQueueSource.MoveRequestAsync(id, "up");
        }

        private void MoveDownButtonClicked()
        {
            if (_lastSelectedCellInfo?.request.ServerRequestId is long id && !_isInHistory)
                _ = _saberQueueSource.MoveRequestAsync(id, "down");
        }

        private void HistoryButtonClicked()
        {
            _ = HistoryButtonClickedAsync();
        }

        private async Task HistoryButtonClickedAsync()
        {
            _historyCancelSource?.Cancel();
            _historyCancelSource?.Dispose();
            _historyCancelSource = null;

            _requestPanelView.SetHistoryButtonText(_isInHistory ? "History" : "Queue");
            requestList.GetTableView().SelectCellWithIdx(-1);
            ResetSubPanels();
            if (_isInHistory)
            {
                _isInHistory = false;
                _requestPanelView.SetSkipButtonText("Skip");
                requestQueueText.text = "Request Queue";
                ShowActiveRequests();
            }
            else
            {
                _isInHistory = true;
                _requestPanelView.SetSkipButtonText("Requeue");
                _historyCancelSource = new CancellationTokenSource();
                CancellationToken cancellationToken = _historyCancelSource.Token;
                requestList.GetData().Clear();
                requestList.GetTableView().ReloadData();
                requestQueueText.text = "History";

                foreach (var item in _saberQueueSource.PlayedItems.Take(20))
                {
                    try
                    {
                        var requestTime = item.RequestedAt > 0
                            ? DateTimeOffset.FromUnixTimeMilliseconds(item.RequestedAt).LocalDateTime
                            : DateTime.Now;
                        var requester = new GenericRequester(
                            string.IsNullOrEmpty(item.RequesterId) ? item.RequesterName : item.RequesterId,
                            string.IsNullOrEmpty(item.RequesterName) ? "Viewer" : item.RequesterName,
                            Power.None
                        );
                        var args = new RequestEventArgs(item.BsrKey, requester, requestTime, serverRequestId: item.Id);
                        var cell = await _requestQueueService.ResolveAsync(args, cancellationToken);
                        cancellationToken.ThrowIfCancellationRequested();
                        if (cell != null && _isInHistory)
                        {
                            requestList.GetData().Add(cell);
                            requestList.GetTableView().ReloadData();
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                    catch (Exception exception)
                    {
                        _siraLog.Error($"Failed to load played request {item.BsrKey}.");
                        _siraLog.Error(exception);
                    }
                }
            }
        }

        private void SkipButtonClicked()
        {
            if (_lastSelectedCellInfo == null)
                return;

            if (_isInHistory)
            {
                if (_lastSelectedCellInfo.request.ServerRequestId is long id)
                {
                    _ = _saberQueueSource.MarkPlayedAsync(id, false);
                    requestList.GetData().Remove(_lastSelectedCellInfo);
                    ResetSubPanels();
                }
                return;
            }

            _requestManager.Remove(_lastSelectedCellInfo.request);
            ResetSubPanels();
        }

        private void ResetSubPanels()
        {
            _requestDetailView.SetLoading();
            _requestPanelView.SetPlayButtonColor(null);
            _requestPanelView.SetPlayButtonText("Play");
            _requestPanelView.SetPlayButtonInteractability(false);
            _requestPanelView.SetSkipButtonInteractability(false);
            _requestPanelView.SetMoveButtonsInteractability(false, false);
            requestList.GetTableView().ReloadData();
            requestList.GetTableView().SelectCellWithIdx(-1);
            _lastSelectedCellInfo = null;
        }

        private void OnServerStateChanged()
        {
            UpdateSessionBar();
            if (topPanelBackground != null && _lastQueueOpened != _config.QueueOpened)
                UpdateQueueColors();
        }

        private void UpdateSessionBar()
        {
            if (roomCodeText == null)
                return;

            var hasSession = _saberQueueSource.HasActiveSession;
            roomCodeText.text = hasSession ? $"Room: <color=#FFFFFF>{_saberQueueSource.RoomKey}</color>" : "Room: <color=#888888>--------</color>";

            string statusColor = _saberQueueSource.Status switch
            {
                RoomConnectionStatus.Connected => "#66FF66",
                RoomConnectionStatus.Connecting => "#FFDD66",
                RoomConnectionStatus.Reconnecting => "#FFAA44",
                RoomConnectionStatus.Closed => "#FF6666",
                _ => "#AAAAAA"
            };
            connectionStatusText.text = $"<color={statusColor}>{_saberQueueSource.StatusMessage}</color>";

            copyCodeButton.interactable = hasSession;
            openManageButton.interactable = hasSession && !string.IsNullOrEmpty(_saberQueueSource.ManageUrl);

            var sessionButtonText = sessionButton.GetComponentInChildren<CurvedTextMeshPro>();
            if (sessionButtonText != null)
                sessionButtonText.text = hasSession ? "End Session" : "Start Session";
        }

        private void RequestsChanged()
        {
            if (_isActivated)
                _requestManager.HasNewRequests = false;

            if (_isInHistory || requestList == null)
            {
                _isDirty = true;
                return;
            }

            ShowActiveRequests();
        }

        private void ShowActiveRequests()
        {
            if (_isInHistory || requestList == null)
                return;

            var requests = _requestQueueService.Requests;
            var selectedRequestWasRemoved = _lastSelectedCellInfo != null
                && !requests.Any(item => ReferenceEquals(item.request, _lastSelectedCellInfo.request));

            var data = requestList.GetData();
            data.Clear();
            foreach (var request in requests)
                data.Add(request);
            requestList.GetTableView().ReloadData();
            _isDirty = false;

            if (selectedRequestWasRemoved)
            {
                ResetSubPanels();
            }
            else if (_lastSelectedCellInfo != null)
            {
                var idx = requests.ToList().FindIndex(item => ReferenceEquals(item.request, _lastSelectedCellInfo.request));
                if (idx >= 0)
                {
                    bool hasId = _lastSelectedCellInfo.request.ServerRequestId.HasValue;
                    _requestPanelView.SetMoveButtonsInteractability(hasId && idx > 0, hasId && idx < requests.Count - 1);
                }
            }
        }

        private void QueueButtonClicked()
        {
            _config.QueueOpened = !_config.QueueOpened;
            UpdateQueueColors();
            _ = _saberQueueSource.SetQueueOpenAsync(_config.QueueOpened);
        }

        private void UpdateQueueColors()
        {
            _lastQueueOpened = _config.QueueOpened;
            var topBackground = (ImageView)topPanelBackground.GetBackground();
            _requestPanelView.SetQueueButtonColor(_config.QueueOpened ? Color.green : Color.red);
            _requestPanelView.SetQueueButtonText(_config.QueueOpened ? "Close\nQueue" : "Open\nQueue");

            var startColor0 = topBackground._color0;
            var startColor1 = topBackground._color1;
            var endColor0 = _config.QueueOpened ? _openColor0 : _closedColor0;
            var endColor1 = _config.QueueOpened ? _openColor1 : _closedColor1;

            _tweeningManager.KillAllTweens(topPanelBackground);
            _tweeningManager.AddTween(new FloatTween(0f, 1f, val =>
            {
                topBackground.color0 = Color.Lerp(startColor0, endColor0, val);
                topBackground.color1 = Color.Lerp(startColor1, endColor1, val);
                topBackground.SetAllDirty();
            }, 0.5f, EaseType.InOutQuad), topPanelBackground);
        }

        public void Dispose()
        {
            _historyCancelSource?.Cancel();
            _historyCancelSource?.Dispose();
            _downloadCancelSource?.Cancel();
            _downloadCancelSource?.Dispose();

            _requestQueueService.Changed -= RequestsChanged;
            _saberQueueSource.StateChanged -= OnServerStateChanged;
            _requestPanelView.HistoryButtonClicked -= HistoryButtonClicked;
            _requestPanelView.QueueButtonClicked -= QueueButtonClicked;
            _requestPanelView.SkipButtonClicked -= SkipButtonClicked;
            _requestPanelView.PlayButtonClicked -= PlayButtonClicked;
            _requestPanelView.MoveUpButtonClicked -= MoveUpButtonClicked;
            _requestPanelView.MoveDownButtonClicked -= MoveDownButtonClicked;

            _requestDetailView.BanForeverButtonClicked -= BanUserForever;
            _requestDetailView.BanSessionButtonClicked -= BanUserSession;
            _requestDetailView.BanSongButtonClicked -= BanSong;
        }
    }
}
