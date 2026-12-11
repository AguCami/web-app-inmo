/**
 * La liquidación al propietario, en PDF.
 *
 * Es el documento que justifica la comisión: el propietario quiere ver, de
 * una ojeada, cuánto entró por cada unidad, qué se le descontó y cuánto le
 * queda. Y quiere saber por qué el número no es el alquiler completo, así que
 * el criterio —se rinde lo cobrado, no lo facturado— va escrito en el papel y
 * no queda para una llamada telefónica.
 */
import { Documento, type ImagenJPEG } from './pdf';
import {
  DERECHA, MARGEN, NEGATIVO, PANEL, PIE, RAYA, TENUE, TINTA,
  campo, envolver, firma, membrete, nombreDeArchivo, recortar, titulo,
} from './documento';
import { montoEnLetras } from './letras';
import type { Configuracion, ItemLiquidacion, Liquidacion, Persona } from './types';
import { documentoDe, formatearFecha, formatearMoneda, formatearPeriodoLargo, redondear, sumar } from './util';

export interface DatosLiquidacion {
  liquidacion: Liquidacion;
  emisor: Configuracion;
  propietario?: Persona;
  logo?: ImagenJPEG;
  /** El sello y la firma de la inmobiliaria, si se cargó en Ajustes. */
  sello?: ImagenJPEG;
}

const totalDe = (items: ItemLiquidacion[], tipo: ItemLiquidacion['tipo']) =>
  redondear(sumar(items.filter((i) => i.tipo === tipo), (i) => i.monto));

/** Lo que de lo cobrado no es alquiler: servicios, expensas y otros. */
const serviciosCobrados = (items: ItemLiquidacion[]) =>
  redondear(
    sumar(
      items.filter((i) => i.tipo === 'alquiler_cobrado'),
      (i) => sumar((i.desglose ?? []).filter((p) => p.tipo !== 'alquiler'), (p) => p.monto),
    ),
  );

