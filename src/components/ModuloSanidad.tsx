import { AnimalPicker } from './AnimalPicker';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowLeft,
  IconCalendar,
  IconCheck,
  IconEdit,
  IconPlus,
  IconRefreshCw,
  IconShield,
  IconX,
} from './icons';
import { farmToday, newOperationKey, fetchOperation } from '../utils/operations';
import { errorMessage, pluralize } from '../utils/format';
import type { Perfil } from '../types';
import { ModuloVacunas } from './ModuloVacunas';
import { ModalDialog } from './ModalDialog';
import { DataState } from './DataState';
import { ModuleTabs } from './ModuleTabs';
import {
  PageHeader,
  InlineAlert,
  KpiCard,
  StatusBadge,
  SectionCard,
  FormField,
  DataCardList,
  DataCard,
  DataCardHead,
  DataCardMeta,
  DataCardActions,
} from './ui';

interface HealthEvent {
  id: number;
  eventType: string;
  effectiveDate: string;
  product: string | null;
  productLot: string | null;
  dosage: number | null;
  dosageUnit: string | null;
  nextDueDate: string | null;
  withdrawalUntil: string | null;
  causeCode: string | null;
  observations: string | null;
  responsibleName: string;
  animalCode: string;
  barnName: string;
  locationCode: string | null;
  lotCode: string | null;
  stageCode: string;
}

interface Withdrawal {
  animalCode: string;
  product: string | null;
  withdrawalUntil: string;
  eventDate: string;
  barnName: string;
}

interface Upcoming {
  eventId: number;
  eventType: string;
  lastDate: string;
  nextDueDate: string;
  product: string;
  productLot: string | null;
  dosage: number;
  dosageUnit: string;
  animalCode: string;
  barnName: string;
  lotCode: string | null;
  responsibleName: string;
}

const types: Record<string, string> = {
  treatment: 'Tratamiento',
  deworming: 'Desparasitación',
  other: 'Otro evento',
  death: 'Muerte',
  vaccination: 'Vacunación',
};

