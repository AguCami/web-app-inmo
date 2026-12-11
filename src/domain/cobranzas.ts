import type {
  Contrato,
  Cuota,
  EstadoCuota,
  ISODate,
  ItemCuota,
  Liquidacion,
  MontoPactado,
  Pago,
  Periodo,
  ValorIndice,
} from './types';
import { montosPactados, montoVigente, periodosDelContrato } from './contratos';
import {
  diasEntre,
  fechaDeVencimiento,
  hoy,
  nuevoId,
  redondear,
  sumar,
} from './util';

/** Arma (sin persistir) la cuota de un contrato para un período. */
export function armarCuota(
  c: Contrato,
  periodo: Periodo,
  indices: ValorIndice[],
  pactados: MontoPactado[] = [],
): Cuota {
  const alquiler = montoVigente(c, periodo, indices, pactados);
  const items: ItemCuota[] = [{ descripcion: 'Alquiler', monto: alquiler, tipo: 'alquiler' }];

  // Los servicios van sin importe: se completa al cobrar, con lo que dice
  // la factura de ese mes.
  for (const cf of c.conceptosFijos) {
    items.push({
      descripcion: cf.descripcion,
      monto: 0,
      tipo: cf.descripcion.toLowerCase().includes('expensa') ? 'expensas' : 'servicio',
      aCompletar: true,
    });
  }

  return {
    id: nuevoId('cuo'),
    contratoId: c.id,
    periodo,
    vencimiento: fechaDeVencimiento(periodo, c.diaVencimiento),
    moneda: c.moneda,
    items,
    total: redondear(sumar(items, (i) => i.monto)),
    estado: 'pendiente',
  };
}

/**
 * Genera las cuotas que faltan para todos los contratos activos hasta un
 * período tope. Es idempotente: no duplica cuotas ya emitidas.
 */
export function generarCuotasFaltantes(
  contratos: Contrato[],
  cuotasExistentes: Cuota[],
  indices: ValorIndice[],
  hastaPeriodo: Periodo,
): Cuota[] {
  const emitidas = new Set(cuotasExistentes.map((c) => `${c.contratoId}|${c.periodo}`));
  const nuevas: Cuota[] = [];

  for (const c of contratos) {
    if (c.estado !== 'activo') continue;
    const pactados = montosPactados(c, cuotasExistentes);
    for (const periodo of periodosDelContrato(c)) {
      if (periodo > hastaPeriodo) break;
      if (emitidas.has(`${c.id}|${periodo}`)) continue;
      nuevas.push(armarCuota(c, periodo, indices, pactados));
    }
  }
  return nuevas;
}

export function pagosDeCuota(pagos: Pago[], cuotaId: string): Pago[] {
  return pagos.filter((p) => p.cuotaId === cuotaId);
}

const PREFIJO_RECIBO = 'REC-';

/** El que sigue al más alto que haya, así nunca se repite un número. */
export function siguienteNumeroRecibo(pagos: Pago[]): string {
  let mayor = 0;
  for (const p of pagos) {
    const n = Number(p.recibo?.replace(PREFIJO_RECIBO, ''));
    if (Number.isFinite(n) && n > mayor) mayor = n;
  }
  return `${PREFIJO_RECIBO}${String(mayor + 1).padStart(5, '0')}`;
}

/**
 * Le pone número de recibo a todo pago que no lo tenga, en orden cronológico.
 * Devuelve el mismo arreglo si no había nada que numerar, así quien llama
 * puede comparar por identidad y evitarse una escritura.
 *
 * Arranca después del número más alto que ya exista: si una parte de los
 * pagos venía numerada, los nuevos no pueden pisarlos.
 */
