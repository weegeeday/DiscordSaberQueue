using SaberQueue.Models;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace SaberQueue.Interfaces
{
    public interface IRequestHistory
    {
        Task<IEnumerable<CachedRequest>> History();
    }
}
