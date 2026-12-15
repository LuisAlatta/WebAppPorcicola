import React, { lazy, Suspense, useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Perfil, Vista } from './types';
import { Navbar } from './components/Navbar';
import { PwaControls } from './components/PwaControls';
import { clearOperationAttempts } from './utils/operations';
import { BocetoLogin, migrateRememberedUsername } from './components/BocetoLogin';
import { MenuPrincipal } from './components/MenuPrincipal';
import { BottomNav } from './components/BottomNav';
import { SelectorGalpones } from './components/SelectorGalpones';
import { installBarnScopeFetch, setSelectedBarnIds } from './utils/barn-scope';
import { installOfflineSupport, warmOfflineCache } from './utils/offline';
import { ModuloAdministracion } from './components/ModuloAdministracion';
import { ModuloConfiguracion } from './components/ModuloConfiguracion';
import { ModuloInventario } from './components/ModuloInventario';
import { ModuloReproduccion } from './components/ModuloReproduccion';
import { ModuloAlimentacion } from './components/ModuloAlimentacion';
import { ModuloSanidad } from './components/ModuloSanidad';
import { ModuloAlertas } from './components/ModuloAlertas';
import { SessionState } from './components/SessionState';
import { DataState } from './components/DataState';
import { BarnScopeBar, ConfirmDialog, InlineAlert } from './components/ui';
const ModuloFinanzas = lazy(() => import('./components/ModuloFinanzas').then(module => ({default:module.ModuloFinanzas})));
const ModuloAnimales = lazy(() => import('./components/ModuloAnimales').then(module => ({default:module.ModuloAnimales})));
const ModuloReportes = lazy(() => import('./components/ModuloReportes').then(module => ({default:module.ModuloReportes})));
import './style.css';
import './pwa.css';

function getInitialView(): Vista {
  if (typeof window !== 'undefined') {
    const path = window.location.pathname;
    if (path === '/galpones') return 'galpones';
    if (path === '/listado') return 'listado';
    if (path === '/animales') return 'animales';
    if (path === '/reproduccion') return 'reproduccion';
    if (path === '/alta' || path === '/formulario') return 'formulario';
    if (path === '/detalle' || path.startsWith('/animal/')) return 'detalle';
    if (path === '/inventario') return 'inventario';
    if (path === '/alimentacion') return 'alimentacion';
    if (path === '/sanidad') return 'sanidad';
    if (path === '/alertas') return 'alertas';
    if (path === '/finanzas') return 'finanzas';
    if (path === '/reportes') return 'reportes';
    if (path === '/configuracion' || path === '/config') return 'configuracion';
    if (path === '/administracion' || path === '/admin') return 'administracion';
    if (path === '/login') return 'login';
    if (path === '/inicio' || path === '/') return 'inicio';
  }
  return 'inicio';
}

