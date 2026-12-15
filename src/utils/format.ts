export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const raw = err.message.trim();
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || /signal timed out|timed out|aborted/i.test(raw)) {
      return 'La conexión tardó demasiado. Verifica tu señal e intenta nuevamente.';
    }
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
      return 'Sin conexión a internet. Verifica tu señal e intenta nuevamente.';
    }
    return raw || fallback;
  }
  return fallback;
}

export function money(minor: number, currency: string): string {
  const formatted = (minor / 100).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (currency === 'PEN') return `S/ ${formatted}`;
  if (currency === 'USD') return `$ ${formatted}`;
  if (currency === 'EUR') return `€ ${formatted}`;
  return `${currency} ${formatted}`;
}

export function formatDate(value: string): string {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (dateOnly) return `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('es-PE');
}

export function formatDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('es-PE');
}

export function formatWeight(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Sin dato';
  return `${Number(value).toFixed(2)} kg`;
}

export function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}