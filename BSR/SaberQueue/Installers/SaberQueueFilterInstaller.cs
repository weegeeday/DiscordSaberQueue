using SaberQueue.Filters;
using Zenject;

namespace SaberQueue.Installers
{
    internal class SaberQueueFilterInstaller : Installer
    {
        public override void InstallBindings()
        {
            Container.BindInterfacesTo<AlwaysTrueFilter>().AsSingle();
            Container.BindInterfacesTo<BannedUserFilter>().AsSingle();
            Container.BindInterfacesTo<BannedMapFilter>().AsSingle();
            Container.BindInterfacesTo<AutomappedFilter>().AsSingle();
            Container.BindInterfacesTo<LengthFilter>().AsSingle();
            Container.BindInterfacesTo<MapAgeFilter>().AsSingle();
            Container.BindInterfacesTo<RatingFilter>().AsSingle();
            Container.BindInterfacesTo<NJSFilter>().AsSingle();
        }
    }
}
