using SaberQueue.Models;
using System;

namespace SaberQueue.Interfaces
{
    public interface IRequestManager
    {
        event EventHandler<RequestEventArgs> SongSkipped;
        event EventHandler<RequestEventArgs> SongAccepted;
        event EventHandler<RequestEventArgs> SongRequested;

        public bool HasNewRequests { get; set; }

        void Remove(RequestEventArgs request);
        void MarkAsRead(RequestEventArgs request);
    }
}