export function numerarRecibos(pagos: Pago[]): Pago[] {
  if (pagos.every((p) => p.recibo)) return pagos;

  let n = Math.max(0, ...pagos.map((p) => Number(p.recibo?.replace(PREFIJO_RECIBO, '')) || 0));
  const numeros = new Map<string, string>();

  const orden = [...pagos].sort(
    (a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id),
  );
  for (const pago of orden) {
    if (pago.recibo) continue;
    n += 1;
    numeros.set(pago.id, `${PREFIJO_RECIBO}${String(n).padStart(5, '0')}`);
  }

  return pagos.map((p) => (p.recibo ? p : { ...p, recibo: numeros.get(p.id) }));
}

/**
 * Las cuotas anteriores del mismo contrato que todavía deben algo.
 *
 * Importa por una razón concreta: el artículo 899 inc. b) del Código Civil y
 * Comercial presume que, si se da recibo por un período, los anteriores están
 * cancelados. Dar el recibo de noviembre con octubre impago es, salvo prueba
 * en contrario, regalar octubre. Por eso la app frena el cobro, y si igual se
 * cobra, el recibo sale con la reserva del artículo 898 nombrando lo que se
 * adeuda.
 *
 * Es por contrato: un inquilino con dos unidades tiene dos deudas distintas.
 */
export function cuotasAdeudadasAntes(cuota: Cuota, cuotas: Cuota[], pagos: Pago[]): Cuota[] {
  return cuotas
    .filter(
      (c) =>
        c.contratoId === cuota.contratoId &&
        c.periodo < cuota.periodo &&
        c.estado !== 'anulada' &&
        saldoDeCuota(c, pagos) > 0.01,
    )
    .sort((a, b) => a.periodo.localeCompare(b.periodo));
}

/** Orden estable de los pagos de una cuota: por fecha y, a igual fecha, por id. */
export function pagosOrdenados(pagos: Pago[], cuotaId: string): Pago[] {
  return pagosDeCuota(pagos, cuotaId).sort(
    (a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id),
  );
}

/**
 * Lo que quedaba debiendo la cuota justo después de este pago. El recibo tiene
 * que decir lo que decía el día que se emitió, no lo que pasó después, así que
 * se suma solo hasta este pago inclusive.
 */
export function saldoTrasPago(cuota: Cuota, pagos: Pago[], pagoId: string): number {
  let acumulado = 0;
  for (const p of pagosOrdenados(pagos, cuota.id)) {
    acumulado += p.monto;
    if (p.id === pagoId) break;
  }
  return redondear(Math.max(0, cuota.total - acumulado));
}

export function cobradoDeCuota(cuota: Cuota, pagos: Pago[]): number {
  return redondear(sumar(pagosDeCuota(pagos, cuota.id), (p) => p.monto));
}

/** Interés punitorio devengado sobre el saldo impago. */
export function punitoriosDeCuota(
  cuota: Cuota,
  contrato: Contrato | undefined,
  pagos: Pago[],
  fechaRef: ISODate = hoy(),
): number {
  const saldo = saldoDeCuota(cuota, pagos);
  if (saldo <= 0 || cuota.estado === 'anulada') return 0;
  const dias = diasEntre(cuota.vencimiento, fechaRef);
  if (dias <= 0) return 0;
  const tasa = contrato?.punitorioDiarioPct ?? 0;
  return redondear((saldo * tasa * dias) / 100);
}

export function saldoDeCuota(cuota: Cuota, pagos: Pago[]): number {
  if (cuota.estado === 'anulada') return 0;
  return redondear(cuota.total - cobradoDeCuota(cuota, pagos));
}

/** Estado derivado: lo que muestra la grilla, no lo que hay guardado. */
export function estadoDeCuota(cuota: Cuota, pagos: Pago[], fechaRef: ISODate = hoy()): EstadoCuota {
  if (cuota.estado === 'anulada') return 'anulada';
  const cobrado = cobradoDeCuota(cuota, pagos);
  if (cobrado >= cuota.total - 0.01) return 'pagada';
  if (fechaRef > cuota.vencimiento) return 'vencida';
  return cobrado > 0 ? 'parcial' : 'pendiente';
}

