import type {
  Contrato,
  Cuota,
  DesgloseLiquidacion,
  Gasto,
  ID,
  ItemLiquidacion,
  Liquidacion,
  Pago,
  Periodo,
  Propiedad,
} from './types';
import { cobradoDeCuota, SALDADO_PREVIO } from './cobranzas';
import { formatearPeriodo, hoy, nuevoId, redondear, sumar } from './util';

export interface ContextoLiquidacion {
  propiedades: Propiedad[];
  contratos: Contrato[];
  cuotas: Cuota[];
  pagos: Pago[];
  gastos: Gasto[];
  liquidaciones: Liquidacion[];
}

/** Umbral por debajo del cual una fracción pendiente no justifica una liquidación. */
const EPSILON = 0.001;

/**
 * Fracción de una cuota que ya se le rindió al propietario, sumando todas las
 * liquidaciones emitidas. Las liquidaciones viejas (anteriores a que se
 * guardara la proporción) se consideran totales.
 */
export function proporcionLiquidada(cuotaId: ID, liquidaciones: Liquidacion[]): number {
  let total = 0;
  for (const liq of liquidaciones) {
    for (const item of liq.items) {
      if (item.tipo !== 'alquiler_cobrado' || item.referenciaId !== cuotaId) continue;
      total += item.proporcion ?? 1;
    }
  }
  return Math.min(1, total);
}

/** Fracción de la cuota cobrada que todavía está sin rendir. */
export function proporcionPendiente(
  cuota: Cuota,
  pagos: Pago[],
  liquidaciones: Liquidacion[],
): number {
  if (cuota.estado === 'anulada' || cuota.total <= 0) return 0;
  // Lo saldado al empezar a usar la app ya se le rindió al dueño por fuera.
  const aRendir = pagos.filter((p) => p.notas !== SALDADO_PREVIO);
  const cobrada = Math.min(1, cobradoDeCuota(cuota, aRendir) / cuota.total);
  return Math.max(0, cobrada - proporcionLiquidada(cuota.id, liquidaciones));
}

/**
 * Qué parte de lo cobrado de una cuota fue directo al propietario. En
 * efectivo cobra la inmobiliaria; por transferencia (o cualquier otro medio)
 * el inquilino le paga al dueño, y lo que queda es cobrarle los honorarios.
 */
export function fraccionCobradaPorPropietario(cuotaId: ID, pagos: Pago[]): number {
  const deLaCuota = pagos.filter((p) => p.cuotaId === cuotaId);
  const total = sumar(deLaCuota, (p) => p.monto);
  if (total <= 0) return 0;
  return sumar(deLaCuota.filter((p) => p.medio !== 'efectivo'), (p) => p.monto) / total;
}

/**
 * El alquiler y cada servicio de la cuota por separado, en la proporción que
 * se liquida. El redondeo se ajusta en el renglón más grande para que la
 * suma dé exactamente lo liquidado.
 */
export function desglosar(cuota: Cuota, proporcion: number, total: number): DesgloseLiquidacion[] {
  const renglones = cuota.items
    .filter((i) => i.monto !== 0)
    .map((i) => ({
      descripcion: i.descripcion,
      tipo: i.tipo,
      monto: redondear(i.monto * proporcion),
    }));
  const diferencia = redondear(total - sumar(renglones, (r) => r.monto));
  if (diferencia !== 0 && renglones.length > 0) {
    const mayor = renglones.reduce((a, b) => (Math.abs(b.monto) > Math.abs(a.monto) ? b : a));
    mayor.monto = redondear(mayor.monto + diferencia);
  }
  return renglones;
}

/** Sentido del neto: positivo se le transfiere al dueño, negativo se le cobra. */
export function sentidoLiquidacion(neto: number): 'transferir' | 'cobrar' {
  return neto < 0 ? 'cobrar' : 'transferir';
}

/**
 * Arma la liquidación de un propietario para un período.
 *
 * Criterio: se liquida lo efectivamente cobrado (no lo devengado). Sobre el
 * alquiler cobrado se descuentan los honorarios de administración; los gastos
 * reintegrables de sus propiedades se descuentan del neto a pagar.
 *
 * Es incremental: si el mes ya se liquidó y después entró una cobranza tardía
 * o se completó un pago parcial, vuelve a armar una liquidación por la
 * diferencia. Si no quedó nada por rendir devuelve null.
 */
