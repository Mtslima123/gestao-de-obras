import React from 'react';
import { Icon } from '../../components/Icons';
import { AppData } from '../../utils/data';
import { useToast, Modal } from '../../components/Modals';
import { orcamentosService } from './orcamentos.service';
import { logger } from '../../services/logger';
import { friendlyError } from '../../utils/friendlyError';
import { isNetworkError, connectivity, useRetryOnReconnect } from '../../utils/connectivity';
import { OfflineFallback } from '../../components/OfflineFallback';
import { vinculoService } from './vinculoService';
import { supabase } from '../../services/supabase';
import { migrateEtapas } from '../cronograma/ganttUtils';
import { invalidateOcCache } from '../cronograma/cronogramaCache';
import { isoToBR } from '../cronograma/cronogramaDateUtils';
import { formatBRL } from '../../utils/formatters';
import { moduloSomenteLeitura, isAdmin, obrasPermitidas } from '../../utils/permissions';
import { conjuntoDePais, calcularTotaisItens } from './itensHierarquia';
import { avaliarSubstituicao } from './importacaoOrcamentoPure';
// Casca mobile do Sistema Completo (só entra em ação com layoutMobileCompleto; ver OrcamentoDetalhe).
import { codigoDoNovoItem } from '../mobile/full/orcamentos/orcamentoMobilePure';
const OrcamentoDetalheMobile = React.lazy(() => import('../mobile/full/orcamentos/OrcamentoDetalheMobile').then(m => ({ default: m.OrcamentoDetalheMobile })));

// Orçamentos — lista + detalhe com composição
const { brl: brlOR } = AppData;
const brlFull = formatBRL;


// OrcamentoLista recebe orcamentos já buscados pelo screen pai
const OrcamentoLista = ({ onOpen, onNovo, orcamentos = [], loading = false, offline = false, onRetry, userProfile, pagina = 1, total = 0, perPage = 12, onPagina, busca = '', onBusca, buscando = false }) => {
  const filtered = orcamentos;
  const totalPaginas = Math.max(1, Math.ceil(total / perPage));

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Orçamentos</h1>
        </div>
        {isAdmin(userProfile) && (
          <div className="page-actions">
            <button className="btn btn-primary" onClick={onNovo}><Icon name="plus" size={15} />Novo orçamento</button>
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 12, marginTop: 'var(--gap)', marginBottom: 'var(--gap)' }}>
        <div style={{ flex: 1 }} />
        <input className="input input-search" placeholder="Buscar por código ou obra…" style={{ width: 300 }}
          value={busca} onChange={e => onBusca?.(e.target.value)} />
      </div>

      {loading ? (
        <div className="obra-card-grid">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="obra-card" style={{ paddingTop: 18, pointerEvents: 'none' }}>
              <div className="skeleton" style={{ height: 14, width: '40%', marginBottom: 8 }} />
              <div className="skeleton" style={{ height: 18, width: '70%' }} />
            </div>
          ))}
        </div>
      ) : offline ? (
        <OfflineFallback onRetry={onRetry} />
      ) : filtered.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)', fontSize: 14 }}>
          {buscando ? 'Nenhum orçamento encontrado' : 'Nenhum orçamento cadastrado'}
        </div>
      ) : (
        <div className="obra-card-grid">
          {filtered.map((o) => (
            <div
              key={o.id}
              className="obra-card"
              style={{ paddingTop: 18 }}
              onClick={() => onOpen(o)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(o); } }}
            >
              <div className="obra-card-head">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="obra-card-id">{o.obraSigla || ' '}</div>
                  <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-muted)', marginBottom: 3 }}>
                    {o.id}
                  </div>
                  <div className="obra-card-name">{o.obra}</div>
                </div>
                <span className={'badge ' + (o.obraStatus === 'concluida' ? 'success' : 'info')} style={{ flexShrink: 0 }}>
                  {o.obraStatus === 'concluida' ? 'Concluída' : 'Em execução'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && !offline && (buscando || total > 0) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'var(--gap)', flexWrap: 'wrap', gap: 8 }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            {buscando
              ? `${filtered.length} resultado${filtered.length !== 1 ? 's' : ''}`
              : `Mostrando ${(pagina - 1) * perPage + 1}–${Math.min(pagina * perPage, total)} de ${total} orçamento${total !== 1 ? 's' : ''}`}
          </span>
          {!buscando && totalPaginas > 1 && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button className="icon-btn" disabled={pagina === 1} onClick={() => onPagina(pagina - 1)} title="Página anterior"><Icon name="chevron-left" size={14} /></button>
              <span style={{ fontSize: 12.5, minWidth: 60, textAlign: 'center' }}>{pagina} / {totalPaginas}</span>
              <button className="icon-btn" disabled={pagina >= totalPaginas} onClick={() => onPagina(pagina + 1)} title="Próxima página"><Icon name="chevron-right" size={14} /></button>
            </div>
          )}
        </div>
      )}

    </>
  );
};

