using SaberQueue.Models;
using System;
using System.Threading.Tasks;

namespace SaberQueue.Interfaces
{
    public interface ISaberQueueRequestSource
    {
        event EventHandler<RequestEventArgs>? SongRequested;
        event EventHandler<RequestEventArgs>? RequestCancelled;

        Task Run();
        Task Stop();
    }
}