export function ModuloSanidad({ perfil }: { perfil: Perfil }) {
  const canWrite = perfil === 'administrador' || perfil === 'veterinario';
  const [events, setEvents] = useState<HealthEvent[]>([]);
  const [alerts, setAlerts] = useState<Withdrawal[]>([]);
  const [upcoming, setUpcoming] = useState<Upcoming[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [form, setForm] = useState({
    eventType: 'treatment',
    effectiveDate: farmToday(),
    product: '',
    productLot: '',
    dosage: '',
    dosageUnit: 'ml',
    nextDueDate: '',
    withdrawalUntil: '',
    observations: '',
    reason: '',
  });
  const [section, setSection] = useState<'retiros' | 'vacunacion' | 'registro' | 'historial'>('retiros');
  const [editing, setEditing] = useState<HealthEvent | null>(null);
  const [showAnnulModal, setShowAnnulModal] = useState(false);
  const [operationKey, setOperationKey] = useState(() => newOperationKey('sanidad'));
  const [filter, setFilter] = useState({
    animalCode: '',
    product: '',
    lotCode: '',
    from: '',
    to: '',
  });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const formErrorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && section === 'registro') formErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [error, section]);
  const [notice, setNotice] = useState('');

  const hasActiveFilters = useMemo(
    () => Boolean(filter.animalCode || filter.product || filter.lotCode || filter.from || filter.to),
    [filter]
  );

  const clearFilters = () => {
    setFilter({ animalCode: '', product: '', lotCode: '', from: '', to: '' });
  };

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (filter.animalCode) params.set('animalCode', filter.animalCode);
    if (filter.product) params.set('product', filter.product);
    if (filter.lotCode) params.set('lotCode', filter.lotCode);
    if (filter.from) params.set('from', filter.from);
    if (filter.to) params.set('to', filter.to);

    const [er, wr, ur] = await Promise.all([
      fetch(`/api/health/events?${params}`),
      fetch(`/api/health/withdrawals?asOf=${farmToday()}`),
      fetch(`/api/health/upcoming?asOf=${farmToday()}`),
    ]);

    const [e, w, u] = (await Promise.all([er.json(), wr.json(), ur.json()])) as [
      { events?: HealthEvent[]; error?: string },
      { alerts?: Withdrawal[]; error?: string },
      { events?: Upcoming[]; error?: string }
    ];

    if (!er.ok || !wr.ok || !ur.ok) {
      throw new Error(e.error || w.error || u.error || 'No se pudo cargar sanidad');
    }

    setEvents(e.events ?? []);
    setAlerts(w.alerts ?? []);
    setUpcoming(u.events ?? []);
    setLoading(false);
  }, [filter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load().catch((err) => { setError(errorMessage(err, 'Error cargando sanidad')); setLoading(false); });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const update = (key: string, value: string) => setForm((old) => ({ ...old, [key]: value }));

  const startCorrection = (row: HealthEvent) => {
    setEditing(row);
    setSection('registro');
    setOperationKey(newOperationKey('sanidad-correccion'));
    setForm({
      eventType: row.eventType,
      effectiveDate: row.effectiveDate,
      product: row.product ?? '',
      productLot: row.productLot ?? '',
      dosage: String(row.dosage ?? ''),
      dosageUnit: row.dosageUnit ?? 'ml',
      nextDueDate: row.nextDueDate ?? '',
      withdrawalUntil: row.withdrawalUntil ?? '',
      observations: row.observations ?? '',
      reason: '',
    });
    setError('');
    setNotice('');
  };

  const save = async (annul = false) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const url = editing
        ? `/api/health/events/${editing.id}/${annul ? 'annul' : 'correction'}`
        : '/api/health/events';
      const res = await fetchOperation(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          dosage: Number(form.dosage),
          animalCodes: selected,
          operationKey,
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error || 'No se pudo guardar el evento');
      setNotice(
        annul
          ? 'Actuación anulada y registrada en auditoría.'
          : editing
          ? 'Actuación corregida y registrada en auditoría.'
          : 'Evento sanitario e historial de los animales guardados.'
      );
      setForm((old) => ({ ...old, product: '', productLot: '', dosage: '', observations: '', reason: '' }));
      setEditing(null);
      setOperationKey(newOperationKey('sanidad'));
      setSelected([]);
      await load();
      setSection('historial');
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar'));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void save();
  };

  return (
    <main className="module-container">
      {/* Encabezado del Módulo */}
      <PageHeader
        title="Sanidad"
        subtitle="Historial clínico, registro de tratamientos, dosificación de fármacos y control de retiros sanitarios."
        actions={
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy}
            onClick={() => { setLoading(true); void load().catch((err) => { setError(errorMessage(err, 'Error cargando sanidad')); setLoading(false); }); }}
            aria-label="Actualizar registros sanitarios"
          >
            <span className="inline-flex items-center justify-center gap-2 leading-none">
              <IconRefreshCw size={14} />
              <span>Actualizar registros</span>
            </span>
          </button>
        }
      />

      {/* Tablero Focal de Sanidad y Retiros */}
      <div className="grid-3 mb-4">
        <KpiCard
          label="Retiros vigentes"
          className={alerts.length > 0 ? 'border-l-4 border-warning' : undefined}
          icon={<IconShield size={16} className={alerts.length > 0 ? 'text-warning' : 'text-success'} />}
          value={loading ? '…' : alerts.length}
          detail={
            <span className={loading ? 'text-muted' : alerts.length > 0 ? 'text-warning font-semibold' : 'text-success'}>
              {loading
                ? 'Verificando retiros vigentes…'
                : alerts.length > 0
                ? pluralize(alerts.length, 'animal restringido', 'animales restringidos')
                : 'Inocuidad 100% · Sin restricciones'}
            </span>
          }
        />
        <KpiCard
          label="Actuaciones próximas"
          icon={<IconCalendar size={16} className="text-primary" />}
          value={upcoming.length}
          detail={upcoming.length > 0 ? 'Dosis y tratamientos agendados' : 'Sin pendientes programados'}
        />
        <KpiCard
          label="Historial clínico"
          icon={<IconActivity size={16} className="text-body" />}
          value={events.length}
          detail="Actuaciones trazables registradas"
        />
      </div>

      {error && section !== 'registro' && <InlineAlert tone="error" onDismiss={() => setError('')}>{error}</InlineAlert>}
      {notice && <InlineAlert tone="success" onDismiss={() => setNotice('')} autoDismissMs={6000}>{notice}</InlineAlert>}

      <ModuleTabs
        label="Secciones del módulo de sanidad"
        active={section}
        onChange={setSection}
        columns={2}
        tabs={[
          { id: 'retiros', label: 'Retiros y Pendientes', icon: <IconShield size={14} />, count: alerts.length },
          { id: 'vacunacion', label: 'Plan Sanitario y Vacunas', icon: <IconCalendar size={14} /> },
          ...(canWrite
            ? [{ id: 'registro', label: editing ? 'Editar actuación' : 'Registrar tratamiento', icon: <IconPlus size={14} /> }]
            : []),
          { id: 'historial', label: 'Historial clínico', icon: <IconActivity size={14} />, count: events.length },
        ]}
      />

      {section === 'vacunacion' && (
        <ModuloVacunas perfil={perfil} />
      )}

      {section === 'retiros' && (
        <>
          {/* Periodo de Retiro Vigente */}
      <SectionCard
        title="Periodo de retiro vigente"
        subtitle="Los animales listados no pueden registrarse como vendidos ni faenados hasta la fecha indicada por inocuidad del fármaco."
      >
        {loading ? (
          <DataState variant="loading" title="Verificando retiros vigentes…" />
        ) : alerts.length === 0 ? (
          <DataState
            variant="empty"
            title="Inocuidad alimentaria garantizada"
            description="No hay retiros vigentes a la fecha. Ningún lote o animal presenta restricciones sanitarias para faenado o venta."
            icon={<IconShield size={28} className="text-success" />}
          />
        ) : (
          <DataCardList label="Periodo de retiro vigente" grid>
            {alerts.map((row, index) => (
              <DataCard key={`${row.animalCode}-${row.eventDate}-${index}`} state="inactive">
                <DataCardHead
                  title={<span className="font-mono">{row.animalCode}</span>}
                  subtitle={row.barnName}
                  badge={
                    <StatusBadge tone="warning" className="tabular-nums font-mono">
                      <IconCalendar size={12} />
                      <span>{row.withdrawalUntil}</span>
                    </StatusBadge>
                  }
                />
                <DataCardMeta items={[
                  { label: 'Fármaco / Producto', value: row.product ?? 'Sin producto' },
                  { label: 'Fecha aplicación', value: row.eventDate, className: 'font-mono tabular-nums' },
                ]} />
              </DataCard>
            ))}
          </DataCardList>
        )}
      </SectionCard>

      {/* Próximas Actuaciones */}
      <SectionCard
        title="Próximas actuaciones sanitarias"
        subtitle="Tratamientos, desparasitaciones y aplicaciones programadas pendientes de ejecución."
      >
        {upcoming.length === 0 ? (
          <DataState
            variant="empty"
            title="Actuaciones sanitarias al día"
            description="No hay actuaciones programadas pendientes a la fecha en la granja."
            icon={<IconCalendar size={28} className="text-primary" />}
          />
        ) : (
          <DataCardList label="Próximas actuaciones sanitarias" grid>
            {upcoming.map((row, index) => (
              <DataCard key={`${row.eventId}-${row.animalCode}-${index}`}>
                <DataCardHead
                  title={<span className="font-mono">{row.animalCode}</span>}
                  subtitle={`${row.barnName}${row.lotCode ? ` · ${row.lotCode}` : ''}`}
                  badge={
                    <StatusBadge tone="outline" className="tabular-nums font-mono">
                      <IconCalendar size={12} />
                      <span>{row.nextDueDate}</span>
                    </StatusBadge>
                  }
                />
                <DataCardMeta items={[
                  { label: 'Fármaco y lote', value: `${row.product}${row.productLot ? ` · Lote ${row.productLot}` : ''}` },
                  { label: 'Dosis', value: `${row.dosage} ${row.dosageUnit}`, className: 'font-mono tabular-nums' },
                  { label: 'Responsable', value: row.responsibleName },
                ]} />
              </DataCard>
            ))}
          </DataCardList>
        )}
      </SectionCard>
    </>
  )}

  {/* Formulario de Registro o Corrección Sanitaria */}
  {section === 'registro' && canWrite && (
    <section className="card" id="corregir-sanidad">
      <div className="card-header flex-wrap gap-2 justify-between">
        <div>
          <h2>{editing ? 'Corregir o anular actuación sanitaria' : 'Registrar tratamiento o actuación sanitaria'}</h2>
          <p className="text-xs text-muted mt-0.5">
            El profesional responsable queda registrado automáticamente en el historial.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => setSection('retiros')}
          aria-label="Volver a retiros y pendientes"
          data-action="back"
        >
          <span className="inline-flex items-center justify-center gap-2 leading-none">
            <IconArrowLeft size={14} />
            <span>Volver a retiros</span>
          </span>
        </button>
      </div>

          <form className="form-stack" onSubmit={submit}>
            <div className="grid-2">
              <FormField label="Tipo de evento" htmlFor="health-event-type">
                <select
                  id="health-event-type"
                  className="form-select"
                  value={form.eventType}
                  onChange={(e) => update('eventType', e.target.value)}
                >
                  {Object.entries(types)
                    .filter(([key]) => ['treatment', 'deworming', 'other'].includes(key))
                    .map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                </select>
              </FormField>

              <FormField label="Fecha efectiva" htmlFor="health-effective-date">
                <input
                  id="health-effective-date"
                  type="date"
                  className="form-input"
                  max={farmToday()}
                  required
                  value={form.effectiveDate}
                  onChange={(e) => update('effectiveDate', e.target.value)}
                />
              </FormField>
            </div>

            <div className="card-subtle p-3 rounded border border-border flex flex-col gap-2">
              <p className="text-xs text-body m-0">
                <strong>¿Buscas programar automáticamente vacunas, desparasitaciones o vitaminas?</strong>{' '}
                Este formulario es solo para registrar una aplicación puntual hecha en una fecha fija. Para crear reglas automáticas por días desde confirmación de preñez, servicio, nacimiento o generales, usa el <strong>Plan Sanitario y Vacunas</strong>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setSection('vacunacion')}>
                  <span className="inline-flex items-center justify-center gap-2 leading-none">
                    <IconCalendar size={14} />
                    <span>Ir a Plan Sanitario automático</span>
                  </span>
                </button>
                {perfil !== 'veterinario' && (
                  <a href="/animales" className="text-xs text-primary font-semibold underline" onClick={(event) => { event.preventDefault(); window.dispatchEvent(new CustomEvent('porcicola:navigate', { detail: { path: '/animales' } })); }}>
                    Registrar una muerte (desde ficha del animal)
                  </a>
                )}
              </div>
            </div>

            {editing ? (
              <p className="text-xs text-muted card-subtle p-2.5 rounded">
                Editando actuación de <strong>{editing.animalCode}</strong>. La corrección o anulación se aplicará a todos los animales de esta actuación grupal. El registro anterior se conserva en auditoría.
              </p>
            ) : (
              <FormField>
                <AnimalPicker label="Animales aplicables" searchLabel="Buscar animales para tratamiento" multiple required activeOnly preferIdRef value={selected} onChange={setSelected} />
              </FormField>
            )}

            <div className="grid-2">
              <FormField label="Producto / medicamento" htmlFor="health-product">
                <input
                  id="health-product"
                  className="form-input"
                  required
                  maxLength={160}
                  value={form.product}
                  onChange={(e) => update('product', e.target.value)}
                />
              </FormField>

              <FormField label="Lote del producto (opcional)" htmlFor="health-product-lot">
                <input
                  id="health-product-lot"
                  className="form-input"
                  maxLength={80}
                  value={form.productLot}
                  onChange={(e) => update('productLot', e.target.value)}
                />
              </FormField>
            </div>

            <div className="grid-2">
              <FormField label="Dosis por animal" htmlFor="health-dosage">
                <input
                  id="health-dosage"
                  type="number"
                  inputMode="decimal"
                  min="0.001"
                  step="0.001"
                  className="form-input"
                  required
                  value={form.dosage}
                  onChange={(e) => update('dosage', e.target.value)}
                />
              </FormField>

              <FormField label="Unidad de dosis" htmlFor="health-dosage-unit">
                <input
                  id="health-dosage-unit"
                  className="form-input"
                  required
                  maxLength={30}
                  value={form.dosageUnit}
                  onChange={(e) => update('dosageUnit', e.target.value)}
                />
              </FormField>
            </div>

            <div className="grid-2">
              <FormField label="Próxima aplicación (opcional)" htmlFor="health-next-due-date">
                <input
                  id="health-next-due-date"
                  type="date"
                  className="form-input"
                  min={form.effectiveDate}
                  value={form.nextDueDate}
                  onChange={(e) => update('nextDueDate', e.target.value)}
                />
              </FormField>

              <FormField label="Fin del retiro (opcional)" htmlFor="health-withdrawal-until">
                <input
                  id="health-withdrawal-until"
                  type="date"
                  className="form-input"
                  min={form.effectiveDate}
                  value={form.withdrawalUntil}
                  onChange={(e) => update('withdrawalUntil', e.target.value)}
                />
              </FormField>
            </div>

            <FormField label="Motivo" htmlFor="health-reason">
              <input
                id="health-reason"
                className="form-input"
                required
                maxLength={500}
                value={form.reason}
                onChange={(e) => update('reason', e.target.value)}
              />
            </FormField>

            <FormField label="Observaciones (opcional)" htmlFor="health-observations">
              <textarea
                id="health-observations"
                className="form-textarea"
                rows={2}
                maxLength={500}
                value={form.observations}
                onChange={(e) => update('observations', e.target.value)}
              />
            </FormField>

            {error && (
              <div ref={formErrorRef} role="alert">
                <InlineAlert tone="error" onDismiss={() => setError('')}>{error}</InlineAlert>
              </div>
            )}

            <div className="form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || (!editing && !selected.length)}
                aria-label={busy ? 'Guardando…' : editing ? 'Guardar corrección de actuación sanitaria' : 'Registrar tratamiento sanitario'}
                data-action="save"
              >
                <span className="inline-flex items-center justify-center gap-2 leading-none">
                  <IconCheck size={16} />
                  <span>{busy ? 'Guardando…' : editing ? 'Guardar corrección' : 'Registrar tratamiento sanitario'}</span>
                </span>
              </button>

              {editing && (
                <>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy || !form.reason.trim()}
                    aria-label="Anular actuación sanitaria seleccionada"
                    onClick={() => setShowAnnulModal(true)}
                  >
                    <span className="inline-flex items-center justify-center gap-2 leading-none">
                      <IconAlertTriangle size={15} />
                      <span>Anular actuación</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={busy}
                    aria-label="Cancelar corrección de actuación sanitaria"
                    data-action="back"
                    onClick={() => {
                      setEditing(null);
                      setOperationKey(newOperationKey('sanidad'));
                    }}
                  >
                    <span className="inline-flex items-center justify-center gap-2 leading-none">
                      <IconX size={15} />
                      <span>Cancelar</span>
                    </span>
                  </button>
                </>
              )}
            </div>
          </form>
        </section>
      )}

      {/* Modal accesible para confirmar anulación de actuación sanitaria */}
      {showAnnulModal && editing && (
        <ModalDialog
          labelledBy="annul-health-dialog-title"
          onDismiss={() => setShowAnnulModal(false)}
          dismissDisabled={busy}
        >
          <h4 id="annul-health-dialog-title" className="text-lg font-bold mb-2 text-danger">
            Confirmar Anulación de Actuación Sanitaria
          </h4>
          <p className="text-xs text-muted mb-3">
            Está por anular el registro de <strong>{types[editing.eventType] ?? editing.eventType}</strong> (
            {editing.product ?? 'Sin producto'}) para el animal <strong className="font-numeric">{editing.animalCode}</strong>.
          </p>
          <p className="text-xs text-muted mb-4 p-2.5 rounded card-subtle">
            Motivo indicado: <em>"{form.reason}"</em>. El evento quedará marcado como anulado y se preservará en la auditoría clínica.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={busy}
              aria-label="Cancelar anulación"
              data-action="back"
              onClick={() => setShowAnnulModal(false)}
            >
              <span className="inline-flex items-center justify-center gap-2 leading-none">
                <IconX size={14} />
                <span>Cancelar</span>
              </span>
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              aria-label="Confirmar anulación de actuación sanitaria"
              data-action="save"
              onClick={async () => {
                setShowAnnulModal(false);
                await save(true);
              }}
            >
              <span className="inline-flex items-center justify-center gap-2 leading-none">
                <IconAlertTriangle size={14} />
                <span>{busy ? 'Anulando…' : 'Confirmar Anulación'}</span>
              </span>
            </button>
          </div>
        </ModalDialog>
      )}

      {section === 'registro' && !canWrite && (
        <div className="note-box">
          Este perfil puede consultar el historial sanitario. Solo el veterinario y el administrador pueden registrar actuaciones clínicas.
        </div>
      )}

      {/* Historial Clínico */}
      {section === 'historial' && (
        <SectionCard
          title="Historial clínico"
          subtitle="Registro trazable de eventos sanitarios aplicados en la granja."
          actions={
            <>
              {canWrite && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setSection('registro')}
                  aria-label="Registrar nuevo tratamiento"
                >
                  <span className="inline-flex items-center justify-center gap-2 leading-none">
                    <IconPlus size={14} />
                    <span>Nuevo tratamiento</span>
                  </span>
                </button>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={clearFilters}
                  aria-label="Limpiar filtros del historial clínico"
                >
                  <span className="inline-flex items-center justify-center gap-2 leading-none">
                    <IconX size={14} />
                    <span>Limpiar filtros</span>
                  </span>
                </button>
              )}
            </>
          }
        >

        <div className="grid-3 mb-4">
          <FormField label="Animal" htmlFor="health-filter-animal">
            <input
              id="health-filter-animal"
              className="form-input"
              value={filter.animalCode}
              onChange={(e) => setFilter({ ...filter, animalCode: e.target.value })}
              placeholder="Código de arete"
            />
          </FormField>
          <FormField label="Producto" htmlFor="health-filter-product">
            <input
              id="health-filter-product"
              className="form-input"
              value={filter.product}
              onChange={(e) => setFilter({ ...filter, product: e.target.value })}
              placeholder="Nombre del medicamento"
            />
          </FormField>
          <FormField label="Lote animal" htmlFor="health-filter-lot">
            <input
              id="health-filter-lot"
              className="form-input"
              value={filter.lotCode}
              onChange={(e) => setFilter({ ...filter, lotCode: e.target.value })}
              placeholder="Lote"
            />
          </FormField>
          <FormField label="Desde" htmlFor="health-filter-from">
            <input
              id="health-filter-from"
              type="date"
              className="form-input"
              value={filter.from}
              onChange={(e) => setFilter({ ...filter, from: e.target.value })}
            />
          </FormField>
          <FormField label="Hasta" htmlFor="health-filter-to">
            <input
              id="health-filter-to"
              type="date"
              className="form-input"
              value={filter.to}
              onChange={(e) => setFilter({ ...filter, to: e.target.value })}
            />
          </FormField>
        </div>

        {events.length === 0 ? (
          <DataState
            variant="empty"
            title="Sin registros en el historial clínico"
            description="No se encontraron eventos sanitarios para los filtros seleccionados o el periodo indicado."
            icon={<IconActivity size={28} className="text-muted" />}
            action={hasActiveFilters ? <button type="button" className="btn btn-outline inline-flex items-center justify-center gap-2" onClick={clearFilters}><IconX size={16} /><span>Limpiar filtros</span></button> : undefined}
          />
        ) : (
          <DataCardList label="Historial clínico">
            {events.map((row, index) => (
              <DataCard key={`${row.id}-${row.animalCode}-${index}`} state={row.withdrawalUntil ? 'inactive' : 'active'}>
                <DataCardHead
                  title={<span className="font-mono">{row.animalCode}</span>}
                  subtitle={`${row.effectiveDate} · ${row.barnName}${row.lotCode ? ` · ${row.lotCode}` : ''} · ${row.stageCode}`}
                  badge={<StatusBadge tone="outline" className="text-xs">{types[row.eventType] ?? row.eventType}</StatusBadge>}
                />
                <DataCardMeta items={[
                  { label: 'Producto y lote', value: <>{row.product ?? row.causeCode}{row.productLot ? ` (${row.productLot})` : ''}</> },
                  { label: 'Dosis', value: row.dosage === null ? 'Sin dato' : `${row.dosage} ${row.dosageUnit}`, className: 'font-mono tabular-nums' },
                  { label: 'Próxima', value: row.nextDueDate ?? 'Sin programar', className: 'font-mono tabular-nums' },
                  { label: 'Retiro sanitario', value: row.withdrawalUntil ? <StatusBadge tone="warning" className="text-xs">{row.withdrawalUntil}</StatusBadge> : 'Sin retiro', className: 'font-mono tabular-nums' },
                  { label: 'Responsable', value: row.responsibleName },
                ]} />
                {canWrite && ['treatment', 'deworming', 'other'].includes(row.eventType) && (
                  <DataCardActions>
                    <button
                      type="button"
                      className="btn btn-outline"
                      aria-label={`Corregir actuación sanitaria del animal ${row.animalCode}`}
                      onClick={() => {
                        startCorrection(row);
                        document.getElementById('corregir-sanidad')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                    >
                      <IconEdit size={14} />
                      <span>Corregir</span>
                    </button>
                  </DataCardActions>
                )}
              </DataCard>
            ))}
          </DataCardList>
        )}
      </SectionCard>
    )}
  </main>
  );
}
