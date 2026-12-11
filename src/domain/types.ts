/**
 * Modelo de dominio — gestión de alquileres (Argentina).
 *
 * Convenciones:
 *  - Los importes son `number` con 2 decimales, en su moneda original.
 *  - Las fechas van como ISO `YYYY-MM-DD` (sin hora ni zona): `new Date('2026-01-01')`
 *    se parsea como UTC y en Argentina devuelve el día anterior.
 *  - Los períodos mensuales van como `YYYY-MM`, que ordena igual alfabética
 *    que cronológicamente.
 */

export type ISODate = string; // YYYY-MM-DD
export type Periodo = string; // YYYY-MM
export type ID = string;

export type Moneda = 'ARS' | 'USD';

/* ───────────────────────────── Personas ───────────────────────────── */

export type RolPersona = 'propietario' | 'inquilino' | 'garante';

export type CondicionIVA =
  | 'responsable_inscripto'
  | 'monotributo'
  | 'exento'
  | 'consumidor_final';

export interface Persona {
  id: ID;
  nombre: string;
  roles: RolPersona[];
  tipoDoc: 'DNI' | 'CUIT' | 'CUIL' | 'PAS';
  documento: string;
  email?: string;
  telefono?: string;
  domicilio?: string;
  condicionIVA: CondicionIVA;
  /** Se usa para transferirle la liquidación al propietario. */
  cbu?: string;
  notas?: string;
  activo: boolean;
}

/* ──────────────────────────── Propiedades ─────────────────────────── */

export type TipoPropiedad =
  | 'departamento'
  | 'casa'
  | 'ph'
  | 'local'
  | 'oficina'
  | 'galpon'
  | 'cochera';

export type EstadoPropiedad = 'alquilada' | 'disponible' | 'fuera_de_servicio';

export interface Propiedad {
  id: ID;
  codigo: string;
  tipo: TipoPropiedad;
  propietarioId: ID;
  calle: string;
  numero: string;
  piso?: string;
  depto?: string;
  barrio: string;
  ambientes?: number;
  dormitorios?: number;
  banos?: number;
  m2?: number;
  cochera: boolean;
  estado: EstadoPropiedad;
  /** Valor de referencia para publicar cuando queda vacía. */
  alquilerSugerido?: number;
  expensas?: number;
  notas?: string;
}

/* ───────────────────────── Contratos de alquiler ──────────────────── */

/**
 * Esquemas de actualización que se usan en los contratos de locación.
 * El índice es por contrato: tiene que ser el que dice el contrato firmado.
 */
export type IndiceAjuste =
  | 'ICL'
  | 'IPC'
  | 'IPC_CBA'
  | 'PORCENTAJE_FIJO'
  | 'SIN_AJUSTE';

export type EstadoContrato = 'activo' | 'finalizado' | 'rescindido';

export interface ConceptoFijo {
  id: ID;
  descripcion: string;
  /**
   * Ya no se carga: el importe de cada servicio se pide al cobrar, porque
   * cambia mes a mes (luz, agua…). Queda por los contratos viejos.
   */
  monto: number;
  /** Si es true, el importe se le rinde al propietario en la liquidación. */
  aCuentaDelPropietario: boolean;
}

export interface Contrato {
  id: ID;
  numero: string;
  propiedadId: ID;
  inquilinoId: ID;
  garanteIds: ID[];
  fechaInicio: ISODate;
  fechaFin: ISODate;
  /** Alquiler del primer período; el resto sale del cronograma de ajustes. */
  montoInicial: number;
  moneda: Moneda;
  diaVencimiento: number;
  indiceAjuste: IndiceAjuste;
  mesesAjuste: number;
  /** Solo si indiceAjuste === 'PORCENTAJE_FIJO'. */
  porcentajeFijo?: number;
  /** Honorarios de administración, sobre el alquiler cobrado. */
  comisionAdminPct: number;
  /** Interés punitorio diario por mora, en %. */
  punitorioDiarioPct: number;
  depositoGarantia: number;
  conceptosFijos: ConceptoFijo[];
  estado: EstadoContrato;
  notas?: string;
}