export function armarLiquidacion(
  propietarioId: ID,
  periodo: Periodo,
  ctx: ContextoLiquidacion,
  numero: string,
): Liquidacion | null {
  const propiedades = ctx.propiedades.filter((p) => p.propietarioId === propietarioId);
  const idsPropiedades = new Set(propiedades.map((p) => p.id));
  const contratos = ctx.contratos.filter((c) => idsPropiedades.has(c.propiedadId));
  const porContrato = new Map(contratos.map((c) => [c.id, c]));

  const pendientes = ctx.cuotas
    .filter((cu) => cu.periodo === periodo && porContrato.has(cu.contratoId))
    .map((cu) => ({ cuota: cu, proporcion: proporcionPendiente(cu, ctx.pagos, ctx.liquidaciones) }))
    .filter((x) => x.proporcion > EPSILON);

  const gastos = ctx.gastos.filter(
    (g) =>
      g.seLeDescuentaAlPropietario &&
      idsPropiedades.has(g.propiedadId) &&
      !g.liquidacionId &&
      g.fecha.slice(0, 7) <= periodo,
  );

  if (pendientes.length === 0 && gastos.length === 0) return null;

  const items: ItemLiquidacion[] = [];
  let comisionTotal = 0;

  for (const { cuota, proporcion } of pendientes) {
    const contrato = porContrato.get(cuota.contratoId)!;
    const propiedad = propiedades.find((p) => p.id === contrato.propiedadId);

    // Lo que le corresponde al propietario: el alquiler y todo lo que se cobró
    // junto con él (los servicios). Los honorarios, solo sobre el alquiler.
    const baseAlquiler = redondear(
      sumar(
        cuota.items.filter((i) => i.tipo === 'alquiler'),
        (i) => i.monto,
      ) * proporcion,
    );
    const baseOtros = redondear(
      sumar(
        cuota.items.filter((i) => i.tipo !== 'alquiler'),
        (i) => i.monto,
      ) * proporcion,
    );

    const parcial = proporcion < 1 - EPSILON;
    const etiqueta =
      `${propiedad?.codigo ?? 'Propiedad'} · alquiler ${formatearPeriodo(cuota.periodo, true)}` +
      (parcial ? ` (${Math.round(proporcion * 100)} % cobrado)` : '');

    const montoCobrado = redondear(baseAlquiler + baseOtros);
    items.push({
      descripcion: etiqueta,
      tipo: 'alquiler_cobrado',
      monto: montoCobrado,
      referenciaId: cuota.id,
      proporcion,
      ...(baseOtros !== 0 ? { desglose: desglosar(cuota, proporcion, montoCobrado) } : {}),
    });

    // Lo que el inquilino le transfirió al dueño ya está en manos del dueño:
    // se descuenta, y si fue todo así el neto queda negativo (los honorarios
    // se le cobran a él).
    const directo = redondear((baseAlquiler + baseOtros) * fraccionCobradaPorPropietario(cuota.id, ctx.pagos));
    if (directo > 0) {
      items.push({
        descripcion: `${propiedad?.codigo ?? 'Propiedad'} · se lo transfirió el inquilino`,
        tipo: 'cobrado_propietario',
        monto: -directo,
        referenciaId: cuota.id,
      });
    }

    const comision = redondear((baseAlquiler * contrato.comisionAdminPct) / 100);
    comisionTotal = redondear(comisionTotal + comision);
    items.push({
      descripcion: `Honorarios administración (${contrato.comisionAdminPct} %)`,
      tipo: 'comision_admin',
      monto: -comision,
      referenciaId: cuota.id,
    });
  }

  for (const g of gastos) {
    const propiedad = propiedades.find((p) => p.id === g.propiedadId);
    items.push({
      descripcion: `${propiedad?.codigo ?? ''} · ${g.descripcion}`.trim(),
      tipo: 'gasto',
      monto: -redondear(g.monto),
      referenciaId: g.id,
    });
  }

  const moneda = pendientes[0]?.cuota.moneda ?? gastos[0]?.moneda ?? 'ARS';

  return {
    id: nuevoId('liq'),
    numero,
    propietarioId,
    periodo,
    fecha: hoy(),
    moneda,
    items,
    neto: redondear(sumar(items, (i) => i.monto)),
    comisionTotal,
    estado: 'borrador',
  };
}

/** Propietarios con algo pendiente de rendir en el período. */
export function propietariosConMovimiento(periodo: Periodo, ctx: ContextoLiquidacion): ID[] {
  const ids = new Set<ID>();
  const propiedadDe = new Map(ctx.propiedades.map((p) => [p.id, p]));

  for (const cuota of ctx.cuotas) {
    if (cuota.periodo !== periodo) continue;
    if (proporcionPendiente(cuota, ctx.pagos, ctx.liquidaciones) <= EPSILON) continue;
    const contrato = ctx.contratos.find((c) => c.id === cuota.contratoId);
    const prop = contrato ? propiedadDe.get(contrato.propiedadId) : undefined;
    if (prop) ids.add(prop.propietarioId);
  }
  return [...ids];
}

export const ETIQUETA_ITEM_LIQUIDACION: Record<ItemLiquidacion['tipo'], string> = {
  alquiler_cobrado: 'Alquiler cobrado',
  cobrado_propietario: 'Lo cobró directamente el propietario',
  comision_admin: 'Honorarios de administración',
  gasto: 'Gasto de la unidad',
  ajuste: 'Ajuste',
};
