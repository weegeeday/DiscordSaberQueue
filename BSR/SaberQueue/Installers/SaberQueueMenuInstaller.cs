using SaberQueue.UI;
using System;
using Zenject;

namespace SaberQueue.Installers
{
    internal class SaberQueueMenuInstaller : Installer
    {
        public override void InstallBindings()
        {
            Container.BindInterfacesAndSelfTo<ButtonManager>().AsSingle();
            Container.BindInterfacesTo<PlayedRequestTracker>().AsSingle();
            Container.Bind<OpenSettingsView>().FromNewComponentAsViewController().AsSingle();
            Container.Bind<SaberQueueSettingsView>().FromNewComponentAsViewController().AsSingle();
            Container.Bind<IInitializable>().To<SaberQueueFlowCoordinator>().FromNewComponentOnNewGameObject().AsSingle();
            Container.Bind(typeof(IDisposable), typeof(SaberQueueRequestView)).To<SaberQueueRequestView>().FromNewComponentAsViewController().AsSingle();
        }
    }
}