/** Un tramo del cronograma: desde `periodoDesde` rige `monto`. */
export interface TramoAjuste {
  periodoDesde: Periodo;
  periodoHasta: Periodo;
  monto: number;
  coeficiente: number;
  variacionPct: number;
  /** El tramo arranca porque se cobró otro valor, no por una actualización. */
  pactado?: boolean;
}

/* ──────────────────────────── Cobranzas ───────────────────────────── */

export type EstadoCuota = 'pendiente' | 'parcial' | 'pagada' | 'vencida' | 'anulada';

export interface ItemCuota {
  descripcion: string;
  monto: number;
  tipo: 'alquiler' | 'expensas' | 'servicio' | 'otro';
  /**
   * El importe todavía no se sabe: se completa al cobrar (luz, agua,
   * expensas del mes). Mientras tanto vale 0 y no suma al total.
   */
  aCompletar?: boolean;
  /**
   * Solo en el alquiler: al cobrar se puso otro importe y ese pasa a ser el
   * valor del alquiler. Las actualizaciones siguientes se calculan sobre él.
   */
  pactado?: boolean;
  /** El importe que tenía antes de cambiarlo al cobrar, para poder deshacerlo. */
  montoOriginal?: number;
  /**
   * Solo en el alquiler de una cuota ya cobrada: el valor del alquiler que se
   * fijó a mano después de cobrarla. Rige desde ese mes para las
   * actualizaciones, sin cambiar lo cobrado.
   */
  valorPactado?: number;
}

/** Un valor de alquiler fijado al cobrar: rige desde ese período. */
export interface MontoPactado {
  periodo: Periodo;
  monto: number;
}

export interface Cuota {
  id: ID;
  contratoId: ID;
  periodo: Periodo;
  vencimiento: ISODate;
  moneda: Moneda;
  items: ItemCuota[];
  total: number;
  estado: EstadoCuota;
  /** Se completa cuando el cobro entra en una liquidación. */
  liquidacionId?: ID;
  notas?: string;
}

export type MedioPago = 'transferencia' | 'efectivo' | 'debito_automatico' | 'mercadopago';

export interface Pago {
  id: ID;
  cuotaId: ID;
  fecha: ISODate;
  monto: number;
  moneda: Moneda;
  medio: MedioPago;
  /**
   * Número del recibo que se le dio al inquilino: «REC-00007». Se asigna al
   * registrar el pago y no cambia, para que reimprimirlo devuelva el mismo
   * papel que se entregó.
   */
  recibo?: string;
  /** Referencia de la transferencia o del comprobante que trajo el inquilino. */
  comprobante?: string;
  /**
   * Períodos anteriores que estaban impagos al cobrar este. Se guarda, no se
   * recalcula: el recibo tiene que decir lo que decía el día que se entregó,
   * aunque después el inquilino se ponga al día.
   */
  periodosAdeudados?: Periodo[];
  /** Punitorios incluidos en este pago. */
  punitorios?: number;
  notas?: string;
}

/* ────────────────── Liquidaciones a propietarios ──────────────────── */

export type EstadoLiquidacion = 'borrador' | 'aprobada' | 'pagada';

export interface ItemLiquidacion {
  descripcion: string;
  tipo: 'alquiler_cobrado' | 'cobrado_propietario' | 'comision_admin' | 'gasto' | 'ajuste';
  /** Positivo suma al propietario, negativo le descuenta. */
  monto: number;
  referenciaId?: ID;
  /**
   * Qué fracción de la cuota referenciada liquida este ítem (0 a 1). Es lo que
   * permite rendir después el resto de una cuota cobrada en partes.
   */
  proporcion?: number;
  /**
   * De qué se compone un alquiler cobrado: el alquiler y cada servicio (luz,
   * agua, expensas…) por separado, para que el propietario los vea
   * desglosados. Suma lo mismo que `monto`.
   */
  desglose?: DesgloseLiquidacion[];
}

export interface DesgloseLiquidacion {
  descripcion: string;
  tipo: ItemCuota['tipo'];
  monto: number;
}

