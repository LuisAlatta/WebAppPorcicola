import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ModalDialog} from './ModalDialog';
import {activateWaitingWorker, observeWaitingWorker} from '../utils/pwaUpdate';
import {IconDownload, IconRefreshCw, IconX, IconAlertCircle, IconCheck, IconClock, IconTrash} from './icons';
import {
  PWA_INSTALL_READY_EVENT,
  PWA_INSTALLED_EVENT,
  type InstallPrompt,
} from '../utils/pwa';
import {
  discardOfflineItem,
  getOfflineSnapshot,
  retryConflictItem,
  subscribeOffline,
  syncOfflineQueue,
} from '../utils/offline';
import {formatDateTime} from '../utils/format';

export function PwaControls() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [snoozed, setSnoozed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const [queueOpen, setQueueOpen] = useState(false);
  const [dismissedSyncMsg, setDismissedSyncMsg] = useState<string | null>(null);
  const updatingRef = useRef(false);
  const updateButtonRef = useRef<HTMLButtonElement>(null);
  const offline = useSyncExternalStore(subscribeOffline, getOfflineSnapshot, getOfflineSnapshot);

  useEffect(() => {
    const prompt = (event: Event) => {
      event.preventDefault();
      window.__pwaInstallPrompt = event as InstallPrompt;
      window.dispatchEvent(new CustomEvent(PWA_INSTALL_READY_EVENT));
    };
    const installed = () => {
      window.__pwaInstallPrompt = null;
      window.dispatchEvent(new CustomEvent(PWA_INSTALLED_EVENT));
    };
    window.addEventListener('beforeinstallprompt', prompt);
    window.addEventListener('appinstalled', installed);

    let registration: ServiceWorkerRegistration | undefined;
    let stopObserving: (() => void) | undefined;
    let cancelled = false;
    if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((result) => {
        if (cancelled) return;
        registration = result;
        stopObserving = observeWaitingWorker(result, navigator.serviceWorker, (worker) => {
          setWaiting((previous) => {
            if (worker && worker !== previous) setSnoozed(false);
            return worker;
          });
          if (!worker) setConfirmUpdate(false);
        });
      }).catch(() => undefined);
    }
    const refresh = () => {
      if (document.visibilityState === 'visible') void registration?.update().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      cancelled = true;
      stopObserving?.();
      window.removeEventListener('beforeinstallprompt', prompt);
      window.removeEventListener('appinstalled', installed);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, []);

  const performUpdate = async () => {
    if (!waiting || updatingRef.current) return;
    updatingRef.current = true;
    setUpdating(true);
    setUpdateError('');
    setConfirmUpdate(false);
    try {
      await activateWaitingWorker(waiting, navigator.serviceWorker);
      window.location.reload();
    } catch {
      setUpdateError('No se pudo completar la actualización. Inténtalo de nuevo.');
      updatingRef.current = false;
      setUpdating(false);
    }
  };

  const dismissUpdate = () => {
    setConfirmUpdate(false);
    setSnoozed(true);
    window.requestAnimationFrame(() => updateButtonRef.current?.focus());
  };

  const showUpdateToast = Boolean((waiting && !snoozed) || updating || updateError);
  const visibleSyncMsg = offline.lastSyncMessage && offline.lastSyncMessage !== dismissedSyncMsg ? offline.lastSyncMessage : null;
  const showOfflineBar = !offline.online
    || offline.usingCachedData
    || offline.pendingCount > 0
    || offline.conflictCount > 0
    || offline.syncing
    || Boolean(visibleSyncMsg);

  if (!showUpdateToast && !showOfflineBar && !confirmUpdate && !queueOpen) return null;

  const offlineTone = offline.conflictCount > 0
    ? 'danger'
    : !offline.online || offline.usingCachedData || offline.pendingCount > 0
      ? 'warning'
      : 'success';

  const offlineHeading = offline.syncing
    ? 'Sincronizando registros pendientes…'
    : offline.conflictCount > 0
      ? `${offline.conflictCount} registro(s) requieren revisión`
      : !offline.online
        ? 'Modo sin internet'
        : offline.usingCachedData
          ? 'Señal débil · mostrando datos guardados'
          : offline.pendingCount > 0
            ? `${offline.pendingCount} registro(s) pendientes por enviar`
            : 'Sincronización completada';

  const offlineDetail = visibleSyncMsg
    ?? (!offline.online
      ? offline.pendingCount > 0
        ? `Tienes ${offline.pendingCount} registro(s) guardados en este dispositivo. Se enviarán automáticamente al volver la señal.`
        : 'Puedes consultar tus datos descargados y guardar registros; se enviarán solos al volver la señal.'
      : offline.usingCachedData
        ? 'Trabajando con copia local mientras vuelve la señal estable.'
        : offline.pendingCount > 0
          ? 'Ya tienes señal. Pulsa Sincronizar para enviar tus cambios ahora.'
          : '');

  return (
    <>
      {showOfflineBar && (
        <aside aria-label="Estado de conexión y sincronización" className={`offline-status-bar is-${offlineTone}`} role="status">
          <span className="offline-status-icon" aria-hidden="true">
            {offline.syncing
              ? <IconRefreshCw size={18} className="spinner-icon" />
              : offlineTone === 'success'
                ? <IconCheck size={18} />
                : offline.pendingCount > 0 && offline.online
                  ? <IconClock size={18} />
                  : <IconAlertCircle size={18} />}
          </span>
          <div className="offline-status-copy">
            <strong>{offlineHeading}</strong>
            {offlineDetail && <span>{offlineDetail}</span>}
          </div>
          <div className="offline-status-actions">
            {offline.online && offline.pendingCount > 0 && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={offline.syncing}
                onClick={() => void syncOfflineQueue()}
              >
                <IconRefreshCw size={14} className={offline.syncing ? 'spinner-icon' : ''} />
                <span>{offline.syncing ? 'Enviando…' : 'Sincronizar'}</span>
              </button>
            )}
            {offline.items.length > 0 && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setQueueOpen(true)}
              >
                <span>Ver cola ({offline.items.length})</span>
              </button>
            )}
            {offlineTone === 'success' && visibleSyncMsg && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="Cerrar aviso de sincronización"
                onClick={() => setDismissedSyncMsg(visibleSyncMsg)}
              >
                <IconX size={14} />
              </button>
            )}
          </div>
        </aside>
      )}

      {queueOpen && (
        <ModalDialog labelledBy="offline-queue-dialog-title" onDismiss={() => setQueueOpen(false)}>
          <h4 id="offline-queue-dialog-title" className="text-lg font-bold mb-2">Registros guardados en este dispositivo</h4>
          <p className="text-sm text-muted mb-3">
            Los registros pendientes se envían automáticamente en orden al recuperar conexión, sin duplicarse.
          </p>
          {offline.items.length === 0 ? (
            <p className="text-sm text-muted mb-4">No quedan registros pendientes.</p>
          ) : (
            <ul className="offline-queue-list">
              {offline.items.map((item) => (
                <li key={item.id} className={`offline-queue-item is-${item.status}`}>
                  <div className="offline-queue-item-head">
                    <strong>{item.label}</strong>
                    <span className="text-xs text-muted">{formatDateTime(item.createdAt)}</span>
                  </div>
                  {item.error && <p className="text-xs text-danger">{item.error}</p>}
                  <div className="offline-queue-item-actions">
                    {item.status === 'conflict' && (
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={offline.syncing || !offline.online}
                        onClick={() => void retryConflictItem(item.id)}
                      >
                        <IconRefreshCw size={14} />
                        <span>Reintentar</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm text-danger"
                      disabled={offline.syncing}
                      onClick={() => void discardOfflineItem(item.id)}
                    >
                      <IconTrash size={14} />
                      <span>Descartar</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="form-actions form-actions-sticky mt-4">
            <button type="button" className="btn btn-outline" onClick={() => setQueueOpen(false)} data-action="back">
              Cerrar
            </button>
            {offline.online && offline.pendingCount > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={offline.syncing}
                onClick={() => void syncOfflineQueue()}
              >
                <IconRefreshCw size={15} className={offline.syncing ? 'spinner-icon' : ''} />
                <span>{offline.syncing ? 'Sincronizando…' : 'Sincronizar ahora'}</span>
              </button>
            )}
          </div>
        </ModalDialog>
      )}

      {showUpdateToast && !confirmUpdate && (
        <aside aria-label="Actualización disponible" className="pwa-update-toast">
          <span className="pwa-update-icon" aria-hidden="true">{updateError ? <IconAlertCircle size={22} /> : <IconRefreshCw size={22} className={updating ? 'spinner-icon' : ''} />}</span>
          <div className="pwa-update-copy" role="status"><strong>{updating ? 'Actualizando aplicación…' : updateError ? 'Actualización pendiente' : 'Nueva versión disponible'}</strong><span>{updateError || (updating ? 'Espera mientras se carga la nueva versión.' : 'Guarda tus formularios antes de actualizar.')}</span></div>
          <button
            ref={updateButtonRef}
            type="button"
            disabled={updating || !waiting}
            className="btn btn-primary inline-flex items-center justify-center gap-2"
            onClick={() => setConfirmUpdate(true)}
          >
            <IconDownload size={16} /><span>{updating ? 'Actualizando…' : 'Actualizar'}</span>
          </button>
        </aside>
      )}

      {confirmUpdate && (
        <ModalDialog labelledBy="pwa-update-dialog-title" onDismiss={dismissUpdate}>
          <h4 id="pwa-update-dialog-title" className="text-lg font-bold mb-2">Actualizar Aplicación</h4>
          <p className="text-sm text-muted mb-4">
            La actualización recargará la página para cargar la versión más reciente. Guarda tus formularios pendientes antes de continuar. ¿Deseas recargar ahora?
          </p>
          <div className="form-actions form-actions-sticky pwa-dialog-actions">
            <button type="button" className="btn btn-outline inline-flex items-center justify-center gap-2" onClick={dismissUpdate}><IconX size={16} /><span>Más tarde</span></button>
            <button type="button" className="btn btn-primary inline-flex items-center justify-center gap-2" onClick={performUpdate}><IconRefreshCw size={16} /><span>Actualizar ahora</span></button>
          </div>
        </ModalDialog>
      )}
    </>
  );
}
