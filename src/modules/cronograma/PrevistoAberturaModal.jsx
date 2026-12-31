import React from 'react';
import { Modal } from '../../components/Modals';
import { formatBRL } from '../../utils/formatters';
import { fmtPct100, derivarStatus, linhasVisiveisDoPrevisto } from './medicaoMensalPure';

// Larguras das 11 colunas, na mesma ordem da tabela da Medição.
const LARGURAS = [70, 340, 120, 95, 95, 60, 80, 140, 90, 130, 130];
const rodape = { padding: '0 10px', height: 30 };

// A medição como estava ao ser aberta. Só leitura: tudo vem do retrato gravado, nada do
// cronograma atual. `onGravar` só chega quando ainda dá pra gravar (medição aberta).
export function PrevistoAberturaModal({ subtitulo, previsto, onGravar, gravando, onClose }) {
  const [recolhidos, setRecolhidos] = React.useState(() => new Set());
  const linhas = linhasVisiveisDoPrevisto(previsto?.linhas, recolhidos);
  const totais = previsto?.totais;

  const alternar = (id) => setRecolhidos(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  return (
    <Modal title="Previsto na abertura" subtitle={subtitulo} onClose={onClose} size="xl" overlay={false} draggable resizable
      footer={
        <>
          {previsto && (
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)', marginRight: 'auto' }}>
              Retrato de {new Date(previsto.geradoEm).toLocaleString('pt-BR')}
            </span>
          )}
          <button className="btn btn-ghost" onClick={onClose}>Fechar</button>
        </>
      }>
      {!previsto ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '32px 16px', textAlign: 'center', fontSize: 13.5 }}>
          <div>Esta medição não tem o retrato da abertura.</div>
          {onGravar && (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', maxWidth: 520 }}>
                Gravar agora registra o cronograma de hoje: o que já foi reprogramado para outro mês não entra,
                nem os itens fora do mês. Depois de gravado, não é substituído.
              </div>
              <button type="button" className="btn btn-dark" onClick={onGravar} disabled={gravando}>
                {gravando ? 'Gravando…' : 'Gravar a partir do cronograma de hoje'}
              </button>
            </>
          )}
        </div>
      ) : (
        <div style={{ overflow: 'auto', maxHeight: '65vh' }}>
          <table className="tbl tbl-lista tbl-medicao" style={{ minWidth: 1240, '--lista-row-h': '24px' }}>
            <colgroup>
              {LARGURAS.map((w, i) => <col key={i} style={{ width: w }} />)}
            </colgroup>
            <thead>
              <tr className="band-row">
                <th colSpan={3}>ETAPA / TAREFA</th>
                <th colSpan={3}>PRAZO</th>
                <th colSpan={3}>AVANÇO</th>
                <th colSpan={2}>FINANCEIRO</th>
              </tr>
              <tr>
                <th>SERVIÇO</th>
                <th>DESCRIÇÃO</th>
                <th>PAVIMENTO</th>
                <th className="center">INÍCIO</th>
                <th className="center">TÉRMINO</th>
                <th className="center">DUR.</th>
                <th className="center">PESO %</th>
                <th className="center">% EXECUTADO</th>
                <th className="center">% MEDIDO</th>
                <th className="right">VALOR A MEDIR</th>
                <th className="right">VALOR MEDIDO</th>
              </tr>
            </thead>
            <tbody>
              {linhas.map(l => {
                const grupo = l.tipo === 'grupo';
                const nivelGrupo = l.nivel <= 0 ? 'l0' : l.nivel === 1 ? 'l1' : 'l2';
                const status = grupo ? null : derivarStatus({ percExecutado: l.exec });
                return (
                  <tr key={(grupo ? 'g' : '') + l.id} className={grupo ? `lista-row-group lista-row-group-${nivelGrupo}` : undefined}
                    style={grupo ? { fontWeight: 600 } : undefined}>
                    <td className="num">{l.numero}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: l.nivel * 20 }}>
                        {grupo ? (
                          <button className="lista-toggle" onClick={() => alternar(l.id)}
                            title={recolhidos.has(l.id) ? 'Expandir' : 'Recolher'}>
                            {recolhidos.has(l.id) ? '▶' : '▼'}
                          </button>
                        ) : <span style={{ width: 20, flexShrink: 0, display: 'inline-block' }} />}
                        <span style={grupo ? { fontWeight: 700 } : undefined}>{l.descricao}</span>
                      </div>
                    </td>
                    <td>{l.pavimento || ''}</td>
                    <td className="center num">{l.dataInicio}</td>
                    <td className="center num">{l.dataTermino}</td>
                    <td className="center num">{l.duracaoDias}</td>
                    <td className="center num">{fmtPct100(l.peso)}</td>
                    <td className={grupo ? 'right num' : undefined}>
                      {grupo ? fmtPct100(l.exec) : (
                        <div className="progress-row">
                          <div className={'progress' + (status === 'concluida' ? ' success' : status === 'pendente' ? ' danger' : '')}>
                            <span style={{ width: `${Math.min(100, l.exec)}%` }} />
                          </div>
                          <span className="pct">{fmtPct100(l.exec)}</span>
                        </div>
                      )}
                    </td>
                    <td className="center num">{fmtPct100(l.med)}</td>
                    <td className="right num">{formatBRL(l.valor, 2)}</td>
                    <td className="right num">{formatBRL((l.valor * l.med) / 100, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ background: 'var(--brand-700)', color: '#fff', fontWeight: 600 }}>
                <td colSpan={6} style={rodape}>TOTAL GERAL · {totais.qtd} atividades</td>
                <td className="center num" style={rodape}>{fmtPct100(totais.peso)}</td>
                <td className="num" style={rodape}>{fmtPct100(totais.exec)}</td>
                <td className="center num" style={rodape}>{fmtPct100(totais.med)}</td>
                <td className="right num" style={rodape}>{formatBRL(totais.valor, 2)}</td>
                <td className="right num" style={rodape}>{formatBRL(totais.valorAMedir, 2)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Modal>
  );
}
