using IPA.Utilities;
using Legato.Beatmaps;
using SiraUtil.Logging;
using SiraUtil.Web;
using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using static SaberQueue.Models.Map;

namespace SaberQueue.Managers
{
    internal class SaberQueueLevelManager
    {
        private readonly SiraLog _siraLog;
        private readonly IHttpService _httpService;
        private readonly BeatmapLevelsModel _beatmapLevelsModel;

        public SaberQueueLevelManager(SiraLog siraLog, IHttpService httpService, BeatmapLevelsModel beatmapLevelsModel)
        {
            _siraLog = siraLog;
            _httpService = httpService;
            _beatmapLevelsModel = beatmapLevelsModel;
        }

        public BeatmapLevel? TryGetLevel(string hash, State state)
        {
            var levelId = $"custom_level_{hash.ToUpperInvariant()}";
            var level = _beatmapLevelsModel.GetLoadedBeatmapLevels().FirstOrDefault(l =>
                state != State.Published
                    ? l.levelID.StartsWith(levelId, StringComparison.OrdinalIgnoreCase)
                    : l.levelID.Equals(levelId, StringComparison.OrdinalIgnoreCase));

            if (level == null)
                level = SongCore.Loader.GetLevelByHash(hash);

            return level;
        }

        public async Task<BeatmapLevel?> DownloadLevel(string name, string hash, string url, State state, CancellationToken token, IProgress<float>? downloadProgress = null)
        {
            var response = await _httpService.GetAsync(url, downloadProgress, token);
            if (!response.Successful)
            {
                _siraLog.Error(response.Code);
                return null;
            }

            var extractPath = await ExtractZipAsync(
                await response.ReadAsByteArrayAsync(),
                name,
                state == State.Published
                    ? CustomLevelPathHelper.customLevelsDirectoryPath
                    : Path.Combine(Application.dataPath, "CustomWIPLevels"));

            if (string.IsNullOrEmpty(extractPath))
                return null;

            await UnityGame.SwitchToMainThreadAsync();
            if (!await SongCore.Loader.Instance.RefreshSongsAsync(false, TimeSpan.FromSeconds(30), token))
            {
                _siraLog.Warn($"Timed out waiting for SongCore to load {name}.");
                return null;
            }

            await UnityGame.SwitchToMainThreadAsync();
            await Task.Yield();
            return TryGetLevel(hash, state);
        }

        private async Task<string> ExtractZipAsync(byte[] zip, string name, string customSongsPath, bool overwrite = false)
        {
            try
            {
                string regexSearch = new string(Path.GetInvalidFileNameChars()) + new string(Path.GetInvalidPathChars());
                Regex r = new Regex(string.Format("[{0}]", Regex.Escape(regexSearch)));

                string basePath = r.Replace(name, "");
                string path = Path.Combine(customSongsPath, basePath);
                if (!overwrite && Directory.Exists(path))
                {
                    int pathNum = 1;
                    while (Directory.Exists(path + $" ({pathNum})")) ++pathNum;
                    path += $" ({pathNum})";
                }
                Directory.CreateDirectory(path);

                await Task.Run(() =>
                {
                    using var zipStream = new MemoryStream(zip);
                    using var archive = new ZipArchive(zipStream, ZipArchiveMode.Read);
                    var fullRoot = Path.GetFullPath(path) + Path.DirectorySeparatorChar;
                    foreach (var entry in archive.Entries)
                    {
                        if (string.IsNullOrEmpty(entry.Name))
                            continue;

                        var entryPath = Path.GetFullPath(Path.Combine(path, entry.FullName));
                        if (!entryPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
                            continue;

                        var entryDir = Path.GetDirectoryName(entryPath);
                        if (!string.IsNullOrEmpty(entryDir))
                            Directory.CreateDirectory(entryDir);

                        if (overwrite || !File.Exists(entryPath))
                            entry.ExtractToFile(entryPath, overwrite);
                    }
                }).ConfigureAwait(false);

                return path;
            }
            catch (Exception e)
            {
                _siraLog.Error(e);
                return "";
            }
        }
    }
}