export function diasDeMora(cuota: Cuota, pagos: Pago[], fechaRef: ISODate = hoy()): number {
  if (saldoDeCuota(cuota, pagos) <= 0) return 0;
  return Math.max(0, diasEntre(cuota.vencimiento, fechaRef));
}

export interface ResumenCobranza {
  emitido: number;
  cobrado: number;
  pendiente: number;
  vencido: number;
  punitorios: number;
  cantidadCuotas: number;
  cuotasVencidas: number;
  tasaCobranza: number; // % cobrado sobre emitido
}

export function resumenCobranza(
  cuotas: Cuota[],
  contratos: Contrato[],
  pagos: Pago[],
  fechaRef: ISODate = hoy(),
): ResumenCobranza {
  const porContrato = new Map(contratos.map((c) => [c.id, c]));
  let emitido = 0;
  let cobrado = 0;
  let vencido = 0;
  let punitorios = 0;
  let cuotasVencidas = 0;

  for (const cuota of cuotas) {
    if (cuota.estado === 'anulada') continue;
    emitido += cuota.total;
    const c = cobradoDeCuota(cuota, pagos);
    cobrado += c;
    const saldo = cuota.total - c;
    if (saldo > 0.01 && fechaRef > cuota.vencimiento) {
      vencido += saldo;
      cuotasVencidas += 1;
      punitorios += punitoriosDeCuota(cuota, porContrato.get(cuota.contratoId), pagos, fechaRef);
    }
  }

  return {
    emitido: redondear(emitido),
    cobrado: redondear(cobrado),
    pendiente: redondear(emitido - cobrado),
    vencido: redondear(vencido),
    punitorios: redondear(punitorios),
    cantidadCuotas: cuotas.filter((c) => c.estado !== 'anulada').length,
    cuotasVencidas,
    tasaCobranza: emitido > 0 ? redondear((cobrado / emitido) * 100, 1) : 0,
  };
}

/** Antigüedad de la deuda, como la pide cualquier administrador. */
export interface TramoMora {
  etiqueta: string;
  monto: number;
  cantidad: number;
}

export function antiguedadDeuda(
  cuotas: Cuota[],
  pagos: Pago[],
  fechaRef: ISODate = hoy(),
): TramoMora[] {
  const tramos: TramoMora[] = [
    { etiqueta: '1 a 30 días', monto: 0, cantidad: 0 },
    { etiqueta: '31 a 60 días', monto: 0, cantidad: 0 },
    { etiqueta: '61 a 90 días', monto: 0, cantidad: 0 },
    { etiqueta: 'más de 90 días', monto: 0, cantidad: 0 },
  ];

  for (const cuota of cuotas) {
    const saldo = saldoDeCuota(cuota, pagos);
    if (saldo <= 0.01) continue;
    const dias = diasEntre(cuota.vencimiento, fechaRef);
    if (dias <= 0) continue;
    const i = dias <= 30 ? 0 : dias <= 60 ? 1 : dias <= 90 ? 2 : 3;
    tramos[i].monto = redondear(tramos[i].monto + saldo);
    tramos[i].cantidad += 1;
  }
  return tramos;
}

/** Los ítems de la cuota a los que todavía les falta el importe. */
export function itemsACompletar(cuota: Cuota): ItemCuota[] {
  return cuota.items.filter((i) => i.aCompletar);
}

/**
 * Pone los importes que faltaban (por posición en `cuota.items`) y recalcula
 * el total. Los ítems que no vienen en `montos` quedan como estaban.
 */
export function completarItems(cuota: Cuota, montos: Map<number, number>): Cuota {
  const items = cuota.items.map((item, i) =>
    montos.has(i) ? { ...item, monto: redondear(montos.get(i)!), aCompletar: undefined } : item,
  );
  return { ...cuota, items, total: redondear(sumar(items, (i) => i.monto)) };
}