// ── Importação de base orçamentária (Excel/CSV) ───────────────────────────────
const ImportarOrcamentoModal = ({ orcamento, user, existingItems, onImport, onClose }) => {
  const toast = useToast();
  const [step, setStep]         = React.useState(1);
  const [rows, setRows]         = React.useState([]);
  const [erros, setErros]       = React.useState([]);
  const [removidos, setRemo]    = React.useState(new Set());
  const [modo, setModo]         = React.useState('substituir');
  const [parsing, setParsing]   = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const fileRef = React.useRef();

  const ALIASES = {
    codigo:         ['código', 'codigo', 'code', 'cod'],
    nome:           ['nome', 'descrição', 'descricao', 'name', 'description', 'desc'],
    quantidade:     ['quantidade', 'qtd', 'qty', 'quantity'],
    unidade:        ['unidade', 'un', 'unit'],
    valor_unitario: ['valor unitário', 'valor unit', 'unit price', 'preco', 'preço', 'v.unit'],
  };

  const detectCol = (headers, field) =>
    headers.findIndex(h => ALIASES[field].some(a => String(h).toLowerCase().trim().startsWith(a)));

  const validate = React.useCallback((rowList, modoAtual) => {
    const lista = [];
    const codigos = new Set();
    const existentes = new Set(existingItems.map(it => it.codigo));
    rowList.forEach((r, i) => {
      if (!r.codigo)
        lista.push({ rowIdx: i, tipo: 'Erro', descricao: 'Código vazio' });
      else if (!/^\d+(\.\d+)*$/.test(r.codigo))
        lista.push({ rowIdx: i, tipo: 'Erro', descricao: `Código inválido: "${r.codigo}"` });
      else if (codigos.has(r.codigo))
        lista.push({ rowIdx: i, tipo: 'Erro', descricao: `Código duplicado: ${r.codigo}` });
      else if (modoAtual === 'adicionar' && existentes.has(r.codigo))
        lista.push({ rowIdx: i, tipo: 'Aviso', descricao: `Código já existe: ${r.codigo}` });

      if (!r.nome)
        lista.push({ rowIdx: i, tipo: 'Aviso', descricao: 'Nome vazio' });

      if (r.codigo && r.codigo.includes('.')) {
        const parent = r.codigo.split('.').slice(0, -1).join('.');
        if (!rowList.some(x => x.codigo === parent))
          lista.push({ rowIdx: i, tipo: 'Aviso', descricao: `Grupo pai não encontrado: ${parent}` });
      }
      if (r.codigo) codigos.add(r.codigo);
    });
    return lista;
  }, [existingItems]);

  const parseFile = async (file) => {
    if (file.size > 25 * 1024 * 1024) {
      toast('Arquivo muito grande. Máximo: 25 MB', { tone: 'error', icon: 'alert' });
      return;
    }
    setParsing(true);
    try {
      const XLSX = await import('xlsx');       // carregado sob demanda (fora do bundle inicial)
      const buf = await file.arrayBuffer();
      const wb  = XLSX.read(buf, { type: 'array' });
      const ws  = wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      const hdrIdx = raw.findIndex(r => r.some(c => String(c).trim()));
      if (hdrIdx === -1) { toast('Planilha vazia ou sem cabeçalho reconhecível', { tone: 'error', icon: 'alert' }); return; }
      const headers = raw[hdrIdx].map(c => String(c).toLowerCase().trim());
      const cols = {
        codigo:         detectCol(headers, 'codigo'),
        nome:           detectCol(headers, 'nome'),
        quantidade:     detectCol(headers, 'quantidade'),
        unidade:        detectCol(headers, 'unidade'),
        valor_unitario: detectCol(headers, 'valor_unitario'),
      };
      const parsed = raw.slice(hdrIdx + 1)
        .filter(r => r.some(c => String(c).trim()))
        .map((r, i) => ({
          rowIdx:         i,
          codigo:         String(r[cols.codigo]  ?? '').trim(),
          nome:           String(r[cols.nome]    ?? '').trim(),
          quantidade:     parseFloat(r[cols.quantidade])     || 0,
          unidade:        (String(r[cols.unidade] ?? 'UN').trim().toUpperCase().slice(0, 8)) || 'UN',
          valor_unitario: parseFloat(r[cols.valor_unitario]) || 0,
        }));
      setRows(parsed);
      setErros(validate(parsed, modo));
      setRemo(new Set());
      setStep(2);
    } catch (e) {
      logger.error('erro ao ler planilha', { module: 'orcamento', action: 'lerPlanilha', err: e });
      toast('Erro ao ler a planilha: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setParsing(false);
    }
  };

  const downloadTemplate = async () => {
    const XLSX = await import('xlsx');           // carregado sob demanda (fora do bundle inicial)
    const wb   = XLSX.utils.book_new();
    const data = [
      ['Código', 'Nome', 'Quantidade', 'Unidade', 'Valor Unitário'],
      ['001',       'Serviços Iniciais',      0,  '',   0    ],
      ['001.01',    'Projetos',               0,  '',   0    ],
      ['001.01.01', 'Projeto de Arquitetura', 1, 'VB', 15000],
      ['001.01.02', 'Projeto Estrutural',     1, 'VB', 12000],
      ['001.02',    'Licenças',               0,  '',   0    ],
      ['001.02.01', 'Alvará de Construção',   1, 'VB',  3000],
    ];
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }, { wch: 10 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Modelo');
    XLSX.writeFile(wb, 'modelo-orcamento.xlsx');
  };

  const visibleRows  = rows.filter(r => !removidos.has(r.rowIdx));
  const errosAtivos  = erros.filter(e => !removidos.has(e.rowIdx));
  const temErro      = errosAtivos.some(e => e.tipo === 'Erro');
  const qtdGrupos    = visibleRows.filter(r => visibleRows.some(x => x.codigo !== r.codigo && x.codigo.startsWith(r.codigo + '.'))).length;
  const qtdFolhas    = visibleRows.length - qtdGrupos;

  const handleConfirmar = () => {
    const validos  = visibleRows.filter(r => !errosAtivos.some(e => e.rowIdx === r.rowIdx && e.tipo === 'Erro'));
    const newItems = validos.map((r, i) => ({
      id:             'tmp-' + Math.random().toString(36).slice(2),
      orcamento_id:   orcamento.id,
      codigo:         r.codigo,
      nome:           r.nome,
      quantidade:     r.quantidade,
      unidade:        r.unidade,
      valor_unitario: r.valor_unitario,
      valor_total:    0,
      ordem:          i,
      _new:           true,
    }));
    onImport(newItems, modo);
    onClose();
  };

  const footer = (
    <div className="import-rodape" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {[1, 2].map(s => (
          <div key={s} style={{ width: 8, height: 8, borderRadius: 4, background: step >= s ? 'var(--brand)' : 'var(--border-strong)' }} />
        ))}
        <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 4 }}>
          {step === 1 ? 'Carregar arquivo' : 'Revisar e confirmar'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        {step === 2 && <button className="btn btn-ghost" onClick={() => setStep(1)}>Voltar</button>}
        <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
        {step === 2 && (
          <button
            className="btn btn-primary"
            onClick={handleConfirmar}
            disabled={temErro}
            title={temErro ? 'Corrija ou remova as linhas com erro antes de importar' : ''}
          >
            <Icon name="check" size={14} />
            Confirmar importação ({visibleRows.length} itens)
          </button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      title="Importar Base Orçamentária"
      overlay={false}
      subtitle={
        step === 1
          ? 'Carregue uma planilha Excel ou CSV'
          : `${visibleRows.length} linhas · ${errosAtivos.filter(e => e.tipo === 'Erro').length} erros · ${errosAtivos.filter(e => e.tipo === 'Aviso').length} avisos`
      }
      onClose={onClose}
      size="xl"
      footer={footer}
    >
      {/* Step 1 — Upload */}
      {step === 1 && (
        <div className="stack" style={{ gap: 20 }}>
          <div
            className={'import-dropzone' + (dragging ? ' over' : '')}
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f) parseFile(f); }}
            onClick={() => fileRef.current?.click()}
          >
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
              onChange={e => { if (e.target.files[0]) parseFile(e.target.files[0]); }} />
            {parsing ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>Lendo arquivo…</div>
            ) : (
              <>
                <div style={{ fontSize: 36, marginBottom: 10 }}>📂</div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Clique ou arraste o arquivo aqui</div>
                <div style={{ color: 'var(--text-muted)', fontSize: 12.5, marginTop: 4 }}>
                  Aceita XLSX, XLS e CSV · colunas: Código, Nome, Quantidade, Unidade, Valor Unitário
                </div>
              </>
            )}
          </div>

          <div>
            <div style={{ fontWeight: 600, fontSize: 12, textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--text-muted)', marginBottom: 10 }}>
              Modo de importação
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              {[
                { val: 'substituir', label: 'Substituir itens existentes',   desc: 'Remove tudo e importa a planilha' },
                { val: 'adicionar',  label: 'Adicionar aos itens existentes', desc: 'Mantém itens atuais e adiciona os novos' },
              ].map(opt => (
                <label key={opt.val} style={{
                  flex: 1, border: '1px solid', cursor: 'pointer', borderRadius: 8, padding: '12px 14px',
                  borderColor: modo === opt.val ? 'var(--brand)' : 'var(--border)',
                  background:  modo === opt.val ? 'var(--brand-tint)' : 'var(--surface)',
                  transition: 'all .12s',
                }}>
                  <input type="radio" name="modo" value={opt.val} checked={modo === opt.val}
                    onChange={() => setModo(opt.val)} style={{ display: 'none' }} />
                  <div style={{ fontWeight: 600, fontSize: 13, color: modo === opt.val ? 'var(--brand)' : 'var(--text)' }}>
                    {opt.label}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{opt.desc}</div>
                </label>
              ))}
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
            <button className="btn btn-ghost btn-sm" onClick={downloadTemplate}>
              <Icon name="download" size={13} />Baixar modelo de importação
            </button>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Modelo com colunas obrigatórias e exemplos de hierarquia
            </span>
          </div>
        </div>
      )}

      {/* Step 2 — Preview + erros */}
      {step === 2 && (
        <div className="stack" style={{ gap: 16 }}>
          {/* KPIs de resumo */}
          <div style={{ display: 'flex', gap: 12 }}>
            {[
              { label: 'Total',    val: visibleRows.length },
              { label: 'Grupos',   val: qtdGrupos },
              { label: 'Folhas',   val: qtdFolhas },
              { label: 'Erros',    val: errosAtivos.filter(e => e.tipo === 'Erro').length,  color: '#dc2626' },
              { label: 'Avisos',   val: errosAtivos.filter(e => e.tipo === 'Aviso').length, color: '#d97706' },
            ].map((s, i) => (
              <div key={i} style={{
                flex: 1, padding: '10px 14px', borderRadius: 8, textAlign: 'center',
                background: 'var(--surface-muted)', border: '1px solid var(--border)',
              }}>
                <div style={{ fontSize: 20, fontWeight: 700, color: s.color || 'var(--text)' }}>{s.val}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{s.label}</div>
              </div>
            ))}
          </div>

          {/* Grade de erros */}
          {errosAtivos.length > 0 && (
            <div className="import-erros" style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
              <div style={{ padding: '8px 14px', fontWeight: 600, fontSize: 12, background: 'var(--surface-muted)', borderBottom: '1px solid var(--border)' }}>
                Problemas encontrados
              </div>
              <table className="tbl" style={{ fontSize: 12.5 }}>
                <thead>
                  <tr>
                    <th style={{ width: 60 }}>Linha</th>
                    <th style={{ width: 70 }}>Tipo</th>
                    <th>Descrição</th>
                    <th style={{ width: 100 }}>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {errosAtivos.map((e, i) => (
                    <tr key={i}>
                      <td className="mono">{e.rowIdx + 2}</td>
                      <td>
                        <span style={{
                          fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 4,
                          background: e.tipo === 'Erro' ? '#fef2f2' : '#fffbeb',
                          color: e.tipo === 'Erro' ? '#dc2626' : '#d97706',
                        }}>
                          {e.tipo}
                        </span>
                      </td>
                      <td style={{ color: 'var(--text-soft)' }}>{e.descricao}</td>
                      <td>
                        <button className="btn btn-sm btn-ghost" style={{ fontSize: 11, padding: '2px 8px', color: '#dc2626' }}
                          onClick={() => setRemo(prev => new Set([...prev, e.rowIdx]))}>
                          Remover linha
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pré-visualização */}
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
            <div style={{ padding: '8px 14px', fontWeight: 600, fontSize: 12, background: 'var(--surface-muted)', borderBottom: '1px solid var(--border)', position: 'sticky', top: 0 }}>
              Pré-visualização ({visibleRows.length} linhas)
            </div>
            <div style={{ maxHeight: 280, overflowY: 'auto' }}>
              <table className="tbl" style={{ fontSize: 12.5 }}>
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>Código</th>
                    <th>Nome</th>
                    <th className="right" style={{ width: 90 }}>Quantidade</th>
                    <th style={{ width: 60 }}>Un.</th>
                    <th className="right" style={{ width: 110 }}>Valor Unit.</th>
                    <th style={{ width: 40 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((r, i) => {
                    const hasErro  = errosAtivos.some(e => e.rowIdx === r.rowIdx && e.tipo === 'Erro');
                    const hasAviso = errosAtivos.some(e => e.rowIdx === r.rowIdx && e.tipo === 'Aviso');
                    const indent   = (r.codigo.split('.').length - 1) * 14;
                    return (
                      <tr key={i} className={hasErro ? 'import-err-row' : hasAviso ? 'import-warn-row' : ''}>
                        <td className="mono" style={{ fontSize: 11.5 }}>{r.codigo}</td>
                        <td style={{ paddingLeft: indent + 10 }}>{r.nome || <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>
                        <td className="right mono">{r.quantidade || '—'}</td>
                        <td>{r.unidade}</td>
                        <td className="right mono">{r.valor_unitario ? brlFull(r.valor_unitario) : '—'}</td>
                        <td>
                          <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, padding: '0 4px' }}
                            title="Remover linha"
                            onClick={() => setRemo(prev => new Set([...prev, r.rowIdx]))}>×</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {temErro && (
            <div style={{ padding: '10px 14px', background: '#fef2f2', borderRadius: 8, fontSize: 13, color: '#dc2626', border: '1px solid #fecaca' }}>
              Corrija ou remova as linhas com <strong>Erro</strong> antes de confirmar.
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

// Célula numérica isolada: mantém o texto em edição em estado LOCAL, então digitar
// não re-renderiza a tabela inteira. Só comunica o pai (onCommit) ao sair do campo.
const NumericCell = React.memo(({ value, displayValue, onCommit, placeholder }) => {
  const [draft, setDraft] = React.useState(null); // null = não está em edição
  const cancelRef = React.useRef(false);          // Esc: descarta sem confirmar
  return (
    <input
      className="orca-cell-input right"
      inputMode="decimal"
      value={draft != null ? draft : displayValue}
      onFocus={() => setDraft(value ? String(value).replace('.', ',') : '')}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (cancelRef.current) { cancelRef.current = false; setDraft(null); return; }
        onCommit(draft ?? ''); setDraft(null);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }      // confirma o que foi digitado
        else if (e.key === 'Escape') { cancelRef.current = true; e.currentTarget.blur(); } // cancela
      }}
      placeholder={placeholder}
    />
  );
});

// Colunas da composição orçamentária + larguras padrão (px). Ordem fixa.
const ORCA_COLS = [
  { id: 'codigo', label: 'Código',      defWidth: 140 },
  { id: 'nome',   label: 'Nome',        defWidth: 300 },
  { id: 'quant',  label: 'Quant.',      defWidth: 100, right: true },
  { id: 'un',     label: 'Un.',         defWidth: 60 },
  { id: 'vunit',  label: 'Valor Unit.', defWidth: 110, right: true },
  { id: 'vtotal', label: 'Valor Total', defWidth: 120, right: true },
  { id: 'acoes',  label: '',            defWidth: 104 },
];

// layoutMobileCompleto: casca mobile do Sistema Completo (celular). Troca só o que se vê (cabeçalho, resumo, filtros e a
// composição em cartões); estado, manipuladores (editar, inserir, excluir, salvar...) e os modais são os mesmos.
const OrcamentoDetalhe = ({ orcamento, onBack, onDelete, user, userProfile, layoutMobileCompleto = false }) => {
  const toast         = useToast();
  const readOnly       = moduloSomenteLeitura(userProfile, 'orcamentos');
  const [items, setItems]           = React.useState([]);
  const [deletedIds, setDeletedIds] = React.useState([]);
  const [dirty, setDirty]           = React.useState(false);
  const [showImport, setShowImport] = React.useState(false);
  const [pendingDelete, setPendingDelete] = React.useState(null); // item aguardando confirmação de exclusão
  const [showDeleteOrc, setShowDeleteOrc] = React.useState(false);
  const [deletingOrc, setDeletingOrc]     = React.useState(false);

  const handleDeleteOrcamento = async () => {
    setDeletingOrc(true);
    await onDelete(orcamento.id, orcamento.obra_id);
    setDeletingOrc(false);
    setShowDeleteOrc(false);
  };

  // Formata número com separadores pt-BR (ex: 1.234,56)
  const fmtNum = (n, dec = 2) =>
    (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });

  // Converte string pt-BR de volta para float (1.234,56 → 1234.56)
  const parseNum = (s) =>
    parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0;
  const [saving, setSaving]         = React.useState(false);
  const [collapsed, setCollapsed]   = React.useState(new Set());
  const [showClearAll, setShowClearAll] = React.useState(false);
  const [clearing, setClearing]     = React.useState(false);
  const [exportingPDF, setExportingPDF] = React.useState(false);
  const [exportingExcel, setExportingExcel] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false); // menu "Exportar" (Excel/PDF)
  const exportRef = React.useRef(null);

  // Card "gruda" sob a topbar ao rolar a página (sticky); a lista rola por dentro do card.
  // Mede a altura do card-header (H) e limita o card-body para o card caber na viewport
  // quando grudado no topo STICKY_TOP.
  const STICKY_TOP = 92; // topbar (60) + 32px de respiro entre as linhas
  const cardHeaderRef = React.useRef(null);
  const composicaoBodyRef = React.useRef(null);
  const [tableMaxH, setTableMaxH] = React.useState(null);
  React.useLayoutEffect(() => {
    const recompute = () => {
      const H = cardHeaderRef.current?.offsetHeight || 0;
      setTableMaxH(Math.max(200, window.innerHeight - STICKY_TOP - H - 24)); // 24px respiro no rodapé
    };
    recompute();
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, [items.length]);

  React.useEffect(() => {
    if (!exportOpen) return;
    const h = (e) => { if (exportRef.current && !exportRef.current.contains(e.target)) setExportOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [exportOpen]);
  // Data de atualização exibida (bump para hoje ao alterar itens; o prop é um snapshot).
  const [dataAtualizada, setDataAtualizada] = React.useState(orcamento.data);

  // Larguras de coluna ajustáveis (por orçamento, persistidas no navegador)
  const [colWidths, setColWidths] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(`ls_orca_widths_${orcamento.id}`) || 'null') || {}; }
    catch { return {}; }
  });
  React.useEffect(() => {
    try { localStorage.setItem(`ls_orca_widths_${orcamento.id}`, JSON.stringify(colWidths)); } catch { /* ignore */ }
  }, [colWidths, orcamento.id]);
  const getColW = (id) => colWidths[id] ?? ORCA_COLS.find(c => c.id === id)?.defWidth ?? 100;
  const tableWidth = ORCA_COLS.reduce((s, c) => s + getColW(c.id), 0);
  const startColResize = (ev, id) => {
    ev.preventDefault(); ev.stopPropagation();
    const startX = ev.clientX;
    const startW = getColW(id);
    const onMove = (e2) => setColWidths(prev => ({ ...prev, [id]: Math.max(50, startW + e2.clientX - startX) }));
    const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Auto-ajuste de largura (duplo-clique na alça): mede o maior conteúdo da coluna via Canvas.
  const autoFitCol = (id) => {
    if (id === 'acoes') return;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = id === 'nome' ? '13px system-ui, sans-serif'
             : id === 'codigo' ? '600 11.5px ui-monospace, monospace'
             : '12px ui-monospace, monospace';
    const col = ORCA_COLS.find(c => c.id === id);
    const cellText = (it) => {
      const hasKids = parentSet.has(it.codigo);
      switch (id) {
        case 'codigo': return it.codigo || '';
        case 'nome':   return it.nome || '';
        case 'quant':  return hasKids ? '—' : fmtNum(it.quantidade);
        case 'un':     return hasKids ? '—' : (it.unidade || '').toUpperCase();
        case 'vunit':  return hasKids ? '—' : fmtNum(it.valor_unitario);
        case 'vtotal': return brlFull(it.valor_total);
        default:       return '';
      }
    };
    let max = ctx.measureText(col?.label || '').width;
    for (const it of items) {
      let w = ctx.measureText(cellText(it)).width;
      if (id === 'codigo') w += getNivel(it.codigo) * 18 + 30; // indent + chevron + bolinha
      if (w > max) max = w;
    }
    setColWidths(prev => ({ ...prev, [id]: Math.max(50, Math.round(max + 28)) })); // +28 padding lateral
  };

  React.useEffect(() => {
    if (_itensCache[orcamento.id]) { setItems(_itensCache[orcamento.id]); return; }
    orcamentosService.itens.listar(orcamento.id).then(({ data, error }) => {
      if (!error && data && data.length > 0) { _itensCache[orcamento.id] = data; setItems(data); }
    });
  }, [orcamento.id]);

  // Itens vinculados a alguma tarefa do cronograma (indicador na composição)
  const [vinculadoSet, setVinculadoSet] = React.useState(() => new Set());
  // item_id -> nome da tarefa do cronograma vinculada (para o tooltip da bolinha verde)
  const [vinculoTarefaMap, setVinculoTarefaMap] = React.useState({});
  React.useEffect(() => {
    let cancelled = false;
    if (!orcamento.obra_id) { setVinculadoSet(new Set()); setVinculoTarefaMap({}); return; }
    Promise.all([
      vinculoService.listarPorObra(orcamento.obra_id),
      supabase.from('cronogramas').select('etapas').eq('obra_id', orcamento.obra_id).maybeSingle(),
    ]).then(([vinc, cron]) => {
      if (cancelled) return;
      const lista = Array.isArray(vinc) ? vinc : (vinc?.data || []);
      setVinculadoSet(new Set(lista.map(v => v.orcamento_item_id)));
      // Nome das tarefas vem do JSON `etapas` do cronograma (resolve etapa_id -> nome).
      const etapas = migrateEtapas(cron?.data?.etapas || []);
      const nomeById = Object.fromEntries(etapas.map(e => [e.id, e.etapa]));
      setVinculoTarefaMap(Object.fromEntries(
        lista.map(v => [v.orcamento_item_id, nomeById[v.etapa_id] || 'Tarefa removida'])
      ));
    }).catch(err => logger.error('falha ao listar vinculos da obra', { module: 'orcamento', action: 'listarVinculos', err }));
    return () => { cancelled = true; };
  }, [orcamento.obra_id, orcamento.id]);

  // Busca/filtro da tabela de composição (código, nome ou tarefa vinculada + vínculo)
  const [buscaComposicao, setBuscaComposicao] = React.useState('');
  const [filtroVinculoComposicao, setFiltroVinculoComposicao] = React.useState(''); // '' | 'vinculado' | 'nao_vinculado'

  // Códigos protegidos contra exclusão: item vinculado + todos os seus ancestrais
  // (excluir um ancestral apagaria o item vinculado junto).
  const protegidoSet = React.useMemo(() => {
    const s = new Set();
    items.forEach(it => {
      if (!vinculadoSet.has(it.id)) return;
      const parts = it.codigo.split('.');
      for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join('.'));
    });
    return s;
  }, [items, vinculadoSet]);

  // ── Utilitários de hierarquia ──────────────────────────────────────────────
  const getNivel = (codigo) => (codigo.match(/\./g) || []).length;

  // Conjunto de códigos que são "pais" (têm filhos), pré-computado em O(n).
  // Substitui isParent() O(n)-por-linha, que tornava o render O(n²).
  const parentSet = React.useMemo(() => conjuntoDePais(items), [items]);

  // Totais bottom-up (folha = qty × unit; grupo = soma dos filhos diretos) em
  // itensHierarquia.js. Os pais saem da PRÓPRIA lista passada: na importação a lista é a
  // recém-recarregada do banco, não a `items` do render (BUG-014).
  const withTotals = React.useMemo(() => calcularTotaisItens(items), [items]);

  // Itens folha (sem filhos) vinculados/não vinculados — mesma base do card "Itens
  // cadastrados", para os totais baterem entre os cards.
  const itensVinculados = React.useMemo(
    () => withTotals.filter(it => !parentSet.has(it.codigo) && vinculadoSet.has(it.id)),
    [withTotals, parentSet, vinculadoSet]
  );
  const itensNaoVinculados = React.useMemo(
    () => withTotals.filter(it => !parentSet.has(it.codigo) && !vinculadoSet.has(it.id)),
    [withTotals, parentSet, vinculadoSet]
  );

  // Próximo código de mesmo nível (irmão seguinte)
  const nextCode = (refCodigo, list) => {
    const parts  = refCodigo.split('.');
    const parent = parts.slice(0, -1).join('.');
    const nivel  = getNivel(refCodigo);
    const siblings = list
      .filter(it =>
        getNivel(it.codigo) === nivel &&
        it.codigo.split('.').slice(0, -1).join('.') === parent
      )
      .map(it => parseInt(it.codigo.split('.').pop(), 10))
      .filter(n => !isNaN(n));
    const next     = siblings.length ? Math.max(...siblings) + 1 : 1;
    const prefix   = parent ? parent + '.' : '';
    // Preserva a largura do último segmento do código de referência (001→3, 01→2)
    const padWidth = parts[parts.length - 1].length;
    return prefix + String(next).padStart(padWidth, '0');
  };

  // Linha visível se nenhum ancestral estiver colapsado
  const isVisible = (codigo) => {
    const parts = codigo.split('.');
    for (let i = 1; i < parts.length; i++) {
      if (collapsed.has(parts.slice(0, i).join('.'))) return false;
    }
    return true;
  };

  // Pré-computa itens visíveis para evitar re-cálculo por linha no render
  const visibleItems = React.useMemo(() => {
    const busca = buscaComposicao.trim().toLowerCase();
    if (busca || filtroVinculoComposicao) {
      const matchedCodes = new Set();
      withTotals.forEach(it => {
        if (parentSet.has(it.codigo)) return; // só folha pode estar vinculada
        if (filtroVinculoComposicao === 'vinculado' && !vinculadoSet.has(it.id)) return;
        if (filtroVinculoComposicao === 'nao_vinculado' && vinculadoSet.has(it.id)) return;
        if (busca) {
          const tarefa = (vinculoTarefaMap[it.id] || '').toLowerCase();
          const alvo = `${it.codigo} ${it.nome || ''}`.toLowerCase();
          if (!alvo.includes(busca) && !tarefa.includes(busca)) return;
        }
        matchedCodes.add(it.codigo);
      });
      // Busca por código/nome de grupo só se aplica sem filtro de vínculo (grupo não vincula)
      if (busca && !filtroVinculoComposicao) {
        withTotals.forEach(it => {
          if (!parentSet.has(it.codigo)) return;
          const alvo = `${it.codigo} ${it.nome || ''}`.toLowerCase();
          if (alvo.includes(busca)) matchedCodes.add(it.codigo);
        });
      }
      const withAncestors = new Set();
      matchedCodes.forEach(codigo => {
        const parts = codigo.split('.');
        for (let i = 1; i <= parts.length; i++) withAncestors.add(parts.slice(0, i).join('.'));
      });
      return withTotals.filter(it => withAncestors.has(it.codigo));
    }
    if (!collapsed.size) return withTotals;
    return withTotals.filter(it => isVisible(it.codigo));
  }, [withTotals, collapsed, buscaComposicao, filtroVinculoComposicao, parentSet, vinculadoSet, vinculoTarefaMap]);

  // Colapsa todos os grupos no nível maxNivel; -1 = expandir tudo
  const collapseToLevel = (maxNivel) => {
    if (maxNivel < 0) { setCollapsed(new Set()); return; }
    const next = new Set();
    items.forEach(it => {
      if (getNivel(it.codigo) === maxNivel && parentSet.has(it.codigo))
        next.add(it.codigo);
    });
    setCollapsed(next);
  };

  // ── Operações de linha ─────────────────────────────────────────────────────
  // Quantidade e Valor Unitário não fazem sentido negativos (item de composição de
  // orçamento) — sem isso, dava pra digitar um valor negativo e ele ia direto pro banco.
  const CAMPOS_NAO_NEGATIVOS = new Set(['quantidade', 'valor_unitario']);
  const editCell = (id, field, value) => {
    const v = CAMPOS_NAO_NEGATIVOS.has(field) && typeof value === 'number' ? Math.max(0, value) : value;
    setItems(prev => prev.map(it =>
      it.id === id ? { ...it, [field]: v, _dirty: true } : it
    ));
    setDirty(true);
  };

  // Garante que `ordem` == posição no array, para o reload (que ordena por ordem,codigo)
  // refletir exatamente a ordem exibida. Marca como dirty os itens já existentes que mudaram.
  const reindexOrdem = (list) => list.map((it, i) =>
    it.ordem === i ? it : { ...it, ordem: i, _dirty: it._new ? it._dirty : true });

  const makeNewRow = (codigo, ordem) => ({
    id: 'tmp-' + Math.random().toString(36).slice(2),
    orcamento_id: orcamento.id,
    codigo,
    nome: '',
    quantidade: 0,
    unidade: 'UN',
    valor_unitario: 0,
    valor_total: 0,
    ordem,
    _new: true,
  });

  const addBelow = (refCodigo) => {
    const parts  = refCodigo.split('.');
    const parent = parts.slice(0, -1).join('.'); // '' para item de raiz
    const newCode = nextCode(refCodigo, items);
    // Insere no FIM do bloco de irmãos: último item sob o mesmo pai (ou fim da lista, na raiz).
    let insertIdx = items.length - 1;
    if (parent) {
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].codigo === parent || items[i].codigo.startsWith(parent + '.')) { insertIdx = i; break; }
      }
    }
    setItems(prev => {
      const n = [...prev];
      n.splice(insertIdx + 1, 0, makeNewRow(newCode, insertIdx + 1));
      return reindexOrdem(n);
    });
    setDirty(true);
  };

  const addAbove = (refCodigo) => {
    const parts    = refCodigo.split('.');
    const parent   = parts.slice(0, -1).join('.');
    const refNum   = parseInt(parts[parts.length - 1], 10);
    const padWidth = parts[parts.length - 1].length;
    const nivel    = getNivel(refCodigo);

    // Renumera todos os itens cujo segmento no nível `nivel` (mesmo pai) for >= refNum
    // Isso inclui o próprio item de referência e seus descendentes
    const renumber = (list) => list.map(it => {
      const seg = it.codigo.split('.');
      if (seg.length <= nivel) return it;
      const segAtNivel  = parseInt(seg[nivel], 10);
      const sameParent  = seg.slice(0, nivel).join('.') === (parent || '');
      if (sameParent && segAtNivel >= refNum) {
        const newSeg = [...seg];
        newSeg[nivel] = String(segAtNivel + 1).padStart(padWidth, '0');
        return { ...it, codigo: newSeg.join('.'), _dirty: !it._new };
      }
      return it;
    });

    const idx    = items.findIndex(it => it.codigo === refCodigo);
    const ref    = items[idx];
    const newRow = makeNewRow(refCodigo, (ref?.ordem ?? 1) - 1);

    setItems(prev => {
      const renumbered = renumber(prev);
      const n = [...renumbered];
      n.splice(idx, 0, newRow);
      return reindexOrdem(n);
    });
    setDirty(true);
  };

  const addChild = (parentCodigo) => {
    // Próximo filho direto de parentCodigo
    const childNivel = getNivel(parentCodigo) + 1;
    const existingChildren = items.filter(it =>
      getNivel(it.codigo) === childNivel &&
      it.codigo.startsWith(parentCodigo + '.')
    );
    const nums = existingChildren
      .map(it => parseInt(it.codigo.split('.').pop(), 10))
      .filter(n => !isNaN(n));
    const next = nums.length ? Math.max(...nums) + 1 : 1;
    const newCode = parentCodigo + '.' + String(next).padStart(2, '0');

    // Insere após o último filho existente ou logo após o pai
    const parentIdx = items.findIndex(it => it.codigo === parentCodigo);
    const lastChildIdx = existingChildren.length
      ? Math.max(...existingChildren.map(ch => items.findIndex(it => it.codigo === ch.codigo)))
      : parentIdx;

    const newRow = makeNewRow(newCode, lastChildIdx + 1);
    setItems(prev => { const n = [...prev]; n.splice(lastChildIdx + 1, 0, newRow); return reindexOrdem(n); });
    // Garante que o pai fique expandido
    setCollapsed(prev => { const next = new Set(prev); next.delete(parentCodigo); return next; });
    setDirty(true);
  };

  // Sempre pede confirmação antes de excluir uma linha (item ou grupo).
  const requestRemove = (codigo) => {
    const afetados = items.filter(it => it.codigo === codigo || it.codigo.startsWith(codigo + '.'));
    // Item vinculado a uma tarefa do cronograma não pode ser excluído (protege o vínculo).
    if (afetados.some(it => vinculadoSet.has(it.id))) {
      toast('Este item está vinculado a uma tarefa do cronograma. Remova o vínculo antes de excluir.', { tone: 'warning', icon: 'alert-triangle' });
      return;
    }
    const item = items.find(it => it.codigo === codigo);
    setPendingDelete({
      codigo,
      nome: item?.nome || '',
      quantidade: item?.quantidade,
      unidade: item?.unidade,
      isGrupo: afetados.length > 1,
      temQuantidade: afetados.some(it => Number(it.quantidade) > 0),
      count: afetados.length,
    });
  };

  const removeRow = (codigo) => {
    // Rastreia IDs de itens já salvos no banco para deletar no próximo save
    const toDelete = items
      .filter(it => it.codigo === codigo || it.codigo.startsWith(codigo + '.'))
      .filter(it => !it._new)
      .map(it => it.id);
    if (toDelete.length) setDeletedIds(prev => [...prev, ...toDelete]);

    setItems(prev => reindexOrdem(prev.filter(it =>
      it.codigo !== codigo && !it.codigo.startsWith(codigo + '.')
    )));
    setDirty(true);
  };

  const discardChanges = () => {
    orcamentosService.itens.listar(orcamento.id).then(({ data }) => {
      if (data && data.length > 0) { _itensCache[orcamento.id] = data; setItems(data); }
    });
    setDeletedIds([]);
    setDirty(false);
  };

  // Importação grava direto no banco — não exige clicar em "Salvar alterações"
  const handleImport = async (newItems, modo) => {
    // "Substituir" apaga os itens e, em cascata, os vínculos deles com o cronograma (BUG-002).
    // A conferência é no banco, na hora: o vinculadoSet da tela pode estar vazio por carga
    // pendente ou erro. Sem resposta confiável, não substitui.
    if (modo === 'substituir') {
      let consulta;
      try { consulta = await vinculoService.existeVinculoParaOrcamento(orcamento.id); }
      catch (err) { consulta = { error: err }; }
      const decisao = avaliarSubstituicao(consulta);
      if (!decisao.permitido) {
        if (decisao.motivo === 'consulta') logger.error('nao foi possivel conferir vinculos antes de substituir', { module: 'orcamento', action: 'importar.substituir.conferir' });
        toast(decisao.mensagem, { tone: 'warning', icon: 'alert-triangle' });
        return; // nada foi alterado no banco
      }
    }
    // Em "substituir", remove os itens já persistidos antes de inserir os novos
    const idsToDelete = modo === 'substituir'
      ? items.filter(it => !it._new).map(it => it.id)
      : [];
    // Omitir id (DB gera) e user_id (coluna inexistente em orcamento_itens)
    const toInsert = newItems.map(({ _new, _dirty, id, user_id, ...rest }) => rest);

    setSaving(true);
    try {
      // 1) Substituir: deleta os antigos primeiro (evita conflito de código duplicado)
      if (idsToDelete.length) {
        const { error } = await orcamentosService.itens.excluirVarios(idsToDelete);
        if (error) {
          logger.error('erro ao substituir itens na importacao', { module: 'orcamento', action: 'importar.substituir', err: error });
          toast('Erro ao substituir itens. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
          setSaving(false);
          return; // nada foi alterado no banco
        }
        setDeletedIds([]);
      }

      // 2) Insere os itens importados
      if (toInsert.length) {
        const { error } = await orcamentosService.itens.criar(toInsert);
        if (error) {
          logger.error('erro ao inserir itens na importacao', { module: 'orcamento', action: 'importar.inserir', err: error });
          toast('Erro ao importar itens. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
          // Mantém os novos itens em memória (pendentes) para retry via "Salvar alterações"
          if (modo === 'substituir') setItems(newItems);
          else setItems(prev => [...prev, ...newItems]);
          setDirty(true);
          setSaving(false);
          return;
        }
      }

      // 3) Recarrega do banco para refletir os IDs reais
      const { data } = await orcamentosService.itens.listar(orcamento.id);
      const loaded = data && data.length > 0 ? data : [];
      _itensCache[orcamento.id] = loaded;
      setItems(loaded);
      setDeletedIds([]);
      setDirty(false);
      invalidateOcCache(orcamento.obra_id);

      // 4) Atualiza o valor total no cabeçalho do orçamento
      const grandTotal = calcularTotaisItens(loaded)
        .filter(it => getNivel(it.codigo) === 0)
        .reduce((s, it) => s + it.valor_total, 0);
      const hoje = new Date().toISOString().slice(0, 10);
      const { error: errHeader } = await orcamentosService.atualizar(orcamento.id, { valor: grandTotal, data: hoje });
      if (errHeader) logger.error('erro ao atualizar total do orcamento', { module: 'orcamento', action: 'importar.total', err: errHeader });
      else setDataAtualizada(hoje);

      toast(`${toInsert.length} itens importados e salvos`, { tone: 'success', icon: 'check' });
    } catch (e) {
      logger.error('falha inesperada na importacao', { module: 'orcamento', action: 'importar', err: e });
      toast('Erro ao importar: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setSaving(false);
    }
  };

  // ── Salvar no DB ───────────────────────────────────────────────────────────
  const handleSave = async () => {
    const semNome = items.find(it => !String(it.nome || '').trim());
    if (semNome) {
      toast(`Preencha o nome do item ${semNome.codigo || ''} antes de salvar.`, { tone: 'error', icon: 'alert' });
      return;
    }
    setSaving(true);
    try {
      // Itens novos: omitir `id` (DB gera) e `user_id` (orcamento_itens não tem essa coluna)
      const toInsert = items
        .filter(it => it._new)
        .map(({ _new, _dirty, id, user_id, ...rest }) => rest);

      // Itens existentes editados: UPDATE individual por id
      // (upsert falha com colunas GENERATED ALWAYS AS IDENTITY)
      const toUpdate = items
        .filter(it => !it._new && it._dirty)
        .map(({ _new, _dirty, user_id, ...rest }) => rest);

      // 1) Insere os novos itens ANTES de qualquer exclusão — assim uma falha
      //    aqui não deixa o orçamento vazio (a exclusão só roda após sucesso).
      if (toInsert.length) {
        const { error } = await orcamentosService.itens.criar(toInsert);
        if (error) {
          logger.error('erro ao inserir itens', { module: 'orcamento', action: 'salvar.inserir', err: error });
          toast('Erro ao inserir itens. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
          setSaving(false);
          return;
        }
      }

      // 2) Atualiza os itens editados
      if (toUpdate.length) {
        const resultados = await Promise.all(
          toUpdate.map(({ id, ...dados }) => orcamentosService.itens.atualizar(id, dados))
        );
        const falha = resultados.find(r => r.error);
        if (falha) {
          logger.error('erro ao atualizar itens', { module: 'orcamento', action: 'salvar.atualizar', err: falha.error });
          toast('Erro ao atualizar itens. ' + friendlyError(falha.error), { tone: 'error', icon: 'alert' });
          setSaving(false);
          return;
        }
      }

      // 3) Só agora exclui do banco os itens removidos localmente
      if (deletedIds.length) {
        const { error } = await orcamentosService.itens.excluirVarios(deletedIds);
        if (error) {
          logger.error('erro ao excluir itens', { module: 'orcamento', action: 'salvar.excluir', err: error });
          toast('Erro ao excluir itens. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
          setSaving(false);
          return;
        }
        setDeletedIds([]);
      }

      // 4) Atualiza valor total + data de atualização do cabeçalho do orçamento
      const grandTotal = withTotals
        .filter(it => getNivel(it.codigo) === 0)
        .reduce((s, it) => s + it.valor_total, 0);
      const hoje = new Date().toISOString().slice(0, 10);
      const { error: errHeader } = await orcamentosService.atualizar(orcamento.id, { valor: grandTotal, data: hoje });
      if (errHeader) {
        logger.error('erro ao atualizar total do orcamento', { module: 'orcamento', action: 'salvar.total', err: errHeader });
        toast('Erro ao atualizar total do orçamento: ' + errHeader.message, { tone: 'error', icon: 'alert' });
        setSaving(false);
        return;
      }
      setDataAtualizada(hoje);

      // 5) Recarrega do banco para refletir os IDs reais (substitui os tmp-…)
      const { data } = await orcamentosService.itens.listar(orcamento.id);
      if (data && data.length > 0) { _itensCache[orcamento.id] = data; setItems(data); }
      else { delete _itensCache[orcamento.id]; setItems(prev => prev.map(({ _new, _dirty, ...rest }) => rest)); }

      // Itens deste orçamento mudaram: a tela Orçamento × Cronograma tem seu próprio
      // cache em memória por obra (_ocCache) e não reage a gravações feitas aqui.
      invalidateOcCache(orcamento.obra_id);

      setDirty(false);
      toast('Itens salvos com sucesso', { tone: 'success', icon: 'check' });
    } catch (e) {
      logger.error('falha inesperada ao salvar', { module: 'orcamento', action: 'salvar', err: e });
      toast('Erro ao salvar: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setSaving(false);
    }
  };

  // ── Limpar itens ─────────────────────────────────────────────────────────────
  // Remove todos os itens da composição, mantendo o orçamento (fica vazio).
  const handleClearAll = async () => {
    // Mesma proteção da exclusão individual (requestRemove) — sem isso, "Limpar itens"
    // apagava itens vinculados ao cronograma sem passar pelo guard de vínculo nenhum.
    if (vinculadoSet.size > 0) {
      toast('Há itens vinculados ao cronograma. Remova os vínculos antes de limpar.', { tone: 'warning', icon: 'alert-triangle' });
      setShowClearAll(false);
      return;
    }
    setClearing(true);
    try {
      // Itens já persistidos no banco: excluir via serviço (registra auditoria)
      const idsToDelete = items.filter(it => !it._new).map(it => it.id);
      if (idsToDelete.length) {
        const { error } = await orcamentosService.itens.excluirVarios(idsToDelete);
        if (error) {
          logger.error('erro ao limpar itens', { module: 'orcamento', action: 'limpar', err: error });
          toast('Erro ao limpar itens. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
          setClearing(false);
          return;
        }
      }

      // Zera o total e atualiza a data no cabeçalho do orçamento
      const hoje = new Date().toISOString().slice(0, 10);
      const { error: errHeader } = await orcamentosService.atualizar(orcamento.id, { valor: 0, data: hoje });
      if (errHeader) logger.error('erro ao zerar total do orcamento', { module: 'orcamento', action: 'limpar.total', err: errHeader });
      else setDataAtualizada(hoje);

      delete _itensCache[orcamento.id];
      invalidateOcCache(orcamento.obra_id);
      setItems([]);
      setDeletedIds([]);
      setDirty(false);
      setShowClearAll(false);
      toast('Todos os itens foram removidos', { tone: 'success', icon: 'check' });
    } catch (e) {
      logger.error('falha inesperada ao limpar itens', { module: 'orcamento', action: 'limpar', err: e });
      toast('Erro ao limpar itens: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setClearing(false);
    }
  };

  const handleExportPDF = async () => {
    if (!withTotals.length) { toast('Nada para exportar', { tone: 'neutral', icon: 'alert' }); return; }
    setExportingPDF(true);
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const BRAND = [28, 69, 132]; // #1C4584 (identidade Soter)
      const W = doc.internal.pageSize.getWidth();
      const H = doc.internal.pageSize.getHeight();
      doc.setFontSize(14); doc.text(`Orçamento ${orcamento.id}`, 14, 14);
      doc.setFontSize(9); doc.setTextColor(120);
      doc.text(`${orcamento.obra || orcamento.cliente || ''} · Gerado em ${new Date().toLocaleDateString('pt-BR')}`, 14, 20);
      doc.setTextColor(0);
      const grupo = (it) => parentSet.has(it.codigo);
      const body = withTotals.map(it => ({
        _g: grupo(it),
        vals: [
          '  '.repeat(getNivel(it.codigo)) + it.codigo,
          it.nome || '—',
          grupo(it) ? '—' : fmtNum(it.quantidade),
          grupo(it) ? '' : (it.unidade || '—'),
          grupo(it) ? '—' : fmtNum(it.valor_unitario),
          brlFull(it.valor_total),
        ],
      }));
      autoTable(doc, {
        startY: 25,
        head: [['Código', 'Nome', 'Quant.', 'Un.', 'Valor Unit.', 'Valor Total']],
        body: body.map(r => r.vals),
        theme: 'grid',
        headStyles: { fillColor: BRAND, textColor: 255, fontSize: 8, fontStyle: 'bold' },
        bodyStyles: { fontSize: 7.5, textColor: 40 },
        alternateRowStyles: { fillColor: [248, 249, 250] },
        footStyles: { fillColor: BRAND, textColor: 255, fontStyle: 'bold', fontSize: 9 },
        columnStyles: { 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
        margin: { top: 25, right: 14, bottom: 14, left: 14 },
        didParseCell: (data) => {
          if (data.section === 'body' && body[data.row.index]?._g) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [232, 240, 252];
            data.cell.styles.textColor = 20;
          }
        },
        didDrawPage: ({ pageNumber }) => {
          doc.setFontSize(8); doc.setTextColor(150);
          doc.text(`Página ${pageNumber}`, W - 20, H - 6);
          doc.setTextColor(0);
        },
      });
      doc.save(`orcamento-${orcamento.id}.pdf`);
      toast('PDF exportado', { tone: 'success', icon: 'check' });
    } catch (e) {
      toast('Erro ao exportar PDF: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setExportingPDF(false);
    }
  };

  const handleExportExcel = async () => {
    if (!withTotals.length) { toast('Nada para exportar', { tone: 'neutral', icon: 'alert' }); return; }
    setExportingExcel(true);
    try {
      const mod  = await import('xlsx-js-style');
      const XLSX = mod.utils ? mod : mod.default; // interop: xlsx-js-style não expõe named exports estáticos como o `xlsx`
      const BRAND_RGB = '1C4584'; // mesma cor do PDF (BRAND = [28, 69, 132])
      const HEADER_STYLE = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: BRAND_RGB } }, alignment: { horizontal: 'center', vertical: 'center' } };
      const GROUP_STYLE  = { font: { bold: true }, fill: { fgColor: { rgb: 'E8F0FC' } } }; // mesma cor do didParseCell do PDF
      const TOTAL_STYLE  = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: BRAND_RGB } } }; // mesma cor do footStyles do PDF
      const TITLE_STYLE    = { font: { bold: true, sz: 13 } };
      const SUBTITLE_STYLE = { font: { sz: 9, color: { rgb: '808080' } } };
      const aplicarEstiloLinha = (rowIdx0, numCols, style) => {
        for (let c = 0; c < numCols; c++) {
          const addr = XLSX.utils.encode_cell({ r: rowIdx0, c });
          if (!ws[addr]) ws[addr] = { t: 's', v: '' };
          ws[addr].s = { ...style };
        }
      };
      const grupo = (it) => parentSet.has(it.codigo);
      const HEADER_ROW  = 3;
      const cabecalho   = ['Código', 'Nome', 'Quant.', 'Un.', 'Valor Unit.', 'Valor Total'];
      const groupRowIdx = [];
      const dataRows = withTotals.map((it, i) => {
        if (grupo(it)) groupRowIdx.push(HEADER_ROW + 1 + i);
        return [
          '  '.repeat(getNivel(it.codigo)) + it.codigo,
          it.nome || '',
          grupo(it) ? '' : (Number(it.quantidade) || 0),
          grupo(it) ? '' : (it.unidade || ''),
          grupo(it) ? '' : (Number(it.valor_unitario) || 0),
          Number(it.valor_total) || 0,
        ];
      });
      const totalRowIdx = HEADER_ROW + 1 + dataRows.length;
      const rows = [
        [`Orçamento ${orcamento.id}`],
        [`${orcamento.obra || orcamento.cliente || ''} · Gerado em ${new Date().toLocaleDateString('pt-BR')}`],
        [],
        cabecalho,
        ...dataRows,
        ['', 'Total', '', '', '', grandTotal],
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      // Formato de número nas colunas Quant.(2), Valor Unit.(4), Valor Total(5)
      const rng = XLSX.utils.decode_range(ws['!ref']);
      for (let R = HEADER_ROW + 1; R <= rng.e.r; R++) {
        [2, 4, 5].forEach(C => {
          const addr = XLSX.utils.encode_cell({ r: R, c: C });
          if (ws[addr] && typeof ws[addr].v === 'number') ws[addr].z = '#,##0.00';
        });
      }
      ws['!cols'] = [{ wch: 18 }, { wch: 44 }, { wch: 10 }, { wch: 8 }, { wch: 14 }, { wch: 16 }];
      ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: cabecalho.length - 1 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: cabecalho.length - 1 } },
      ];
      ws['A1'].s = { ...TITLE_STYLE };
      ws['A2'].s = { ...SUBTITLE_STYLE };
      aplicarEstiloLinha(HEADER_ROW, cabecalho.length, HEADER_STYLE);
      groupRowIdx.forEach(r => aplicarEstiloLinha(r, cabecalho.length, GROUP_STYLE));
      aplicarEstiloLinha(totalRowIdx, cabecalho.length, TOTAL_STYLE);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Orçamento');
      XLSX.writeFile(wb, `orcamento-${orcamento.id}.xlsx`);
      toast('Excel exportado', { tone: 'success', icon: 'check' });
    } catch (e) {
      toast('Erro ao exportar Excel: ' + (e?.message || e), { tone: 'error', icon: 'alert' });
    } finally {
      setExportingExcel(false);
    }
  };

  // ── KPIs ───────────────────────────────────────────────────────────────────
  const grandTotal  = React.useMemo(() => withTotals.filter(it => getNivel(it.codigo) === 0).reduce((s, it) => s + it.valor_total, 0), [withTotals]);

  // "Novo item" do celular: mesma regra do botão do desktop (o código vem de codigoDoNovoItem, testado à parte).
  const modoMobile = layoutMobileCompleto;
  const novoItemMobile = () => {
    const novo = makeNewRow(codigoDoNovoItem(items), items.length);
    setItems(prev => [...prev, novo]);
    setDirty(true);
  };

  // Seções de nível 1 para Curva ABC
  return (
    <>
      {modoMobile && (
        <React.Suspense fallback={<div className="content-loading"><span className="spinner" /></div>}>
          <OrcamentoDetalheMobile
            orcamento={orcamento} readOnly={readOnly} ehAdmin={isAdmin(userProfile)} dataAtualizada={dataAtualizada} onBack={onBack}
            items={items} withTotals={withTotals} visibleItems={visibleItems} parentSet={parentSet} vinculadoSet={vinculadoSet}
            vinculoTarefaMap={vinculoTarefaMap} protegidoSet={protegidoSet} collapsed={collapsed}
            busca={buscaComposicao} onBusca={setBuscaComposicao} filtroVinculo={filtroVinculoComposicao} onFiltroVinculo={setFiltroVinculoComposicao}
            onNivel={collapseToLevel}
            onAlternarGrupo={(codigo) => setCollapsed(prev => { const n = new Set(prev); if (n.has(codigo)) n.delete(codigo); else n.add(codigo); return n; })}
            dirty={dirty} saving={saving} onSalvar={handleSave} onDescartar={discardChanges}
            onEditar={editCell} onInserirAbaixo={addBelow} onInserirAcima={addAbove} onInserirSubitem={addChild}
            onNovoItem={novoItemMobile} onExcluirItem={requestRemove}
            onImportar={() => setShowImport(true)} onLimparTudo={() => setShowClearAll(true)} limpando={clearing}
            onExportarExcel={handleExportExcel} onExportarPdf={handleExportPDF} exportando={exportingPDF || exportingExcel}
            onExcluirOrcamento={() => setShowDeleteOrc(true)}
          />
        </React.Suspense>
      )}
      {!modoMobile && (
      <>
      {/* Cabeçalho */}
      <div className="page-header" style={{ marginBottom: 12 }}>
        <div>
          <button className="btn btn-sm btn-ghost" onClick={onBack} style={{ marginBottom: 8 }}>
            <Icon name="chevron-left" size={13} />Orçamentos
          </button>
          <div className="row" style={{ gap: 10 }}>
            <h1 className="page-title">{orcamento.obra}</h1>
          </div>
          <div className="page-subtitle">{[orcamento.cliente, `atualizado em ${isoToBR(dataAtualizada)}`].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="page-actions">
          {isAdmin(userProfile) && (
            <button
              className="btn btn-ghost"
              onClick={() => setShowClearAll(true)}
              disabled={clearing || items.length === 0 || vinculadoSet.size > 0}
              title={
                vinculadoSet.size > 0 ? 'Há itens vinculados ao cronograma — remova os vínculos antes de limpar'
                : items.length === 0 ? 'Não há itens para limpar'
                : 'Remover todos os itens deste orçamento'
              }
            >
              <Icon name="trash" size={15} />
              {clearing ? 'Limpando…' : 'Limpar itens'}
            </button>
          )}
          {isAdmin(userProfile) && (
            <button className="btn btn-ghost" onClick={() => setShowImport(true)}>
              <Icon name="upload" size={15} />Importar
            </button>
          )}
          <div ref={exportRef} style={{ position: 'relative' }}>
            <button className="btn btn-ghost" onClick={() => setExportOpen(o => !o)} disabled={exportingPDF || exportingExcel}>
              <Icon name="download" size={15} />
              {exportingPDF || exportingExcel ? 'Exportando…' : 'Exportar'}
              <Icon name="chevron-down" size={13} />
            </button>
            {exportOpen && (
              <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 60, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 10px 30px rgba(0,0,0,0.18)', padding: 6, minWidth: 150 }}>
                <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start' }}
                  onClick={() => { setExportOpen(false); handleExportExcel(); }}>
                  <Icon name="download" size={14} />Excel
                </button>
                <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', marginTop: 2 }}
                  onClick={() => { setExportOpen(false); handleExportPDF(); }}>
                  <Icon name="download" size={14} />PDF
                </button>
              </div>
            )}
          </div>
          {orcamento.status === 'pendente' && !readOnly && (
            <button className="btn btn-primary"><Icon name="check" size={15} />Aprovar</button>
          )}
          {isAdmin(userProfile) && (
            <button className="btn btn-ghost" onClick={() => setShowDeleteOrc(true)}>
              <Icon name="trash" size={15} />Excluir orçamento
            </button>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        <div className="kpi" style={{ padding: '14px 18px' }}>
          <div className="kpi-label">Valor total</div>
          <div className="kpi-value num" style={{ fontSize: 20, marginTop: 6, color: 'var(--brand)' }}>{brlFull(grandTotal)}</div>
        </div>
        <div className="kpi" style={{ padding: '14px 18px' }}>
          <div className="kpi-label">Itens cadastrados</div>
          <div className="kpi-value num" style={{ fontSize: 20, marginTop: 6 }}>{items.filter(it => !parentSet.has(it.codigo)).length}</div>
          <div className="kpi-foot" style={{ marginTop: 4 }}>
            <span className="kpi-foot-text">{items.length} total (incluindo grupos)</span>
          </div>
        </div>
        <div className="kpi" style={{ padding: '14px 18px' }}>
          <div className="kpi-label">Itens vinculados</div>
          <div className="kpi-value num" style={{ fontSize: 20, marginTop: 6 }}>{itensVinculados.length}</div>
          <div className="kpi-foot" style={{ marginTop: 4 }}>
            <span className="kpi-foot-text">{brlFull(itensVinculados.reduce((s, it) => s + (it.valor_total || 0), 0))}</span>
          </div>
        </div>
        <div className="kpi" style={{ padding: '14px 18px' }}>
          <div className="kpi-label">Itens não vinculados</div>
          <div className="kpi-value num" style={{ fontSize: 20, marginTop: 6 }}>{itensNaoVinculados.length}</div>
          <div className="kpi-foot" style={{ marginTop: 4 }}>
            <span className="kpi-foot-text">{brlFull(itensNaoVinculados.reduce((s, it) => s + (it.valor_total || 0), 0))}</span>
          </div>
        </div>
      </div>

      {/* Composição */}
      <div style={{ display: 'contents' }}>
        {/* Tabela de itens — gruda sob a topbar ao rolar */}
        <div className="card" style={{ overflow: 'hidden', marginTop: 32, position: 'sticky', top: STICKY_TOP, zIndex: 2 }}>
          <div className="card-header" ref={cardHeaderRef}>
            <div>
              <div className="card-subtitle">
                {items.length === 0
                  ? 'Nenhum item. Use + abaixo para adicionar.'
                  : (buscaComposicao.trim() || filtroVinculoComposicao)
                    ? `${visibleItems.filter(it => !parentSet.has(it.codigo)).length} de ${items.filter(it => !parentSet.has(it.codigo)).length} itens · clique para editar`
                    : `${items.length} itens · clique para editar`}
              </div>
            </div>
            <div className="card-actions">
              <input className="input input-search" style={{ height: 28, fontSize: 12, width: 220, marginRight: 6 }}
                placeholder="Buscar por código, item ou tarefa..."
                value={buscaComposicao} onChange={e => setBuscaComposicao(e.target.value)} />
              <select className="input" style={{ height: 28, fontSize: 12, marginRight: 6 }}
                value={filtroVinculoComposicao} onChange={e => setFiltroVinculoComposicao(e.target.value)}>
                <option value="">Todos (vínculo)</option>
                <option value="vinculado">Vinculados</option>
                <option value="nao_vinculado">Não vinculados</option>
              </select>
              <div style={{ display: 'flex', gap: 2, marginRight: 4 }}>
                {[
                  { label: 'N1', title: 'Mostrar só grupos raiz (001…)',    nivel: 0  },
                  { label: 'N2', title: 'Mostrar até nível 2 (001.01…)',    nivel: 1  },
                  { label: 'N3', title: 'Mostrar até nível 3 (001.01.01…)', nivel: 2  },
                  { label: '≡',  title: 'Expandir tudo',                    nivel: -1 },
                ].map(b => (
                  <button
                    key={b.label}
                    className="orca-row-btn"
                    title={b.title}
                    style={{ width: 26, height: 24, fontSize: 11, fontWeight: 600 }}
                    onClick={() => collapseToLevel(b.nivel)}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              {!readOnly && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  let newCode;
                  if (items.length === 0) {
                    // Lista vazia: primeira tarefa é sempre a raiz 001
                    newCode = '001';
                  } else {
                  // Detecta o próximo grupo de nível 1 (ex: 001.01 → 001.02)
                  const level1 = items.filter(it => getNivel(it.codigo) === 1);
                  if (level1.length === 0) {
                    // Sem grupos nível 1: usa raiz existente ou '001' como base
                    const root = items.find(it => getNivel(it.codigo) === 0);
                    newCode = (root?.codigo ?? '001') + '.01';
                  } else {
                    // Próximo irmão após o último grupo nível 1
                    const last = [...level1].sort((a, b) => {
                      const an = parseInt(a.codigo.split('.').pop(), 10);
                      const bn = parseInt(b.codigo.split('.').pop(), 10);
                      return bn - an;
                    })[0];
                    newCode = nextCode(last.codigo, items);
                  }
                  } // fecha else (items não vazio)
                  const newRow = makeNewRow(newCode, items.length);
                  setItems(prev => [...prev, newRow]);
                  setDirty(true);
                }}
              >
                <Icon name="plus" size={13} />Novo item
              </button>
              )}
            </div>
          </div>
          <div ref={composicaoBodyRef} className="card-body flush" style={{ overflow: 'auto', maxHeight: tableMaxH ? `${tableMaxH}px` : undefined, minHeight: 200 }}>
            <table className="orca-table" style={{ tableLayout: 'fixed', width: tableWidth, minWidth: '100%' }}>
              <thead>
                <tr>
                  {ORCA_COLS.map(col => {
                    const w = getColW(col.id);
                    return (
                      <th key={col.id} className={col.right ? 'right' : undefined}
                        style={{ width: w, minWidth: w, position: 'relative', userSelect: 'none', borderRight: '1px solid var(--border)' }}>
                        {col.label}
                        <div className="orca-col-grip" title="Arraste para redimensionar · duplo-clique para ajustar"
                          onMouseDown={(ev) => startColResize(ev, col.id)}
                          onDoubleClick={(ev) => { ev.stopPropagation(); ev.preventDefault(); autoFitCol(col.id); }} />
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((it) => {
                    const nivel     = getNivel(it.codigo);
                    const hasKids   = parentSet.has(it.codigo);
                    const isOpen    = !collapsed.has(it.codigo);
                    const indent    = nivel * 18;
                    const vinculado = !hasKids && vinculadoSet.has(it.id);

                    return (
                      <tr
                        key={it.id}
                        className={`orca-row level-${nivel}${hasKids ? ' is-group' : ''}`}
                      >
                        {/* Código */}
                        <td style={{ paddingLeft: indent + 10 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            {hasKids ? (
                              <button
                                className={'orca-toggle' + (isOpen ? ' open' : '')}
                                onClick={() => setCollapsed(prev => {
                                  const next = new Set(prev);
                                  next.has(it.codigo) ? next.delete(it.codigo) : next.add(it.codigo);
                                  return next;
                                })}
                              >
                                <Icon name="chevron-right" size={12} />
                              </button>
                            ) : (
                              <span style={{ width: 16, flexShrink: 0 }} />
                            )}
                            {/* Código é gerado pelo sistema (novo item / sub-itens), não editável manualmente */}
                            <span
                              className="orca-cell-code"
                              style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: 2, fontFamily: 'var(--font-mono, monospace)', fontSize: 11.5, color: 'var(--text-soft)' }}
                            >
                              {it.codigo}
                            </span>
                            {vinculado && (
                              <span title={vinculoTarefaMap[it.id] ? `Vinculada a: ${vinculoTarefaMap[it.id]}` : 'Vinculada a uma tarefa do cronograma'}
                                style={{ flexShrink: 0, width: 8, height: 8, borderRadius: '50%', background: '#16a34a', boxShadow: '0 0 0 2px rgba(22,163,74,0.18)' }} />
                            )}
                          </div>
                        </td>

                        {/* Nome */}
                        <td>
                          {readOnly ? (
                            <span style={{ fontSize: 13 }}>{it.nome || '—'}</span>
                          ) : (
                            <input
                              className="orca-cell-input"
                              value={it.nome || ''}
                              placeholder={hasKids ? 'Nome do grupo…' : 'Nome do item…'}
                              onChange={e => editCell(it.id, 'nome', e.target.value)}
                              onKeyDown={e => {
                                if (e.key !== 'Enter') return;
                                e.preventDefault();
                                const nextInput = e.currentTarget.closest('tr')?.nextElementSibling?.querySelector('td:nth-child(2) input.orca-cell-input');
                                if (nextInput) nextInput.focus();
                                else e.currentTarget.blur();
                              }}
                            />
                          )}
                        </td>

                        {/* Quantidade */}
                        <td className="right">
                          {hasKids ? <span className="text-muted" style={{ fontSize: 11 }}>—</span>
                          : readOnly ? <span className="mono">{fmtNum(it.quantidade)}</span>
                          : (
                            <NumericCell
                              value={it.quantidade}
                              displayValue={fmtNum(it.quantidade)}
                              onCommit={(raw) => editCell(it.id, 'quantidade', parseNum(raw))}
                              placeholder="0,00"
                            />
                          )}
                        </td>

                        {/* Unidade */}
                        <td>
                          {hasKids ? null
                          : readOnly ? <span className="mono">{it.unidade || '—'}</span>
                          : (
                            <input
                              className="orca-cell-input"
                              value={it.unidade || ''}
                              placeholder="UN"
                              maxLength={8}
                              onChange={e => editCell(it.id, 'unidade', e.target.value.toUpperCase())}
                              style={{ width: '100%', textTransform: 'uppercase' }}
                            />
                          )}
                        </td>

                        {/* Valor Unitário */}
                        <td className="right">
                          {hasKids ? <span className="text-muted" style={{ fontSize: 11 }}>—</span>
                          : readOnly ? <span className="mono">{fmtNum(it.valor_unitario)}</span>
                          : (
                            <NumericCell
                              value={it.valor_unitario}
                              displayValue={fmtNum(it.valor_unitario)}
                              onCommit={(raw) => editCell(it.id, 'valor_unitario', parseNum(raw))}
                              placeholder="0,00"
                            />
                          )}
                        </td>

                        {/* Valor Total (calculado) */}
                        <td className="right mono" style={{ fontWeight: hasKids ? 600 : 500, color: nivel === 0 ? 'var(--brand)' : 'inherit' }}>
                          {brlFull(it.valor_total)}
                        </td>

                        {/* Ações */}
                        <td>
                          {!readOnly && (
                            <div className="orca-row-actions">
                              {nivel > 0 && (
                                <button
                                  className="orca-row-btn"
                                  title="Inserir acima (mesmo nível)"
                                  onClick={() => addAbove(it.codigo)}
                                >↑+</button>
                              )}
                              <button
                                className="orca-row-btn"
                                title="Inserir abaixo (mesmo nível)"
                                onClick={() => addBelow(it.codigo)}
                              >↓+</button>
                              {nivel < 3 && (
                                <button
                                  className="orca-row-btn"
                                  title="Inserir subgrupo (nível filho)"
                                  onClick={() => addChild(it.codigo)}
                                >→+</button>
                              )}
                              {isAdmin(userProfile) && (
                                <button
                                  className="orca-row-btn danger"
                                  title={protegidoSet.has(it.codigo) ? 'Vinculada ao cronograma: remova o vínculo antes de excluir' : 'Remover linha (e filhos)'}
                                  onClick={() => requestRemove(it.codigo)}
                                  disabled={protegidoSet.has(it.codigo)}
                                  style={protegidoSet.has(it.codigo) ? { opacity: 0.35, cursor: 'not-allowed' } : undefined}
                                >×</button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--text-muted)' }}>
                      Nenhum item cadastrado. Clique em "Novo item" para começar.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            {/* Barra de salvar sticky */}
            {dirty && (
              <div className="orca-save-bar">
                <button className="btn btn-ghost" onClick={discardChanges}>Descartar</button>
                <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                  <Icon name="check" size={14} />
                  {saving ? 'Salvando…' : 'Salvar alterações'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      </>
      )}

      {showImport && (
        <ImportarOrcamentoModal
          orcamento={orcamento}
          user={user}
          existingItems={items}
          onImport={handleImport}
          onClose={() => setShowImport(false)}
        />
      )}

      {pendingDelete && (
        <Modal
          title="Excluir item"
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setPendingDelete(null)}>Cancelar</button>
              <button
                className="btn"
                style={{ background: 'var(--danger)', color: 'white', fontWeight: 600 }}
                onClick={() => { removeRow(pendingDelete.codigo); setPendingDelete(null); }}
              >
                Sim, excluir
              </button>
            </>
          }
        >
          <p style={{ fontSize: 14 }}>
            {pendingDelete.isGrupo ? (
              <>O grupo <strong>{pendingDelete.codigo}{pendingDelete.nome ? ` · ${pendingDelete.nome}` : ''}</strong> e todos os seus itens serão removidos{pendingDelete.temQuantidade ? ', inclusive itens com quantidade lançada' : ''}.</>
            ) : pendingDelete.temQuantidade ? (
              <>O item <strong>{pendingDelete.codigo}{pendingDelete.nome ? ` · ${pendingDelete.nome}` : ''}</strong> tem <strong>{fmtNum(pendingDelete.quantidade)} {pendingDelete.unidade || ''}</strong> lançado.</>
            ) : (
              <>O item <strong>{pendingDelete.codigo}{pendingDelete.nome ? ` · ${pendingDelete.nome}` : ''}</strong> será removido.</>
            )}
            {' '}Tem certeza que deseja excluir?
          </p>
        </Modal>
      )}

      {showClearAll && (
        <Modal
          title="Limpar todos os itens"
          onClose={() => setShowClearAll(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowClearAll(false)}>Cancelar</button>
              <button
                className="btn"
                style={{ background: 'var(--danger)', color: 'white', fontWeight: 600 }}
                onClick={handleClearAll}
                disabled={clearing}
              >
                {clearing ? 'Limpando…' : 'Sim, limpar tudo'}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 14 }}>
            Esta ação remove <strong>todos os {items.length} itens</strong> da composição do
            orçamento <strong>{orcamento.id}</strong> e é{' '}
            <strong style={{ color: 'var(--danger)' }}>irreversível</strong>.
            O orçamento é mantido, mas ficará sem itens.
          </p>
        </Modal>
      )}

      {showDeleteOrc && (
        <Modal
          title="Excluir orçamento"
          onClose={() => setShowDeleteOrc(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowDeleteOrc(false)}>Cancelar</button>
              <button
                className="btn"
                style={{ background: 'var(--danger)', color: 'white', fontWeight: 600 }}
                onClick={handleDeleteOrcamento}
                disabled={deletingOrc}
              >
                {deletingOrc ? 'Excluindo…' : 'Sim, excluir'}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 14 }}>
            Tem certeza que deseja excluir o orçamento <strong>{orcamento.id}</strong> ({orcamento.obra})?
            Esta ação é <strong style={{ color: 'var(--danger)' }}>irreversível</strong>.
          </p>
        </Modal>
      )}
    </>
  );
};

// Cache module-level: sobrevive a desmontagens do componente, resetado no F5
let _orcamentosCache = null;
const PER_PAGE_ORC = 12;  // itens por página na listagem de orçamentos (paginação no servidor)
// Cache dos itens da composição por orçamento (evita rebuscar ao reabrir o mesmo)
const _itensCache = {};

// OrcamentosScreen gerencia o estado da lista e os handlers de ação
const OrcamentosScreen = ({ onNovoOrcamento, obras = [], refreshKey = 0, user, userProfile, layoutMobileCompleto = false }) => {
  const toast = useToast();
  const [selected, setSelected]     = React.useState(null);
  const [orcamentos, setOrcamentos] = React.useState([]);
  const [loading, setLoading]       = React.useState(true);
  const [pagina, setPagina]         = React.useState(1);
  const [total, setTotal]           = React.useState(0);
  const [busca, setBusca]           = React.useState('');
  const [todos, setTodos]           = React.useState([]); // lista completa p/ busca (a paginação é no servidor)
  const [erro, setErro]             = React.useState(null); // só erro de REDE
  const [retryTick, setRetryTick]   = React.useState(0);
  useRetryOnReconnect(() => setRetryTick((t) => t + 1));

  // Mesma fonte de verdade de acesso usada em App.jsx para obrasVisiveis — null
  // pra admin (sem restrição), array de obra_id pro usuário comum. Filtrar aqui
  // (e não só confiar na prop `obras`, já filtrada) porque é o que a query de
  // orçamentos usa de fato, independente da obra já ter carregado ou não.
  // useMemo porque obrasPermitidas() sempre retorna um array NOVO — sem isso,
  // refetch/refetchTodos mudariam de identidade a cada render e o useEffect
  // abaixo entraria em loop.
  const obraIds = React.useMemo(() => obrasPermitidas(userProfile), [userProfile]);

  // Paginação no servidor: busca só a página atual (não a tabela inteira).
  const refetch = React.useCallback(() => {
    setLoading(true);
    orcamentosService.listarPaginado({ page: pagina, perPage: PER_PAGE_ORC, obraIds }).then(({ data, count, error }) => {
      if (!error && data) {
        setOrcamentos(data.map(o => {
          const ob = obras.find(ob => ob.id === o.obra_id);
          return { ...o, obra: ob?.nome || '—', obraSigla: ob?.sigla || '', obraStatus: ob?.status || '' };
        }));
        setTotal(count ?? 0);
        setErro(null);
        connectivity.reportSuccess();
      } else {
        setOrcamentos([]); setTotal(0);
        if (error) {
          setErro(error);
          if (isNetworkError(error)) connectivity.reportError(error);
        }
      }
      setLoading(false);
    });
  }, [obras, pagina, obraIds]);

  React.useEffect(() => { refetch(); }, [refetch, refreshKey, retryTick]);

  // Lista completa (todas as páginas) só para a busca — a paginação do servidor
  // traz apenas a página atual, então filtrar por código/obra precisa do conjunto todo.
  const refetchTodos = React.useCallback(() => {
    orcamentosService.listar(obraIds).then(({ data, error }) => {
      if (!error && data) setTodos(data.map(o => {
        const ob = obras.find(ob => ob.id === o.obra_id);
        return { ...o, obra: ob?.nome || '—', obraSigla: ob?.sigla || '', obraStatus: ob?.status || '' };
      }));
      else {
        setTodos([]);
        if (error && isNetworkError(error)) { setErro(error); connectivity.reportError(error); }
      }
    });
  }, [obras, obraIds]);
  React.useEffect(() => { refetchTodos(); }, [refetchTodos, refreshKey, retryTick]);

  // Após criar um orçamento, volta para a 1ª página (onde ele aparece)
  const prevRefreshKeyRef = React.useRef(refreshKey);
  React.useEffect(() => {
    if (refreshKey !== prevRefreshKeyRef.current) { prevRefreshKeyRef.current = refreshKey; setPagina(1); }
  }, [refreshKey]);

  const handleDelete = async (id, obraId) => {
    // Bloqueia a exclusão se o orçamento já tem itens cadastrados na composição —
    // apagar de uma vez perderia a composição inteira sem aviso explícito; o usuário
    // precisa esvaziar os itens primeiro (na tela de composição) antes de excluir.
    const { existe: temItens, error: itensError } = await orcamentosService.existemItens(id);
    if (itensError) {
      toast('Não foi possível verificar os itens deste orçamento. Tente novamente.', { tone: 'danger', icon: 'alert' });
      return;
    }
    if (temItens) {
      toast('Não é possível excluir: este orçamento já tem itens cadastrados. Remova todos os itens na composição antes de excluir.', { tone: 'danger', icon: 'alert' });
      return;
    }
    // Bloqueia a exclusão se algum item deste orçamento já estiver vinculado ao
    // cronograma — apagar o orçamento deixaria o vínculo apontando pra um item que
    // não existe mais, e perderia o rastro de qual valor cobria qual etapa.
    const { existe: temVinculo, error: vincError } = await vinculoService.existeVinculoParaOrcamento(id);
    if (vincError) {
      toast('Não foi possível verificar vínculos com o cronograma. Tente novamente.', { tone: 'danger', icon: 'alert' });
      return;
    }
    if (temVinculo) {
      toast('Não é possível excluir: este orçamento tem itens vinculados ao cronograma. Remova os vínculos na aba de vínculos antes de excluir.', { tone: 'danger', icon: 'alert' });
      return;
    }
    const { data, error } = await orcamentosService.excluir(id);
    if (error) {
      logger.error('erro ao excluir orcamento', { module: 'orcamento', action: 'excluir', err: error });
      toast('Erro ao excluir. ' + friendlyError(error), { tone: 'danger', icon: 'alert' });
      return;
    }
    // data vazio sem error = RLS filtrou a linha em silêncio (0 linhas afetadas) — hoje
    // só quem criou o orçamento pode excluí-lo. Sem essa checagem o toast de sucesso
    // disparava mesmo sem ter excluído nada.
    if (!data?.length) {
      toast('Não foi possível excluir: você não tem permissão (só quem criou o orçamento pode excluí-lo).', { tone: 'danger', icon: 'alert' });
      return;
    }
    toast('Orçamento excluído', { tone: 'success', icon: 'check' });
    invalidateOcCache(obraId);
    setSelected(null);
    refetch();
    refetchTodos();
  };

  // Enquanto busca, filtra sobre a lista completa (código OU nome da obra); senão, página do servidor.
  const q = busca.trim().toLowerCase();
  const buscando = !!q;
  const lista = buscando
    ? todos.filter(o => (`${o.id} ${o.obra || ''} ${o.nome || ''}`).toLowerCase().includes(q))
    : orcamentos;
  const erroDeRede = erro && isNetworkError(erro);

  if (selected) {
    return (
      <OrcamentoDetalhe
        orcamento={selected}
        onBack={() => { setSelected(null); refetch(); refetchTodos(); }}
        onDelete={handleDelete}
        user={user}
        userProfile={userProfile}
        layoutMobileCompleto={layoutMobileCompleto}
      />
    );
  }

  return (
    <OrcamentoLista
      onOpen={setSelected}
      onNovo={onNovoOrcamento}
      orcamentos={lista}
      loading={loading}
      offline={erroDeRede}
      onRetry={() => setRetryTick((t) => t + 1)}
      userProfile={userProfile}
      pagina={pagina}
      total={total}
      perPage={PER_PAGE_ORC}
      onPagina={setPagina}
      busca={busca}
      onBusca={setBusca}
      buscando={buscando}
    />
  );
};

export { OrcamentosScreen, OrcamentoDetalhe, OrcamentoLista };
