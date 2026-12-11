import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Encabezado } from '../components/Encabezado';
import {
  Avatar,
  Campo,
  Dato,
  Item,
  Panel,
  Pastilla,
  Progreso,
  Segmentos,
  Vacio,
} from '../components/ui';
import { IconoContratos, IconoVolver } from '../components/iconos';
import { ConfirmarBorrado } from '../components/Confirmar';
import { ChipsAdjuntos, ListaAdjuntos, SubirArchivos } from '../components/Adjuntos';
import {
  MarcaNovedad,
  NOMBRE_NOVEDAD,
  NovedadModal,
  novedadNueva,
  TONO_NOVEDAD,
} from '../components/NovedadModal';
import { PagoModal } from '../components/PagoModal';
import { RecibosModal } from '../components/RecibosModal';
import { RenovacionModal } from '../components/RenovacionModal';
import { FormularioContrato, TEXTO_VIGENCIA, TONO_VIGENCIA } from './Contratos';
import { TEXTO_CUOTA, TONO_CUOTA } from './Cobranzas';
import { useApp, useDb } from '../data/store';
import {
  cobradoDeCuota,
  diasDeMora,
  estadoDeCuota,
  punitoriosDeCuota,
  resumenCobranza,
  saldoDeCuota,
} from '../domain/cobranzas';
import { cronogramaAjustes, ETIQUETA_INDICE, montosPactados, montoVigente, vigenciaContrato } from '../domain/contratos';
import { direccionDe } from '../domain/propiedades';
import type { Contrato, Cuota, Novedad } from '../domain/types';
import {
  documentoDe,
  formatearFecha,
  formatearMoneda,
  formatearPeriodo,
  formatearPorcentaje,
  periodoActual,
  plural,
} from '../domain/util';

type Vista = 'cuotas' | 'ajustes' | 'archivos' | 'novedades' | 'ficha';

