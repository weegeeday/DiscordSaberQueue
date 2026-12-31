using SaberQueue.Interfaces;
using SaberQueue.Managers;
using System;
using Zenject;

namespace SaberQueue.Installers
{
    internal class SaberQueueCoreInstaller : Installer
    {
        public override void InstallBindings()
        {
            Container.Bind(typeof(IDisposable), typeof(WebImageAsyncLoader)).To<WebImageAsyncLoader>().AsSingle();
            Container.BindInterfacesTo<RequestHistoryDatabase>().AsSingle();
            Container.BindInterfacesTo<SaberQueueRequestManager>().AsSingle();
            Container.BindInterfacesAndSelfTo<SaberQueueRequestSource>().AsSingle();
            Container.BindInterfacesAndSelfTo<RequestQueueService>().AsSingle();
            Container.Bind<IDenier>().To<SaberQueueDenylist>().AsSingle();
            Container.Bind<SaberQueueLevelManager>().AsSingle();
            Container.Bind<MapStore>().AsSingle();
            Container.Bind<RequestKeyResolver>().AsSingle();
        }
    }
}
