using SaberQueue.Interfaces;
using SaberQueue.Models;
using System.Threading.Tasks;

namespace SaberQueue.Filters
{
    internal class AlwaysFalseFilter : IRequestFilter<Map>
    {
        public async Task<FilterResult> Resolve(Map subject, RequestEventArgs requestData)
        {
            await Task.CompletedTask;
            return new FilterResult(false, "Sorry... [ALWAYS FALSE FILTER]");
        }
    }
}