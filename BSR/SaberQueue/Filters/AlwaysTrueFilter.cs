using SaberQueue.Interfaces;
using SaberQueue.Models;
using System.Threading.Tasks;

namespace SaberQueue.Filters
{
    internal class AlwaysTrueFilter : IRequestFilter<Map>
    {
        public Task<FilterResult> Resolve(Map subject, RequestEventArgs requestData)
        {
            return Task.FromResult(new FilterResult(true));
        }
    }
}