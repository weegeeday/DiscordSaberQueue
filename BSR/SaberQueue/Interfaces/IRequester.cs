using SaberQueue.Models;

namespace SaberQueue.Interfaces
{
    public interface IRequester
    {
        string ID { get; }
        string Username { get; }
        Power Elevation { get; }
    }
}