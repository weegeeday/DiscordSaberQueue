using SaberQueue.Models;
using System.Threading.Tasks;

namespace SaberQueue.Interfaces
{
    public interface IRequestFilter<T> where T : notnull
    {
        Task<FilterResult> Resolve(T subject, RequestEventArgs requestData);
    }
}