/**
 * No hay pagos parciales: lo que se cobra cancela la cuota. Si se cobra otro
 * importe que el saldo, la diferencia va al alquiler, que queda marcado como
 * pactado: ese pasa a ser el valor del alquiler del contrato y las
 * actualizaciones siguientes se calculan sobre él.
 */
export function fijarAlquilerAlCobrar(cuota: Cuota, pagos: Pago[], monto: number): Cuota {
  if (pagos.some((p) => p.cuotaId === cuota.id)) return cuota;
  const diferencia = redondear(monto - saldoDeCuota(cuota, pagos));
  if (Math.abs(diferencia) <= 0.01) return cuota;
  const indice = cuota.items.findIndex((i) => i.tipo === 'alquiler');
  if (indice === -1) return cuota;
  const items = cuota.items.map((item, i) =>
    i === indice
      ? {
          ...item,
          monto: Math.max(0, redondear(item.monto + diferencia)),
          pactado: true,
          montoOriginal: item.montoOriginal ?? item.monto,
        }
      : item,
  );
  return { ...cuota, items, total: redondear(sumar(items, (i) => i.monto)) };
}

/** El valor del alquiler que rige en una cuota: el fijado a mano, o el de la cuota. */
export function valorAlquilerDeCuota(cuota: Cuota): number | undefined {
  const item = cuota.items.find((i) => i.tipo === 'alquiler');
  return item ? (item.valorPactado ?? item.monto) : undefined;
}

/**
 * Cambia a mano el alquiler de una cuota. Queda como valor pactado: rige
 * desde ese mes y las actualizaciones siguientes se calculan sobre él.
 *
 *  · Sin cobrar: cambia el importe de la cuota. Si se vuelve a poner el valor
 *    calculado, deja de ser pactado.
 *  · Ya cobrada: lo cobrado no se toca (si no, quedaría deuda o un cobro de
 *    más); el valor queda anotado aparte y rige para lo que sigue.
 */
export function fijarAlquilerManual(cuota: Cuota, monto: number, cobrada = false): Cuota {
  const indice = cuota.items.findIndex((i) => i.tipo === 'alquiler');
  if (indice === -1) return cuota;
  const item = cuota.items[indice];
  const valor = Math.max(0, redondear(monto));
  if (valor === (item.valorPactado ?? item.monto)) return cuota;

  let nuevo: ItemCuota;
  if (cobrada) {
    const { valorPactado: _v, ...base } = item;
    nuevo = valor === item.monto ? base : { ...base, valorPactado: valor };
  } else {
    const original = item.montoOriginal ?? item.monto;
    const { pactado: _p, montoOriginal: _m, valorPactado: _v, ...base } = item;
    nuevo = valor === original ? { ...base, monto: valor } : { ...base, monto: valor, pactado: true, montoOriginal: original };
  }
  const items = cuota.items.map((it, i) => (i === indice ? nuevo : it));
  return { ...cuota, items, total: redondear(sumar(items, (i) => i.monto)) };
}

/** Al borrar el cobro de una cuota, el alquiler vuelve al valor que tenía. */
export function sinAlquilerFijado(cuota: Cuota, pagos: Pago[]): Cuota {
  if (pagos.some((p) => p.cuotaId === cuota.id)) return cuota;
  if (!cuota.items.some((i) => i.pactado || i.montoOriginal !== undefined)) return cuota;
  const items = cuota.items.map((item) => {
    if (!item.pactado && item.montoOriginal === undefined) return item;
    const { pactado: _p, montoOriginal, ...resto } = item;
    return { ...resto, monto: montoOriginal ?? item.monto };
  });
  return { ...cuota, items, total: redondear(sumar(items, (i) => i.monto)) };
}

