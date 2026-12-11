import type { BaseDatos } from '../domain/types';
import {
  cerrarSaldosParciales,
  fijarUltimoCobroCerrado,
  numerarRecibos,
  recalcularAlquileres,
} from '../domain/cobranzas';
import { sanear } from '../domain/integridad';
import { aBase64, borrarArchivos, desdeBase64 } from './archivos';
import { crearBaseDemo, VERSION_BD } from './seed';

const CLAVE = 'gestion-alquileres/db/v3';

/**
 * Persistencia local. Todo vive en el navegador del usuario, así que cada
 * lectura y escritura va envuelta en try/catch: en ventana privada o con el
 * almacenamiento bloqueado, la app tiene que seguir andando en memoria.
 */
export function cargarBase(): BaseDatos {
  try {
    const crudo = localStorage.getItem(CLAVE);
    if (crudo) {
      const datos = JSON.parse(crudo) as BaseDatos;
      if (datos && datos.version === VERSION_BD) {
        // Repara bases que quedaron con huérfanos de versiones anteriores,
        // cuando borrar un contrato no arrastraba sus cuotas.
        const { db, huboCambios, archivosHuerfanos } = sanear(datos);
        const migrada = sinSaldosParciales(conRecibos(migrarNombre(db)));
        if (huboCambios || migrada !== db) {
          guardarBase(migrada);
          void borrarArchivos(archivosHuerfanos);
        }
        return migrada;
      }
    }
  } catch {
    /* almacenamiento ilegible: se arranca de la demo */
  }
  // Primera visita: se deja la demo ya guardada, así lo que se ve es lo que queda.
  const demo = conRecibos(crearBaseDemo());
  guardarBase(demo);
  return demo;
}

/**
 * La demo salió con un nombre de fantasía inventado y quedó guardado en los
 * navegadores que la abrieron antes. Si sigue ahí, se reemplaza por el real;
 * si el usuario ya puso el suyo, no se toca.
 */
const NOMBRE_DEMO_VIEJO = 'Camino Propiedades';

function migrarNombre(db: BaseDatos): BaseDatos {
  if (db.configuracion.nombre !== NOMBRE_DEMO_VIEJO) return db;
  return {
    ...db,
    configuracion: { ...db.configuracion, nombre: 'Inversiones Generales M & M' },
  };
}

/**
 * Garantiza que todos los pagos tengan número de recibo: los guardados antes
 * de que existieran, los de la demo y los que vienen en un respaldo viejo.
 */
export function conRecibos(db: BaseDatos): BaseDatos {
  const pagos = numerarRecibos(db.pagos);
  return pagos === db.pagos ? db : { ...db, pagos };
}

/**
 * Ya no hay pagos parciales: las cuotas cobradas antes con un importe menor,
 * que quedaron con saldo, se cierran en lo que se cobró.
 */
export function sinSaldosParciales(db: BaseDatos): BaseDatos {
  const cerradas = cerrarSaldosParciales(db.cuotas, db.pagos, db.liquidaciones);
  // Si el último cobro de un contrato fue uno de esos, ese es el alquiler.
  const fijadas = fijarUltimoCobroCerrado(db.contratos, cerradas.cuotas, db.pagos);
  let cuotas = fijadas.cuotas;
  for (const { contrato, desde } of fijadas.recalcular) {
    cuotas = recalcularAlquileres(contrato, cuotas, db.pagos, db.indices, desde);
  }
  return cuotas === db.cuotas ? db : { ...db, cuotas, liquidaciones: cerradas.liquidaciones };
}

export function guardarBase(db: BaseDatos): void {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(db));
  } catch {
    /* sin almacenamiento disponible: se sigue trabajando en memoria */
  }
}

/** El respaldo lleva los adjuntos adentro: si no, sería una copia incompleta. */
interface Respaldo extends BaseDatos {
  archivos?: Record<string, string>;
}

export async function exportarJSON(db: BaseDatos): Promise<void> {
  const archivos: Record<string, string> = {};
  for (const adjunto of db.adjuntos) {
    const contenido = await aBase64(adjunto.id);
    if (contenido) archivos[adjunto.id] = contenido;
  }

  const respaldo: Respaldo = { ...db, archivos };
  const blob = new Blob([JSON.stringify(respaldo, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `respaldo-alquileres-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function importarJSON(archivo: File): Promise<BaseDatos> {
  const datos = JSON.parse(await archivo.text()) as Respaldo;
  if (!datos || !Array.isArray(datos.propiedades) || !Array.isArray(datos.contratos)) {
    throw new Error('El archivo no tiene el formato esperado.');
  }

  const { archivos, ...base } = datos;
  const adjuntos = base.adjuntos ?? [];

  // Se reponen los binarios en IndexedDB antes de devolver la base.
  for (const adjunto of adjuntos) {
    const contenido = archivos?.[adjunto.id];
    if (contenido) await desdeBase64(adjunto.id, contenido, adjunto.tipo);
  }

  return conRecibos({
    ...base,
    version: VERSION_BD,
    adjuntos,
    novedades: base.novedades ?? [],
  });
}