export default function ContratoDetalle() {
  const { id } = useParams();
  const db = useDb();
  const navegar = useNavigate();
  const guardar = useApp((e) => e.guardarContrato);
  const eliminar = useApp((e) => e.eliminar);
  const anular = useApp((e) => e.anularCuota);

  const [vista, setVista] = useState<Vista>('cuotas');
  const [recibosDe, setRecibosDe] = useState<Cuota | null>(null);
  const [renovando, setRenovando] = useState(false);
  const [editando, setEditando] = useState(false);
  const [cobrando, setCobrando] = useState<Cuota | null>(null);
  const [confirmandoBorrado, setConfirmandoBorrado] = useState(false);
  const [novedadAbierta, setNovedadAbierta] = useState<Novedad | null>(null);

  const contrato = db.contratos.find((c) => c.id === id);

  const cuotas = useMemo(
    () => db.cuotas.filter((c) => c.contratoId === id).sort((a, b) => b.periodo.localeCompare(a.periodo)),
    [db.cuotas, id],
  );
  const cronograma = useMemo(
    () => (contrato ? cronogramaAjustes(contrato, db.indices, montosPactados(contrato, db.cuotas)) : []),
    [contrato, db.indices],
  );
  const resumen = useMemo(
    () => resumenCobranza(cuotas, db.contratos, db.pagos),
    [cuotas, db.contratos, db.pagos],
  );
  // Los archivos del legajo son los que no cuelgan de una novedad.
  const documentos = useMemo(
    () => db.adjuntos.filter((a) => a.contratoId === id && !a.novedadId),
    [db.adjuntos, id],
  );
  const novedades = useMemo(
    () => db.novedades.filter((n) => n.contratoId === id).sort((a, b) => b.fecha.localeCompare(a.fecha)),
    [db.novedades, id],
  );
  const sinResolver = novedades.filter((n) => !n.resuelta).length;

  if (!contrato) {
    return (
      <>
        <Encabezado titulo="Contrato" />
        <div className="contenido">
          <div className="panel">
            <Vacio
              icono={<IconoContratos tam={24} />}
              titulo="No encontramos ese contrato"
              accion={<Link to="/contratos" className="btn">Volver al listado</Link>}
            />
          </div>
        </div>
      </>
    );
  }

  const propiedad = db.propiedades.find((p) => p.id === contrato.propiedadId);
  const inquilino = db.personas.find((p) => p.id === contrato.inquilinoId);
  const propietario = db.personas.find((p) => p.id === propiedad?.propietarioId);
  const vig = vigenciaContrato(contrato);

  return (
    <>
      <Encabezado
        titulo={inquilino?.nombre ?? 'Contrato'}
        bajada={`${contrato.numero} · ${propiedad?.codigo ?? ''} ${propiedad ? direccionDe(propiedad) : ''}`}
      >
        <button className="btn btn--fantasma no-imprimir" onClick={() => navegar('/contratos')}>
          <IconoVolver tam={17} />
          Volver
        </button>
        <button className="btn no-imprimir" onClick={() => window.print()}>Imprimir</button>
        {contrato.estado === 'activo' && (
          <button className="btn no-imprimir" onClick={() => setRenovando(true)}>Renovar</button>
        )}
        <button className="btn btn--primario no-imprimir" onClick={() => setEditando(true)}>Editar</button>
      </Encabezado>

      <div className="contenido">
        <div className="grid grid--resumen">
          <Dato
            etiqueta="Alquiler de este mes"
            valor={formatearMoneda(montoVigente(contrato, periodoActual(), db.indices, montosPactados(contrato, db.cuotas)), contrato.moneda)}
            pie={`${ETIQUETA_INDICE[contrato.indiceAjuste]} · cada ${contrato.mesesAjuste} meses`}
          />
          <Dato
            etiqueta="Cobrado del contrato"
            valor={formatearPorcentaje(resumen.tasaCobranza)}
            tono={resumen.tasaCobranza >= 95 ? 'ok' : resumen.tasaCobranza >= 75 ? 'alerta' : 'critico'}
            pie={`${formatearMoneda(resumen.cobrado, contrato.moneda)} de ${formatearMoneda(resumen.emitido, contrato.moneda)}`}
          >
            <Progreso valor={resumen.tasaCobranza} etiqueta="Cobrado del contrato" />
          </Dato>
          <Dato
            etiqueta="Deuda vencida"
            valor={formatearMoneda(resumen.vencido, contrato.moneda)}
            tono={resumen.vencido > 0 ? 'critico' : 'ok'}
            pie={
              resumen.vencido > 0
                ? `${plural(resumen.cuotasVencidas, 'cuota', 'cuotas')} · ${formatearMoneda(resumen.punitorios, contrato.moneda)} de punitorios`
                : 'sin atrasos'
            }
          />
          <Dato
            etiqueta="Vigencia"
            valor={<Pastilla tono={TONO_VIGENCIA[vig]}>{TEXTO_VIGENCIA[vig]}</Pastilla>}
            pie={`${formatearFecha(contrato.fechaInicio)} → ${formatearFecha(contrato.fechaFin)}`}
          />
        </div>

        <ValorCuotaActual contrato={contrato} />

        <div className="fila no-imprimir">
          <Segmentos
            etiqueta="Ver"
            valor={vista}
            onCambio={setVista}
            opciones={[
              { id: 'cuotas', texto: `Cuotas (${cuotas.length})` },
              { id: 'ajustes', texto: `Actualizaciones (${cronograma.length})` },
              {
                id: 'novedades',
                texto: `Novedades (${novedades.length}${sinResolver ? `, ${sinResolver} abiertas` : ''})`,
              },
              { id: 'archivos', texto: `Archivos (${documentos.length})` },
              { id: 'ficha', texto: 'Datos' },
            ]}
          />
        </div>

        {vista === 'cuotas' && (
          <Panel comoLista clase="panel--acciones-cuotas">
            {cuotas.length === 0 ? (
              <Vacio titulo="Todavía no hay cuotas emitidas" detalle="Emitilas desde la pantalla de Cobranzas." />
            ) : (
              cuotas.map((c) => {
                const estado = estadoDeCuota(c, db.pagos);
                const saldo = saldoDeCuota(c, db.pagos);
                const mora = diasDeMora(c, db.pagos);
                return (
                  <Item
                    key={c.id}
                    titulo={
                      <>
                        {formatearPeriodo(c.periodo, true)}
                        <Pastilla tono={TONO_CUOTA[estado]}>{TEXTO_CUOTA[estado]}</Pastilla>
                      </>
                    }
                    sub={
                      <>
                        Vence {formatearFecha(c.vencimiento)} ·{' '}
                        {c.items
                          .map((i) =>
                            i.aCompletar ? `${i.descripcion} a completar al cobrar` : `${i.descripcion} ${formatearMoneda(i.monto, c.moneda)}`,
                          )
                          .join(' + ')}
                        {mora > 0 &&
                          ` · ${plural(mora, 'día', 'días')}, ${formatearMoneda(punitoriosDeCuota(c, contrato, db.pagos), c.moneda)} de punitorios`}
                      </>
                    }
                    monto={
                      saldo > 0.01 ? (
                        <span className="neg">{formatearMoneda(saldo, c.moneda)}</span>
                      ) : (
                        <span className="tenue">{formatearMoneda(c.total, c.moneda)}</span>
                      )
                    }
                    montoPie={saldo > 0.01 ? 'saldo' : `cobrado ${formatearMoneda(cobradoDeCuota(c, db.pagos), c.moneda)}`}
                    fin={
                      <div className="fila no-imprimir" style={{ gap: 6 }}>
                        {saldo > 0.01 && estado !== 'anulada' && (
                          <button className="btn btn--primario btn--chico" onClick={() => setCobrando(c)}>
                            Cobrar
                          </button>
                        )}
                        {cobradoDeCuota(c, db.pagos) > 0 && (
                          <button className="btn btn--chico" onClick={() => setRecibosDe(c)}>
                            Recibos
                          </button>
                        )}
                        {estado !== 'anulada' && cobradoDeCuota(c, db.pagos) === 0 && (
                          <button className="btn btn--fantasma btn--chico" onClick={() => anular(c.id)}>
                            Anular
                          </button>
                        )}
                      </div>
                    }
                  />
                );
              })
            )}
          </Panel>
        )}

        {vista === 'ajustes' && (
          <Panel
            titulo="Cómo se actualiza el alquiler"
            subtitulo={`${ETIQUETA_INDICE[contrato.indiceAjuste]} · cada tramo encadena el coeficiente con el anterior`}
          >
            <div className="linea">
              {cronograma.map((t, i) => {
                const hoyPeriodo = periodoActual();
                const vigente = t.periodoDesde <= hoyPeriodo && hoyPeriodo <= t.periodoHasta;
                const futuro = t.periodoDesde > hoyPeriodo;
                return (
                  <div
                    key={t.periodoDesde}
                    className={`tramo${vigente ? ' tramo--vigente' : futuro ? ' tramo--futuro' : ''}`}
                  >
                    <div className="tramo__eje">
                      <span className="tramo__punto" />
                      <span className="tramo__linea" />
                    </div>
                    <div className="tramo__cuerpo">
                      <div className="fila" style={{ gap: 8 }}>
                        <strong style={{ fontFamily: 'var(--fuente-titulo)', fontSize: 16 }}>
                          {formatearMoneda(t.monto, contrato.moneda)}
                        </strong>
                        {i > 0 && !t.pactado && (
                          <Pastilla tono="acento">+{t.variacionPct.toFixed(2).replace('.', ',')} %</Pastilla>
                        )}
                        {t.pactado && <Pastilla>Valor cobrado</Pastilla>}
                        {vigente && <Pastilla tono="ok">Rige ahora</Pastilla>}
                        {futuro && <Pastilla>Proyectado</Pastilla>}
                      </div>
                      <div className="mini tenue" style={{ marginTop: 2 }}>
                        {formatearPeriodo(t.periodoDesde, true)} a {formatearPeriodo(t.periodoHasta, true)}
                        {t.pactado
                          ? ' · se cobró este valor y las actualizaciones siguientes se calculan sobre él'
                          : i > 0 && ` · coeficiente ${t.coeficiente.toFixed(4).replace('.', ',')}`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mini tenue" style={{ marginTop: 14 }}>
              Los tramos futuros se proyectan con el último índice publicado y se recalculan solos en cuanto entra
              el dato definitivo.
            </p>
          </Panel>
        )}

        {vista === 'archivos' && (
          <Panel
            titulo="Legajo del contrato"
            subtitulo="El contrato firmado, el inventario, el acta de entrega: lo que haga falta tener a mano"
          >
            <SubirArchivos contratoId={contrato.id} />
            {documentos.length > 0 && (
              <div className="pila" style={{ gap: 6, marginTop: 14 }}>
                <ListaAdjuntos adjuntos={documentos} />
              </div>
            )}
            <p className="mini tenue" style={{ marginTop: 14 }}>
              Los archivos se guardan en este navegador, igual que el resto de los datos, y entran en la copia
              de seguridad que bajás desde Ajustes.
            </p>
          </Panel>
        )}

        {vista === 'novedades' && (
          <Panel
            titulo="Bitácora"
            subtitulo="Lo que pasa con la unidad, con fecha: reclamos, arreglos, inspecciones, avisos"
            acciones={
              <button
                className="btn btn--primario btn--chico no-imprimir"
                onClick={() => setNovedadAbierta(novedadNueva(contrato.id))}
              >
                + Asentar novedad
              </button>
            }
          >
            {novedades.length === 0 ? (
              <Vacio
                titulo="Todavía no hay nada asentado"
                detalle="Cuando el inquilino avise de algo, dejalo acá con fecha: después nadie se acuerda de cuándo fue."
              />
            ) : (
              <div className="pila" style={{ gap: 10 }}>
                {novedades.map((n) => (
                  <div className="novedad" key={n.id}>
                    <MarcaNovedad tipo={n.tipo} />
                    <div className="novedad__cuerpo">
                      <div className="novedad__cab">
                        <span className="novedad__titulo">{n.titulo}</span>
                        <Pastilla tono={TONO_NOVEDAD[n.tipo]}>{NOMBRE_NOVEDAD[n.tipo]}</Pastilla>
                        {n.resuelta ? (
                          <Pastilla tono="ok">Resuelta</Pastilla>
                        ) : (
                          <Pastilla tono="alerta">Abierta</Pastilla>
                        )}
                      </div>
                      {n.detalle && <p className="novedad__detalle">{n.detalle}</p>}
                      <ChipsAdjuntos novedadId={n.id} />
                      <div className="novedad__pie">
                        <span className="mini tenue">
                          {formatearFecha(n.fecha)}
                          {n.registradoPor && ` · lo reportó ${n.registradoPor}`}
                        </span>
                        <button
                          className="btn btn--fantasma btn--chico no-imprimir"
                          style={{ marginLeft: 'auto' }}
                          onClick={() => setNovedadAbierta(n)}
                        >
                          Abrir
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        )}

        {vista === 'ficha' && (
          <div className="grid grid--2">
            <Panel titulo="Quiénes son" comoLista>
              <Item
                avatar={<Avatar nombre={inquilino?.nombre ?? '—'} />}
                titulo={inquilino?.nombre ?? '—'}
                sub={['Inquilino', documentoDe(inquilino)].filter(Boolean).join(' · ')}
                fin={<span className="mini tenue">{inquilino?.telefono?.trim() ? `Tel. ${inquilino.telefono.trim()}` : inquilino?.email ?? ''}</span>}
              />
              <Item
                avatar={<Avatar nombre={propietario?.nombre ?? '—'} />}
                titulo={propietario?.nombre ?? '—'}
                sub={`Propietario · ${propietario?.cbu ? `CBU ${propietario.cbu}` : 'sin CBU cargado'}`}
                fin={<span className="mini tenue">{propietario?.telefono?.trim() ? `Tel. ${propietario.telefono.trim()}` : ''}</span>}
              />
              {propiedad && (
                <Item
                  avatar={<Avatar nombre={propiedad.codigo} />}
                  titulo={`${propiedad.codigo} · ${direccionDe(propiedad)}`}
                  sub={propiedad.barrio}
                />
              )}
            </Panel>

            <Panel titulo="Condiciones">
              <div className="pila" style={{ gap: 10 }}>
                {[
                  ['Alquiler inicial', formatearMoneda(contrato.montoInicial, contrato.moneda)],
                  ['Actualización', `${ETIQUETA_INDICE[contrato.indiceAjuste]}, cada ${contrato.mesesAjuste} meses`],
                  ['Tus honorarios', `${contrato.comisionAdminPct} % del alquiler cobrado`],
                  ['Punitorio', `${contrato.punitorioDiarioPct} % por día de atraso`],
                  ['Depósito', formatearMoneda(contrato.depositoGarantia, contrato.moneda)],
                  ['Vence', `el día ${contrato.diaVencimiento} de cada mes`],
                ].map(([et, val]) => (
                  <div className="fila" key={et} style={{ justifyContent: 'space-between', gap: 12 }}>
                    <span className="tenue mini">{et}</span>
                    <strong style={{ fontSize: 13.5 }}>{val}</strong>
                  </div>
                ))}
              </div>

              {contrato.conceptosFijos.length > 0 && (
                <>
                  <h3 style={{ marginTop: 18, marginBottom: 8 }}>Además del alquiler</h3>
                  <div className="pila" style={{ gap: 8 }}>
                    {contrato.conceptosFijos.map((cf) => (
                      <div className="fila" key={cf.id} style={{ justifyContent: 'space-between' }}>
                        <span className="mini">
                          {cf.descripcion}
                        </span>
                        <span className="mini tenue">importe al cobrar</span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {contrato.notas && <p className="mini tenue" style={{ marginTop: 16 }}>{contrato.notas}</p>}
            </Panel>
          </div>
        )}
      </div>

      {editando && (
        <FormularioContrato
          contrato={contrato}
          onCerrar={() => setEditando(false)}
          onGuardar={(c) => {
            guardar(c);
            setEditando(false);
          }}
          onEliminar={() => {
            setEditando(false);
            setConfirmandoBorrado(true);
          }}
        />
      )}

      {confirmandoBorrado && (
        <ConfirmarBorrado
          coleccion="contratos"
          id={contrato.id}
          nombre={`${contrato.numero} · ${inquilino?.nombre ?? ''}`}
          queEs="el contrato"
          onConfirmar={() => {
            eliminar('contratos', contrato.id);
            navegar('/contratos');
          }}
          onCerrar={() => setConfirmandoBorrado(false)}
        />
      )}

      {cobrando && (
        <PagoModal
          cuota={cobrando}
          onCerrar={() => setCobrando(null)}
          onIrACuota={setCobrando}
        />
      )}
      {recibosDe && <RecibosModal cuota={recibosDe} onCerrar={() => setRecibosDe(null)} />}
      {renovando && (
        <RenovacionModal
          contrato={contrato}
          onCerrar={() => setRenovando(false)}
          onRenovado={(nuevo) => {
            setRenovando(false);
            navegar(`/contratos/${nuevo.id}`);
          }}
        />
      )}

      {novedadAbierta && (
        <NovedadModal novedad={novedadAbierta} onCerrar={() => setNovedadAbierta(null)} />
      )}
    </>
  );
}

/**
 * Cobranza: el valor de la cuota de este mes, para cambiarlo a mano cuando
 * haga falta. Rige desde este mes y las actualizaciones siguientes se
 * calculan sobre él. Una cuota ya cobrada no se toca: ahí lo cobrado ya es
 * el alquiler.
 */
function ValorCuotaActual({ contrato }: { contrato: Contrato }) {
  const db = useDb();
  const cambiar = useApp((e) => e.cambiarAlquilerDeCuota);
  const periodo = periodoActual();
  const cuota = db.cuotas.find(
    (c) => c.contratoId === contrato.id && c.periodo === periodo && c.estado !== 'anulada',
  );
  const alquiler = cuota?.items.find((i) => i.tipo === 'alquiler');
  const cobrada = cuota ? db.pagos.some((p) => p.cuotaId === cuota.id) : false;
  const [valor, setValor] = useState<string | null>(null);
  const [guardado, setGuardado] = useState(false);
  if (contrato.estado !== 'activo') return null;

  const actual = alquiler?.monto ?? 0;
  const texto = valor ?? String(actual);
  const numero = Number(texto);
  const valido = texto.trim() !== '' && Number.isFinite(numero) && numero > 0;
  const cambio = valido && Math.abs(numero - actual) > 0.001;

  let ayuda: string;
  if (!cuota || !alquiler) ayuda = `Todavía no se emitió la cuota de ${formatearPeriodo(periodo, true)}.`;
  else if (cobrada) ayuda = 'Esta cuota ya se cobró: lo cobrado es el alquiler. Se puede cambiar en la cuota del mes que viene.';
  else if (alquiler.pactado && alquiler.montoOriginal !== undefined)
    ayuda = `Cambiado a mano (el calculado era ${formatearMoneda(alquiler.montoOriginal, contrato.moneda)}). Las actualizaciones siguientes se calculan sobre este valor.`;
  else ayuda = 'Es el alquiler de este mes. Si lo cambiás, las actualizaciones siguientes se calculan sobre el valor nuevo.';

  return (
    <Panel titulo="Cobranza" subtitulo={`Cuota de ${formatearPeriodo(periodo, true)}`} clase="no-imprimir">
      <div className="fila" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px' }}>
          <Campo etiqueta="Valor de la cuota actual (alquiler)" ayuda={guardado ? 'Guardado.' : ayuda}>
            <input
              className="entrada-num"
              type="number"
              min={0}
              step="0.01"
              disabled={!alquiler || cobrada}
              value={alquiler ? texto : ''}
              onChange={(e) => {
                setValor(e.target.value);
                setGuardado(false);
              }}
            />
          </Campo>
        </div>
        <button
          className="btn btn--primario"
          disabled={!alquiler || cobrada || !cambio}
          onClick={() => {
            if (!cuota) return;
            cambiar(cuota.id, numero);
            setValor(null);
            setGuardado(true);
          }}
        >
          Guardar
        </button>
      </div>
    </Panel>
  );
}