/**
 * Las cuotas cobradas antes de que dejara de haber pagos parciales, que
 * quedaron con saldo: se cierran en lo que se cobró. Se descuenta del
 * alquiler (y si no alcanza, de lo demás), sin tocar el valor del contrato.
 *
 * Si la cuota ya se le rindió al dueño en parte, la proporción liquidada se
 * reescala: lo rendido sobre lo cobrado pasa a ser el total, y así no sale
 * una liquidación complementaria por plata que ya se le dio.
 * Devuelve las mismas listas si no había nada que cerrar.
 */
export function cerrarSaldosParciales(
  cuotas: Cuota[],
  pagos: Pago[],
  liquidaciones: Liquidacion[],
): { cuotas: Cuota[]; liquidaciones: Liquidacion[] } {
  const escala = new Map<string, number>();
  const nuevas = cuotas.map((cuota) => {
    if (cuota.estado === 'anulada' || cuota.total <= 0) return cuota;
    if (!pagos.some((p) => p.cuotaId === cuota.id)) return cuota;
    const saldo = saldoDeCuota(cuota, pagos);
    if (saldo <= 0.01) return cuota;

    let falta = saldo;
    const orden = cuota.items
      .map((item, i) => ({ item, i }))
      .sort((a, b) => Number(b.item.tipo === 'alquiler') - Number(a.item.tipo === 'alquiler'));
    const items = [...cuota.items];
    for (const { item, i } of orden) {
      if (falta <= 0.01 || item.monto <= 0) continue;
      const baja = Math.min(item.monto, falta);
      items[i] = { ...item, monto: redondear(item.monto - baja), montoOriginal: item.montoOriginal ?? item.monto };
      falta = redondear(falta - baja);
    }
    const total = redondear(sumar(items, (i) => i.monto));
    if (total > 0) escala.set(cuota.id, cuota.total / total);
    return { ...cuota, items, total };
  });
  if (escala.size === 0) return { cuotas, liquidaciones };

  const liqs = liquidaciones.map((liq) => {
    if (!liq.items.some((i) => i.tipo === 'alquiler_cobrado' && i.referenciaId && escala.has(i.referenciaId))) return liq;
    return {
      ...liq,
      items: liq.items.map((i) =>
        i.tipo === 'alquiler_cobrado' && i.referenciaId && escala.has(i.referenciaId)
          ? { ...i, proporcion: Math.min(1, redondear((i.proporcion ?? 1) * escala.get(i.referenciaId)!, 6)) }
          : i,
      ),
    };
  });
  return { cuotas: nuevas, liquidaciones: liqs };
}

/**
 * En cada contrato, si la última cuota cobrada se cerró en lo cobrado (por
 * venir de cuando había pagos parciales), lo cobrado pasa a ser el valor del
 * alquiler, igual que en un cobro nuevo. Solo la última: un cobro de meses
 * atrás seguido de otros normales no cambia el alquiler de hoy.
 * Devuelve las contrataciones tocadas con el período desde el que recalcular.
 */
export function fijarUltimoCobroCerrado(
  contratos: Contrato[],
  cuotas: Cuota[],
  pagos: Pago[],
): { cuotas: Cuota[]; recalcular: { contrato: Contrato; desde: Periodo }[] } {
  const cobradas = new Set(pagos.map((p) => p.cuotaId));
  const recalcular: { contrato: Contrato; desde: Periodo }[] = [];
  let resultado = cuotas;
  for (const contrato of contratos) {
    const ultima = cuotas
      .filter((c) => c.contratoId === contrato.id && c.estado !== 'anulada' && cobradas.has(c.id))
      .sort((a, b) => b.periodo.localeCompare(a.periodo))[0];
    if (!ultima) continue;
    const indice = ultima.items.findIndex(
      (i) => i.tipo === 'alquiler' && !i.pactado && i.montoOriginal !== undefined && i.monto > 0,
    );
    if (indice === -1) continue;
    const fijada = {
      ...ultima,
      items: ultima.items.map((item, i) => (i === indice ? { ...item, pactado: true } : item)),
    };
    resultado = resultado.map((c) => (c.id === ultima.id ? fijada : c));
    recalcular.push({ contrato, desde: ultima.periodo });
  }
  return { cuotas: resultado, recalcular };
}

