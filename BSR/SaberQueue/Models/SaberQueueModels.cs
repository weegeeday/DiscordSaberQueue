using Newtonsoft.Json;
using System.Collections.Generic;

namespace SaberQueue.Models
{
    internal enum RoomConnectionStatus
    {
        Offline,
        Connecting,
        Connected,
        Reconnecting,
        Closed
    }

    internal sealed class CreateRoomResponse
    {
        [JsonProperty("key")]
        public string Key { get; set; } = string.Empty;

        [JsonProperty("secret")]
        public string Secret { get; set; } = string.Empty;

        [JsonProperty("manageUrl")]
        public string ManageUrl { get; set; } = string.Empty;

        [JsonProperty("expiresAt")]
        public long ExpiresAt { get; set; }
    }

    internal sealed class WsEnvelope
    {
        [JsonProperty("type")]
        public string Type { get; set; } = string.Empty;

        [JsonProperty("state")]
        public RoomState? State { get; set; }

        [JsonProperty("reason")]
        public string? Reason { get; set; }
    }

    internal sealed class RoomState
    {
        [JsonProperty("roomKey")]
        public string RoomKey { get; set; } = string.Empty;

        [JsonProperty("open")]
        public bool Open { get; set; } = true;

        [JsonProperty("closed")]
        public bool Closed { get; set; }

        [JsonProperty("cooldownSeconds")]
        public int CooldownSeconds { get; set; }

        [JsonProperty("maxPerUser")]
        public int MaxPerUser { get; set; }

        [JsonProperty("modConnected")]
        public bool ModConnected { get; set; }

        [JsonProperty("queue")]
        public List<QueueItem> Queue { get; set; } = new List<QueueItem>();
    }

    internal sealed class QueueItem
    {
        [JsonProperty("id")]
        public long Id { get; set; }

        [JsonProperty("bsrKey")]
        public string BsrKey { get; set; } = string.Empty;

        [JsonProperty("title")]
        public string Title { get; set; } = string.Empty;

        [JsonProperty("mapper")]
        public string Mapper { get; set; } = string.Empty;

        [JsonProperty("coverUrl")]
        public string? CoverUrl { get; set; }

        [JsonProperty("duration")]
        public double Duration { get; set; }

        [JsonProperty("bpm")]
        public double Bpm { get; set; }

        [JsonProperty("requesterId")]
        public string RequesterId { get; set; } = string.Empty;

        [JsonProperty("requesterName")]
        public string RequesterName { get; set; } = string.Empty;

        [JsonProperty("requestedAt")]
        public long RequestedAt { get; set; }

        [JsonProperty("position")]
        public int Position { get; set; }

        [JsonProperty("status")]
        public string Status { get; set; } = "queued";
    }

    internal sealed class InstalledModsPayload
    {
        [JsonProperty("noodle")]
        public bool Noodle { get; set; }

        [JsonProperty("chroma")]
        public bool Chroma { get; set; }

        [JsonProperty("mappingExtensions")]
        public bool MappingExtensions { get; set; }

        [JsonProperty("cinema")]
        public bool Cinema { get; set; }
    }
}