function App() {
  const [vistaActual, setVistaActual] = useState<Vista>(getInitialView);
  const [perfilActual, setPerfilActual] = useState<Perfil>('responsable');
  const [selectedAnimalId, setSelectedAnimalId] = useState<string>(() => {
    const match = typeof window !== 'undefined' ? window.location.pathname.match(/^\/animal\/(.+)$/) : null;
    if (!match) return '';
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return '';
    }
  });
  const [estaAutenticado, setEstaAutenticado] = useState<boolean>(false);
  const [estadoSesion,setEstadoSesion]=useState<'cargando'|'lista'|'error'>('cargando');
  const [usuarioActual, setUsuarioActual] = useState<string>('');
  const [logoutError,setLogoutError]=useState('');
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [barnSelection, setBarnSelection] = useState<{ ids: number[]; names: string[] }>({ ids: [], names: [] });
  const [choosingBarns, setChoosingBarns] = useState(false);
  const isAnimalView = ['animales', 'listado', 'formulario', 'detalle'].includes(vistaActual);
  const isGlobalAdminView = vistaActual === 'configuracion' || vistaActual === 'administracion';
  const animalBarnProps = { barnNames: barnSelection.names, onChangeBarns: () => setChoosingBarns(true) };
  const hasBarnSelection = barnSelection.ids.length > 0;

  useEffect(() => {
    migrateRememberedUsername();
    // Verificar si hay sesión activa en el servidor
    const verificarSesion = async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json() as { ok: boolean; user: { role: Perfil; username: string } };
          setPerfilActual(data.user.role);
          setUsuarioActual(data.user.username);
          setEstaAutenticado(true);
          setEstadoSesion('lista');
          void warmOfflineCache(data.user.role);
        } else if(res.status===401){
          setEstaAutenticado(false);
          setEstadoSesion('lista');
        } else {
          setEstadoSesion('error');
        }
      } catch {
        setEstaAutenticado(false);
        setEstadoSesion('error');
      }
    };
    verificarSesion();

    const handlePopState = () => {
      setVistaActual(getInitialView());
      const match=window.location.pathname.match(/^\/animal\/(.+)$/);
      if(match){try{setSelectedAnimalId(decodeURIComponent(match[1]));}catch{setSelectedAnimalId('');}}
    };
    const handleSpaNav = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail;
      if (!detail?.path || typeof window === 'undefined') return;
      window.history.pushState(null, '', detail.path);
      handlePopState();
      window.scrollTo({ top: 0, behavior: 'auto' });
    };
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('porcicola:navigate', handleSpaNav);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('porcicola:navigate', handleSpaNav);
    };
  }, []);

  const handleNavigate = (vista: Vista) => {
    setVistaActual(vista);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (typeof window !== 'undefined' && window.history) {
      let targetPath = '/';
      if (vista === 'galpones') targetPath = '/galpones';
      if (vista === 'listado') targetPath = '/listado';
      else if (vista === 'animales') targetPath = '/animales';
      else if (vista === 'reproduccion') targetPath = '/reproduccion';
      else if (vista === 'formulario') targetPath = '/alta';
      else if (vista === 'detalle') targetPath = `/animal/${selectedAnimalId}`;
      else if (vista === 'inventario') targetPath = '/inventario';
      else if (vista === 'alimentacion') targetPath = '/alimentacion';
      else if (vista === 'sanidad') targetPath = '/sanidad';
      else if (vista === 'alertas') targetPath = '/alertas';
      else if (vista === 'finanzas') targetPath = '/finanzas';
      else if (vista === 'reportes') targetPath = '/reportes';
      else if (vista === 'configuracion') targetPath = '/configuracion';
      else if (vista === 'administracion') targetPath = '/administracion';
      else if (vista === 'login') targetPath = '/login';
      else if (vista === 'inicio') targetPath = '/inicio';
      window.history.pushState(null, '', targetPath);
    }
  };

  const handleNavbarNavigate = (vista: Vista) => {
    if (choosingBarns) setChoosingBarns(false);
    handleNavigate(!hasBarnSelection && vista === 'inicio' ? 'galpones' : vista);
  };

  const handleLogin = (perfil: Perfil, username?: string) => {
    setSelectedBarnIds([]);
    setBarnSelection({ ids: [], names: [] });
    clearOperationAttempts();
    setPerfilActual(perfil);
    if (username) setUsuarioActual(username);
    setEstaAutenticado(true);
    setChoosingBarns(false);
    handleNavigate('galpones');
    void warmOfflineCache(perfil);
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError('');
    try {
      const response=await fetch('/api/auth/logout', { method: 'POST' });
      if(!response.ok)throw new Error('No se pudo cerrar la sesión. Vuelve a intentar.');
    } catch {
      setLogoutError('No se pudo cerrar la sesión en el servidor. Comprueba la conexión y vuelve a intentar.');
      setLoggingOut(false);
      setConfirmLogout(false);
      return;
    }
    clearOperationAttempts();
    setEstaAutenticado(false);
    setSelectedBarnIds([]);
    setBarnSelection({ ids: [], names: [] });
    setConfirmLogout(false);
    setLoggingOut(false);
    handleNavigate('login');
  };

  const renderVista = () => {
    if(estadoSesion==='cargando')return <SessionState state="loading" />;
    if(estadoSesion==='error')return <SessionState state="error" onAction={()=>window.location.reload()} />;
    if (!estaAutenticado || vistaActual === 'login') {
      return (
        <BocetoLogin
          onLogin={handleLogin}
        />
      );
    }

    if((vistaActual==='configuracion'||vistaActual==='administracion')&&perfilActual!=='administrador')return <SessionState state="denied" onAction={() => handleNavigate('inicio')} />;
    if (vistaActual === 'galpones' || choosingBarns || !barnSelection.ids.length) return <SelectorGalpones perfil={perfilActual} selected={barnSelection.ids} onContinue={(ids, names) => {
      setSelectedBarnIds(ids);
      setBarnSelection({ ids, names });
      setChoosingBarns(false);
      handleNavigate(vistaActual === 'galpones' ? 'inicio' : vistaActual);
      void warmOfflineCache(perfilActual, ids);
    }} />;
    switch (vistaActual) {
      case 'inicio':
        return (
          <MenuPrincipal
            perfil={perfilActual}
            usuario={usuarioActual}
            onNavigate={handleNavigate}
          />
        );
      case 'listado':
      case 'formulario':
        return <Suspense fallback={<DataState variant="loading" title="Cargando animales…" />}><ModuloAnimales perfil={perfilActual} {...animalBarnProps} /></Suspense>;
      case 'detalle':
        return <Suspense fallback={<DataState variant="loading" title="Cargando ficha…" />}><ModuloAnimales perfil={perfilActual} initialAnimalKey={selectedAnimalId} {...animalBarnProps} /></Suspense>;
      case 'inventario':
        return <ModuloInventario perfil={perfilActual} />;
      case 'alimentacion':
        return <ModuloAlimentacion perfil={perfilActual} />;
      case 'sanidad':
        return <ModuloSanidad perfil={perfilActual} />;
      case 'alertas':
        return <ModuloAlertas perfil={perfilActual} />;
      case 'finanzas':
        return <Suspense fallback={<DataState variant="loading" title="Cargando finanzas…" />}><ModuloFinanzas perfil={perfilActual} /></Suspense>;
      case 'reportes':
        return <Suspense fallback={<DataState variant="loading" title="Cargando reportes…" />}><ModuloReportes perfil={perfilActual} /></Suspense>;
      case 'animales':
        return <Suspense fallback={<DataState variant="loading" title="Cargando animales…" />}><ModuloAnimales perfil={perfilActual} {...animalBarnProps} /></Suspense>;
      case 'reproduccion':
        return <ModuloReproduccion perfil={perfilActual} />;
      case 'configuracion':
        return <ModuloConfiguracion />;
      case 'administracion':
        return (
          <ModuloAdministracion
            perfil={perfilActual}
            onNavigate={handleNavigate}
          />
        );
    }
  };

  return (
    <div className="app-shell">
      {estaAutenticado && vistaActual !== 'login' && (
        <Navbar
          vistaActual={!hasBarnSelection && vistaActual === 'inicio' ? 'galpones' : vistaActual}
          perfilActual={perfilActual}
          usuario={usuarioActual}
          onNavigate={handleNavbarNavigate}
          onLogout={() => setConfirmLogout(true)}
          onBack={choosingBarns && hasBarnSelection ? () => setChoosingBarns(false) : undefined}
          hideBack={!hasBarnSelection}
        />
      )}
      <PwaControls />
      {logoutError && <InlineAlert tone="error" onDismiss={() => setLogoutError('')}>{logoutError}</InlineAlert>}
      {confirmLogout && (
        <ConfirmDialog
          title="Cerrar sesión"
          description="Si tienes un formulario abierto sin guardar, se perderán los datos pendientes."
          confirmLabel="Cerrar sesión"
          busyLabel="Cerrando sesión…"
          busy={loggingOut}
          tone="danger"
          onConfirm={() => void handleLogout()}
          onDismiss={() => setConfirmLogout(false)}
        />
      )}

      <main className="main-content">
        {estaAutenticado && vistaActual !== 'login' && !choosingBarns && vistaActual !== 'galpones' && barnSelection.ids.length > 0 && !isAnimalView && !isGlobalAdminView && <BarnScopeBar names={barnSelection.names} onChangeBarns={() => setChoosingBarns(true)} />}
        {renderVista()}
      </main>

      {estaAutenticado && vistaActual !== 'login' && !choosingBarns && vistaActual !== 'galpones' && (
        <BottomNav
          hasSelection={barnSelection.ids.length > 0}
          vistaActual={vistaActual}
          perfilActual={perfilActual}
          onNavigate={handleNavigate}
        />
      )}
    </div>
  );
}

const rootElement = document.getElementById('root');
if (rootElement) {
  installOfflineSupport();
  installBarnScopeFetch();
  createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
export { App };