/**
 * Vuelve a poner el alquiler en las cuotas del contrato posteriores a
 * `despuesDe` que todavía no se cobraron, con el valor que rige ahora
 * (después de fijar o deshacer un valor pactado). Lo cobrado no se toca.
 */
export function recalcularAlquileres(
  c: Contrato,
  cuotas: Cuota[],
  pagos: Pago[],
  indices: ValorIndice[],
  despuesDe: Periodo,
): Cuota[] {
  const pactados = montosPactados(c, cuotas);
  const cobradas = new Set(pagos.map((p) => p.cuotaId));
  return cuotas.map((cuota) => {
    if (cuota.contratoId !== c.id || cuota.periodo <= despuesDe) return cuota;
    if (cuota.estado === 'anulada' || cobradas.has(cuota.id)) return cuota;
    const valor = montoVigente(c, cuota.periodo, indices, pactados);
    let cambio = false;
    const items = cuota.items.map((item) => {
      if (item.tipo !== 'alquiler' || item.pactado || item.monto === valor) return item;
      cambio = true;
      return { ...item, monto: valor };
    });
    return cambio ? { ...cuota, items, total: redondear(sumar(items, (i) => i.monto)) } : cuota;
  });
}

/**
 * Marca de los pagos que se cargan al empezar a usar la app: meses que ya se
 * cobraron y se rindieron por fuera. No llevan recibo y no entran en las
 * liquidaciones (ya se le rindieron al dueño).
 */
export const SALDADO_PREVIO = 'Saldado antes de usar la app';

/** Las cuotas hasta `hasta` inclusive que todavía tienen saldo. */
export function cuotasASaldar(cuotas: Cuota[], pagos: Pago[], hasta: Periodo): Cuota[] {
  return cuotas.filter(
    (c) => c.estado !== 'anulada' && c.periodo <= hasta && saldoDeCuota(c, pagos) > 0.01,
  );
}

/** Un pago por el saldo de cada cuota, fechado en su vencimiento. */
export function pagosDeSaldoPrevio(cuotas: Cuota[], pagos: Pago[], hasta: Periodo): Pago[] {
  return cuotasASaldar(cuotas, pagos, hasta).map((c) => ({
    id: nuevoId('pa'),
    cuotaId: c.id,
    fecha: c.vencimiento,
    monto: redondear(saldoDeCuota(c, pagos)),
    moneda: c.moneda,
    medio: 'efectivo',
    notas: SALDADO_PREVIO,
  }));
}

/**
 * La cuota con los servicios que el contrato tiene ahora y a ella le faltan.
 * Pasa cuando los servicios se agregaron al contrato después de emitir la
 * cuota. Solo si todavía no tiene pagos: una cuota cobrada no se toca.
 */
export function conServiciosDelContrato(cuota: Cuota, contrato: Contrato | undefined, pagos: Pago[]): Cuota {
  if (!contrato || pagos.some((p) => p.cuotaId === cuota.id)) return cuota;
  const yaTiene = new Set(cuota.items.map((i) => i.descripcion.trim().toLowerCase()));
  const faltan: ItemCuota[] = contrato.conceptosFijos
    .filter((cf) => cf.descripcion.trim() && !yaTiene.has(cf.descripcion.trim().toLowerCase()))
    .map((cf) => ({
      descripcion: cf.descripcion.trim(),
      monto: 0,
      tipo: cf.descripcion.toLowerCase().includes('expensa') ? 'expensas' : 'servicio',
      aCompletar: true,
    }));
  return faltan.length ? { ...cuota, items: [...cuota.items, ...faltan] } : cuota;
}