export function construirLiquidacion(d: DatosLiquidacion): Uint8Array {
  const doc = new Documento();
  const { liquidacion: liq } = d;
  const moneda = liq.moneda;

  let y = membrete(doc, d.emisor, d.logo);

  y += 26;
  titulo(doc, 'RECIBO', liq.numero, y);

  y += 16;
  doc.texto(`Emitida el ${formatearFecha(liq.fecha)}`, MARGEN, y, { tam: 9, color: TENUE });
  doc.texto(`Período ${formatearPeriodoLargo(liq.periodo)}`, DERECHA, y, {
    tam: 9, color: TENUE, alinear: 'der',
  });

  y += 12;
  doc.linea(MARGEN, y, DERECHA, y, RAYA);

  /* ── A quién ── */
  y += 26;
  campo(doc, 'Liquidamos a', d.propietario?.nombre ?? '—', MARGEN, y, 320);
  if (documentoDe(d.propietario)) {
    doc.texto(documentoDe(d.propietario), DERECHA, y + 15, {
      tam: 10, color: TENUE, alinear: 'der',
    });
  }
  if (d.propietario?.cbu) {
    y += 34;
    doc.texto('CBU / CVU', MARGEN, y, { tam: 7.5, color: TENUE });
    doc.texto(d.propietario.cbu, MARGEN, y + 14, { tam: 10, color: TINTA });
  }

  /* ── El detalle, que puede pasar de página ── */
  y += 48;
  const encabezadoDetalle = () => {
    doc.texto('DETALLE', MARGEN, y, { tam: 7.5, color: TENUE });
    doc.texto('IMPORTE', DERECHA, y, { tam: 7.5, color: TENUE, alinear: 'der' });
    y += 8;
    doc.linea(MARGEN, y, DERECHA, y, RAYA);
    y += 14;
  };
  encabezadoDetalle();

  const lugarPara = (alto: number) => {
    if (y + alto <= PIE) return;
    doc.nuevaPagina();
    y = MARGEN + 10;
    doc.texto(`${liq.numero} — continuación`, MARGEN, y, { tam: 8, color: TENUE });
    y += 22;
    encabezadoDetalle();
  };

  for (const item of liq.items) {
    lugarPara(18);
    const resta = item.monto < 0;
    doc.texto(recortar(item.descripcion, 360, 10), MARGEN + (resta ? 12 : 0), y, {
      tam: 10, color: resta ? TENUE : TINTA,
    });
    doc.texto(formatearMoneda(item.monto, moneda), DERECHA, y, {
      tam: 10, color: resta ? NEGATIVO : TINTA, alinear: 'der',
    });
    y += 17;

    // El alquiler y cada servicio (luz, agua, expensas…) por separado.
    for (const parte of item.desglose ?? []) {
      lugarPara(14);
      doc.texto(recortar(parte.descripcion, 300, 9), MARGEN + 16, y - 3, { tam: 9, color: TENUE });
      doc.texto(formatearMoneda(parte.monto, moneda), DERECHA - 90, y - 3, {
        tam: 9, color: TENUE, alinear: 'der',
      });
      y += 13;
    }
    if (item.desglose?.length) y += 4;
  }

  /* ── Los subtotales y el neto ── */
  const cobrado = totalDe(liq.items, 'alquiler_cobrado');
  const directo = totalDe(liq.items, 'cobrado_propietario');
  const cobrar = liq.neto < 0;
  const honorarios = totalDe(liq.items, 'comision_admin');
  const gastos = totalDe(liq.items, 'gasto');
  const ajustes = totalDe(liq.items, 'ajuste');

  // Lo que le corresponde al dueño es siempre lo mismo, cobre quien cobre:
  // alquiler y extras cobrados, menos honorarios y gastos. Aparte, cómo se
  // salda: si el inquilino le transfirió a él, eso ya lo tiene.
  const servicios = serviciosCobrados(liq.items);
  const resumen: [string, number][] = [
    ...((servicios !== 0
      ? [
          ['Alquileres cobrados en el período', redondear(cobrado - servicios)],
          ['Servicios y extras cobrados (luz, agua, etc.)', servicios],
        ]
      : [['Alquileres cobrados en el período', cobrado]]) as [string, number][]),
    ['Honorarios de administración', honorarios],
    ['Gastos reintegrados', gastos],
    ['Ajustes', ajustes],
  ].filter(([, monto]) => monto !== 0) as [string, number][];
  const liquidado = redondear(cobrado + honorarios + gastos + ajustes);
  const conSaldo = directo !== 0;

  const altoPanel = 22 + resumen.length * 17 + 44 + (conSaldo ? 17 + 40 : 0);
  if (y + altoPanel > PIE) {
    doc.nuevaPagina();
    y = MARGEN + 10;
  } else {
    y += 10;
  }

  doc.rect(MARGEN, y, DERECHA - MARGEN, altoPanel, PANEL);
  let fy = y + 22;
  const fila = (etiqueta: string, monto: number) => {
    doc.texto(etiqueta, MARGEN + 16, fy, { tam: 10, color: TENUE });
    doc.texto(formatearMoneda(monto, moneda), DERECHA - 16, fy, {
      tam: 10, color: monto < 0 ? NEGATIVO : TINTA, alinear: 'der',
    });
    fy += 17;
  };
  const total = (etiqueta: string, monto: number) => {
    doc.linea(MARGEN + 16, fy - 4, DERECHA - 16, fy - 4, RAYA);
    fy += 16;
    doc.texto(etiqueta, MARGEN + 16, fy, { tam: 11, negrita: true, color: TINTA });
    doc.texto(formatearMoneda(monto, moneda), DERECHA - 16, fy, {
      tam: 15, negrita: true, color: TINTA, alinear: 'der',
    });
  };
  for (const [etiqueta, monto] of resumen) fila(etiqueta, monto);
  total('LIQUIDACIÓN AL PROPIETARIO', liquidado);
  if (conSaldo) {
    fy += 22;
    fila('Ya recibido directamente del inquilino', directo);
    total(cobrar ? 'A PAGAR POR EL PROPIETARIO' : 'SALDO A TRANSFERIR', Math.abs(liq.neto));
  }

  y += altoPanel + 20;

  // La liquidación también en letras, igual que en el recibo.
  const enLetras = montoEnLetras(Math.abs(liquidado), moneda);
  for (const renglon of envolver(
    enLetras.charAt(0).toUpperCase() + enLetras.slice(1),
    DERECHA - MARGEN,
    10,
  ).slice(0, 2)) {
    doc.texto(renglon, MARGEN, y, { tam: 10, color: TENUE });
    y += 13;
  }

  if (liq.notas) {
    y += 8;
    for (const renglon of envolver(liq.notas, DERECHA - MARGEN, 9).slice(0, 4)) {
      doc.texto(renglon, MARGEN, y, { tam: 9, color: TINTA });
      y += 12;
    }
  }

  firma(doc, d.emisor, Math.max(y + 60, 600), d.sello);
  return doc.aBytes();
}

/** «Liquidacion LIQ-202610-003 - Marta Suarez.pdf» */
export function nombreArchivoLiquidacion(numero: string, propietario?: string): string {
  const limpio = nombreDeArchivo(propietario ?? '');
  return nombreDeArchivo(`Recibo ${numero}${limpio ? ` - ${limpio}` : ''}`) + '.pdf';
}

/**
 * El recibo de la liquidación, aparte del detalle. Cambia según para dónde
 * va la plata:
 *  · se le transfiere al dueño → lo firma el dueño: «recibí de la inmobiliaria»;
 *  · el dueño paga los honorarios (cobró él al inquilino) → lo firma la
 *    inmobiliaria: «recibimos del propietario».
 */
