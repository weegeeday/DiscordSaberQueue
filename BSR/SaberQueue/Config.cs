using IPA.Config.Stores;
using IPA.Config.Stores.Attributes;
using IPA.Config.Stores.Converters;
using SiraUtil.Converters;
using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;

[assembly: InternalsVisibleTo(GeneratedStore.AssemblyVisibilityTarget)]
namespace SaberQueue
{
    internal class Config
    {
        public event Action<Config>? Updated;

        [NonNullable, UseConverter(typeof(VersionConverter))]
        public virtual Hive.Versioning.Version Version { get; set; } = new Hive.Versioning.Version(0, 0, 0);

        public virtual string BaseUrl { get; set; } = "https://bsr.weegeeday.com";

        public virtual bool QueueOpened { get; set; } = true;

        [NonNullable, UseConverter(typeof(ListConverter<string>))]
        public virtual List<string> BannedSongs { get; set; } = new List<string>();

        [NonNullable, UseConverter(typeof(ListConverter<UserBan>))]
        public virtual List<UserBan> BannedUsers { get; set; } = new List<UserBan>();

        public virtual float SesssionLengthInHours { get; set; } = 6f;

        public virtual bool DoMapAge { get; set; }
        public virtual string MinimumAgeSerializable { get; set; } = new DateTime(2018, 5, 1).ToString();

        [Ignore]
        public DateTime MinimumAge
        {
            get => MinimumAgeSerializable != null ? DateTime.Parse(MinimumAgeSerializable) : new DateTime(2018, 5, 1);
            set => MinimumAgeSerializable = value.ToString();
        }

        public virtual bool DoMapRating { get; set; }
        public virtual float MiniumMapRating { get; set; } = 0.5f;

        public virtual bool DoMaxSongLength { get; set; }
        public virtual float MaxSongLengthInMinutes { get; set; } = 10;

        public virtual bool AllowAutoMappedSongs { get; set; }

        public virtual bool DoMinNJS { get; set; }
        public virtual bool DoMaxNJS { get; set; }
        public virtual float MinNJS { get; set; } = 10f;
        public virtual float MaxNJS { get; set; } = 20f;

        public virtual bool BlinkCherryForUnseenRequests { get; set; }

        public class UserBan
        {
            public virtual string ID { get; set; } = null!;
            public virtual bool Permanent { get; set; }
            public virtual string UntilSerializable { get; set; } = null!;

            [Ignore]
            public DateTime Until
            {
                get => UntilSerializable != null ? DateTime.Parse(UntilSerializable) : default;
                set => UntilSerializable = value.ToString();
            }
        }

        public virtual void Changed()
        {
            Updated?.Invoke(this);
        }
    }
}