export interface Liquidacion {
  id: ID;
  numero: string;
  propietarioId: ID;
  periodo: Periodo;
  fecha: ISODate;
  moneda: Moneda;
  items: ItemLiquidacion[];
  /** Total a transferirle al propietario. */
  neto: number;
  /** Lo que gana la inmobiliaria en esta liquidación. */
  comisionTotal: number;
  estado: EstadoLiquidacion;
  fechaPago?: ISODate;
  notas?: string;
}

/* ──────────────── Archivos y bitácora del contrato ────────────────── */

/**
 * Ficha de un archivo adjunto. El contenido binario no vive acá: va a
 * IndexedDB con esta misma `id`, porque un PDF no entra en localStorage.
 */
export interface Adjunto {
  id: ID;
  contratoId: ID;
  /** Si está, el archivo pertenece a esa novedad y no al legajo del contrato. */
  novedadId?: ID;
  nombre: string;
  /** Tipo MIME, para saber si se puede mostrar o hay que bajarlo. */
  tipo: string;
  tamano: number;
  fecha: ISODate;
  descripcion?: string;
}

export type TipoNovedad =
  | 'observacion'
  | 'reclamo'
  | 'arreglo'
  | 'inspeccion'
  | 'aviso';

/**
 * Una entrada de la bitácora del contrato: el inquilino avisa de una
 * filtración, se hace una inspección, se manda una intimación. Queda con
 * fecha, y puede llevar fotos o documentos colgados.
 */
export interface Novedad {
  id: ID;
  contratoId: ID;
  fecha: ISODate;
  tipo: TipoNovedad;
  titulo: string;
  detalle?: string;
  /** Quién lo asentó o quién lo reportó. */
  registradoPor?: string;
  resuelta: boolean;
}

/* ───────────────────────── Gastos de la unidad ────────────────────── */

export type CategoriaGasto = 'mantenimiento' | 'expensas' | 'impuestos' | 'servicios' | 'otros';

export interface Gasto {
  id: ID;
  fecha: ISODate;
  descripcion: string;
  categoria: CategoriaGasto;
  propiedadId: ID;
  monto: number;
  moneda: Moneda;
  /** Si se le descuenta al propietario en su próxima liquidación. */
  seLeDescuentaAlPropietario: boolean;
  comprobante?: string;
  liquidacionId?: ID;
}

/* ─────────────────────── Índices de actualización ─────────────────── */

export interface ValorIndice {
  periodo: Periodo;
  ICL: number;
  /** IPC nacional (INDEC). */
  IPC: number;
  /** IPC de la provincia de Córdoba (Dirección General de Estadística y Censos). */
  IPC_CBA: number;
  /** true cuando el valor todavía no es el definitivo publicado. */
  provisorio?: boolean;
}

/* ─────────────────────────── Configuración ────────────────────────── */

export interface Configuracion {
  nombre: string;
  cuit: string;
  telefono: string;
  email: string;
  comisionAdminPctDefault: number;
  punitorioDiarioPctDefault: number;
  /** Días antes del vencimiento en que una cuota se marca como "por vencer". */
  diasAvisoVencimiento: number;
  /** Cuándo se bajó la última copia de seguridad. */
  ultimoRespaldo?: ISODate;
}

/* ───────────────────────── Estado completo ────────────────────────── */

export interface BaseDatos {
  version: number;
  /**
   * Son los datos de ejemplo con los que arranca la app. Mientras esté en
   * true, la app avisa que lo que se ve no es real: es el estado peligroso,
   * porque es fácil empezar a cargar propiedades de verdad encima de la demo
   * y después no poder distinguirlas.
   */
  demo?: boolean;
  configuracion: Configuracion;
  personas: Persona[];
  propiedades: Propiedad[];
  contratos: Contrato[];
  cuotas: Cuota[];
  pagos: Pago[];
  liquidaciones: Liquidacion[];
  gastos: Gasto[];
  adjuntos: Adjunto[];
  novedades: Novedad[];
  indices: ValorIndice[];
}