export function construirReciboLiquidacion(d: DatosLiquidacion): Uint8Array {
  const doc = new Documento();
  const { liquidacion: liq } = d;
  const moneda = liq.moneda;
  const cobrar = liq.neto < 0;
  const monto = Math.abs(liq.neto);
  const dueno = d.propietario?.nombre ?? 'el propietario';
  const fecha = liq.fechaPago ?? liq.fecha;

  let y = membrete(doc, d.emisor, d.logo);
  y += 26;
  titulo(doc, 'RECIBO', liq.numero, y);
  y += 16;
  doc.texto(`Fecha ${formatearFecha(fecha)}`, MARGEN, y, { tam: 9, color: TENUE });
  doc.texto(`Período ${formatearPeriodoLargo(liq.periodo)}`, DERECHA, y, { tam: 9, color: TENUE, alinear: 'der' });
  y += 12;
  doc.linea(MARGEN, y, DERECHA, y, RAYA);

  y += 26;
  campo(doc, cobrar ? 'Recibimos de' : 'Recibí de', cobrar ? dueno : d.emisor.nombre, MARGEN, y, 320);
  const doc1 = cobrar ? documentoDe(d.propietario) : d.emisor.cuit ? `CUIT ${d.emisor.cuit}` : '';
  if (doc1) doc.texto(doc1, DERECHA, y + 15, { tam: 10, color: TENUE, alinear: 'der' });

  y += 42;
  doc.texto('LA CANTIDAD DE', MARGEN, y, { tam: 7.5, color: TENUE });
  doc.texto(formatearMoneda(monto, moneda), DERECHA, y + 3, { tam: 15, negrita: true, color: TINTA, alinear: 'der' });
  y += 18;
  const letras = montoEnLetras(monto, moneda);
  for (const renglon of envolver(letras.charAt(0).toUpperCase() + letras.slice(1), DERECHA - MARGEN, 10).slice(0, 2)) {
    doc.texto(renglon, MARGEN, y, { tam: 10, color: TINTA });
    y += 13;
  }

  y += 16;
  doc.texto('EN CONCEPTO DE', MARGEN, y, { tam: 7.5, color: TENUE });
  y += 15;
  const concepto = cobrar
    ? `Honorarios de administración y gastos de ${formatearPeriodoLargo(liq.periodo)}, según liquidación ` +
      `N° ${liq.numero}. Los alquileres de ese período los cobró directamente el propietario.`
    : `Liquidación de los alquileres y servicios cobrados de ${formatearPeriodoLargo(liq.periodo)}, neta de ` +
      `honorarios de administración y gastos, según liquidación N° ${liq.numero}.`;
  for (const renglon of envolver(concepto, DERECHA - MARGEN, 10.5)) {
    doc.texto(renglon, MARGEN, y, { tam: 10.5, color: TINTA });
    y += 14;
  }

  // Si se cobraron servicios junto con el alquiler, van desglosados.
  const conDesglose = liq.items.filter((i) => i.tipo === 'alquiler_cobrado' && i.desglose?.length);
  if (conDesglose.length > 0) {
    y += 14;
    doc.texto('DETALLE DE LO COBRADO', MARGEN, y, { tam: 7.5, color: TENUE });
    y += 8;
    doc.linea(MARGEN, y, DERECHA, y, RAYA);
    y += 14;
    for (const item of conDesglose) {
      const alto = 17 + item.desglose!.length * 13;
      if (y + alto > PIE) {
        doc.nuevaPagina();
        y = MARGEN + 10;
      }
      doc.texto(recortar(item.descripcion, 360, 10), MARGEN, y, { tam: 10, color: TINTA });
      doc.texto(formatearMoneda(item.monto, moneda), DERECHA, y, { tam: 10, color: TINTA, alinear: 'der' });
      y += 15;
      for (const parte of item.desglose!) {
        doc.texto(recortar(parte.descripcion, 300, 9), MARGEN + 16, y, { tam: 9, color: TENUE });
        doc.texto(formatearMoneda(parte.monto, moneda), DERECHA - 90, y, { tam: 9, color: TENUE, alinear: 'der' });
        y += 13;
      }
      y += 4;
    }
  }

  const yFirma = Math.max(y + 90, 420);
  if (cobrar) {
    firma(doc, d.emisor, yFirma, d.sello);
  } else {
    // Lo firma el dueño, que es quien recibe la plata.
    doc.linea(DERECHA - 220, yFirma, DERECHA, yFirma, RAYA, 1);
    doc.texto('Firma del propietario', DERECHA - 110, yFirma + 13, { tam: 8.5, color: TENUE, alinear: 'centro' });
    doc.texto(`Aclaración: ${dueno}`, DERECHA - 220, yFirma + 30, { tam: 8.5, color: TENUE });
    const dni = documentoDe(d.propietario);
    if (dni) doc.texto(dni, DERECHA - 220, yFirma + 43, { tam: 8.5, color: TENUE });
  }
  return doc.aBytes();
}

/** «Recibo LIQ-202610-003 - Marta Suarez.pdf» */
export function nombreArchivoReciboLiquidacion(numero: string, propietario?: string): string {
  const limpio = nombreDeArchivo(propietario ?? '');
  return nombreDeArchivo(`Recibo ${numero}${limpio ? ` - ${limpio}` : ''}`) + '.pdf';
}
