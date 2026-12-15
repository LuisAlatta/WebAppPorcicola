import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModuloConfiguracion } from '../src/components/ModuloConfiguracion';
import { ModuloAdministracion, formatUserOptionLabel } from '../src/components/ModuloAdministracion';

describe('Navegación de configuración y administración', () => {
  it('ofrece cuatro pestañas y un esqueleto durante la carga de configuración', () => {
    const html = renderToStaticMarkup(createElement(ModuloConfiguracion));
    expect(html).toContain('aria-label="Secciones de configuración"');
    for (const label of ['Parámetros', 'Catálogos', 'Etapas y Raciones', 'Ubicaciones y Lotes']) expect(html).toContain(label);
    expect(html).toContain('data-skeleton');
    expect(html).not.toContain('<table');
  });
  it('separa la gestión completa del acceso específico por galpones', () => {
    const html = renderToStaticMarkup(createElement(ModuloAdministracion, { perfil: 'administrador', onNavigate: () => {} }));
    expect(html).toContain('aria-label="Secciones de administración"');
    for (const label of ['Usuarios', 'Galpones', 'Equipo operativo', 'Historial', 'Auditoría', 'Configuración']) expect(html).toContain(label);
    expect(html).toContain('role="tablist"');
  });
  it('formatea nombres de equipo sin duplicar el rol genérico entre paréntesis', () => {
    expect(formatUserOptionLabel({ name: 'Juan Pérez (Operario)', username: 'operario' })).toBe('Juan Pérez (Operario)');
    expect(formatUserOptionLabel({ name: 'Dra. Elena Silva (Veterinaria)', username: 'veterinario' })).toBe('Dra. Elena Silva (Veterinaria)');
    expect(formatUserOptionLabel({ name: 'Carlos Mendoza', username: 'carlos@granja.pe' })).toBe('Carlos Mendoza (carlos@granja.pe)');
    expect(formatUserOptionLabel({ name: 'Don Rene', username: 'responsable' })).toBe('Don Rene (responsable)');
  });
  it('evita partir palabras de pestañas en móvil y ofrece creación directa en equipo operativo', () => {
    const css = readFileSync('src/style.css', 'utf8');
    expect(css).toContain('.module-tab-label { min-width: 0; overflow-wrap: break-word; word-break: normal; }');
    expect(css).toContain('.team-role-empty');
    const source = readFileSync('src/components/ModuloAdministracion.tsx', 'utf8');
    expect(source).toContain('Crear responsable');
    expect(source).toContain('Crear operario');
    expect(source).toContain('Crear veterinario');
    expect(source).toContain('openCreateUserModal');
  });
});
