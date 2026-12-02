// Modais do Cronograma — componentes de UI extraídos de Cronograma.jsx (movimento
// verbatim). Cada um recebe seus callbacks do componente pai via props.

import React from "react";
import { Modal, useToast } from "../../components/Modals";
import { Icon } from "../../components/Icons";
import { isoToBR, todayOffset, dateToOffset, offsetToISO, taskEndDisplay, projectStartOffset } from "./cronogramaDateUtils";
import { nextEtapaId, nextDisplayId, emptyCustomCols, recomputeHierarchy, updateParentBounds, autoScheduleFromDeps, collectDescendantIds, parearEmSequencia, agruparPorPai, aplicarVinculosEmLote, resumoDeCiclos, tarefasLivresForaDoInicio, mesAtualOuUltimo, mesesComReprogramacao, fmtBRL } from "./scheduleEngine";
import { medicaoMensalService } from "./medicaoMensal.service";
import { moverSelecionados, moverSelecionadosPara, moverSelecionadosExtremo, intervaloNaLista } from "../../utils/pavimentos";
import { passoDeRolagem } from "./listaAutoScroll";
import { itemValor } from "../financeiro/vinculoService";
import { destinoSugerido, etapasSemExcluidas, idsExcluidos, opcoesDeDestino, podeConfirmar, vinculosAfetados } from "./exclusaoTarefasPure";

// ─── ExcluirTarefasModal ──────────────────────────────────────────────────────
// Confirmação de exclusão da Lista e do Gantt. Se as tarefas que saem (com as subtarefas) têm
// itens do orçamento vinculados, pergunta o que fazer com eles: sem isso os vínculos ficavam
// apontando para uma tarefa que não existe ("Tarefa removida" no Orçamento × Cronograma), o item
// seguia ocupado e o valor saía do cronograma. Quem aplica a escolha é o commit do Cronograma,
// só depois que a exclusão for gravada (ver acoesVinculoPendentesRef em Cronograma.jsx).
export const ExcluirTarefasModal = ({ etapas, ids, vinculos = [], isAdmin = false, onCancel, onConfirm }) => {
  const novas = React.useMemo(() => etapasSemExcluidas(etapas, ids), [etapas, ids]);
  const excluidos = React.useMemo(() => idsExcluidos(etapas, novas), [etapas, novas]);
  const afetados = React.useMemo(() => vinculosAfetados(vinculos, excluidos), [vinculos, excluidos]);
  const [acao, setAcao] = React.useState(null);
  const [destino, setDestino] = React.useState(() => destinoSugerido(etapas, ids, novas) || '');
  const [busca, setBusca] = React.useState('');
  const opcoes = React.useMemo(
    () => (afetados.length ? opcoesDeDestino(novas, busca, destino) : []),
    [afetados.length, novas, busca, destino]
  );

  const extraCount = Math.max(0, excluidos.size - ids.length);
  const et = ids.length === 1 ? etapas.find(e => e.id === ids[0]) : null;
  const n = afetados.length;
  const total = afetados.reduce((s, v) => s + itemValor(v.orcamento_itens), 0);
  const ok = podeConfirmar({ afetados: n, acao, destino, novas, isAdmin });

  const confirmar = () => {
    if (!ok) return;
    const acaoVinculos = n && acao !== 'manter'
      ? {
          acao,
          vinculoIds: afetados.map(v => v.id),
          destino: acao === 'mover' ? destino : null,
          destinoNome: acao === 'mover' ? (novas.find(e => e.id === destino)?.etapa || '') : null,
        }
      : null;
    onConfirm(novas, acaoVinculos);
  };

  const opcao = (valor, rotulo, detalhe, desabilitada = false) => (
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: desabilitada ? 'default' : 'pointer', opacity: desabilitada ? 0.55 : 1, fontSize: 13 }}>
      <input type="radio" name="acao-vinculos" checked={acao === valor} disabled={desabilitada}
        onChange={() => setAcao(valor)} style={{ marginTop: 3, accentColor: 'var(--brand)' }} />
      <span>
        <span style={{ fontWeight: 600 }}>{rotulo}</span>
        {detalhe && <span style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginTop: 1 }}>{detalhe}</span>}
      </span>
    </label>
  );

  return (
    <Modal
      title="Excluir tarefa"
      size={n ? 'compact' : 'sm'}
      onClose={onCancel}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onCancel}>Cancelar</button>
          <button className="btn" style={{ background: 'var(--danger)', color: 'white', opacity: ok ? 1 : 0.5 }} disabled={!ok} onClick={confirmar}>
            Excluir
          </button>
        </>
      }
    >
      <p style={{ fontSize: 14, marginBottom: 4 }}>
        {ids.length === 1
          ? <>Tem certeza que deseja excluir <strong>{et ? et.etapa : ids[0]}</strong>?</>
          : <>Tem certeza que deseja excluir as <strong>{ids.length} tarefas selecionadas</strong>?</>}
      </p>
      {extraCount > 0 && (
        <p style={{ fontSize: 13, color: 'var(--danger)', marginTop: 8 }}>
          {ids.length === 1
            ? `Esta tarefa possui ${extraCount} subtarefa${extraCount > 1 ? 's' : ''} que também ${extraCount > 1 ? 'serão removidas' : 'será removida'}.`
            : `Isso inclui mais ${extraCount} subtarefa${extraCount > 1 ? 's' : ''} removida${extraCount > 1 ? 's' : ''} em cascata.`}
        </p>
      )}
      {n > 0 && (
        <div style={{ marginTop: 12, padding: '12px 14px', borderRadius: 8, border: '1px solid var(--warning)', background: 'var(--warning-bg)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13 }}>
            <strong>{n} {n === 1 ? 'item do orçamento está vinculado' : 'itens do orçamento estão vinculados'}</strong>
            {' '}{excluidos.size === 1 ? 'a esta tarefa' : 'às tarefas excluídas'} ({fmtBRL(total)}). O que fazer com {n === 1 ? 'ele' : 'eles'}?
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--text-muted)' }}>
              {afetados.slice(0, 4).map(v => (
                <li key={v.id}>{v.orcamento_itens ? `${v.orcamento_itens.codigo || ''} ${v.orcamento_itens.nome || ''}`.trim() : `Item ${v.orcamento_item_id}`}</li>
              ))}
              {n > 4 && <li>e mais {n - 4}</li>}
            </ul>
          </div>
          {opcao('mover', 'Mover para outra tarefa', 'O valor dos itens passa a contar na tarefa escolhida.')}
          {acao === 'mover' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 24 }}>
              <input className="input" placeholder="Buscar tarefa por nome ou WBS..." value={busca} onChange={e => setBusca(e.target.value)}
                aria-label="Buscar tarefa de destino" />
              <select className="input" value={destino} onChange={e => setDestino(e.target.value)} aria-label="Tarefa de destino">
                <option value="">Escolha a tarefa...</option>
                {opcoes.map(o => (
                  <option key={o.id} value={o.id}>{`${o.wbs} ${'  '.repeat(o.nivel)}${o.nome}${o.grupo ? ' (grupo)' : ''}`}</option>
                ))}
              </select>
            </div>
          )}
          {opcao('remover', 'Remover os vínculos', isAdmin
            ? 'Os itens ficam livres para vincular de novo no Orçamento × Cronograma.'
            : 'Só administrador pode remover vínculos.', !isAdmin)}
          {opcao('manter', 'Manter os vínculos sem tarefa', 'Como era antes: aparecem como "Tarefa removida" no Orçamento × Cronograma até alguém ajustar.')}
        </div>
      )}
    </Modal>
  );
};

// ─── AddColModal ──────────────────────────────────────────────────────────────
export const AddColModal = ({ onClose, onAdd }) => {
  const [label,   setLabel]   = React.useState('');
  const [type,    setType]    = React.useState('text');
  const [options, setOptions] = React.useState('');

  const doAdd = () => {
    if (!label.trim()) return;
    const col = { id: 'cc_' + Date.now().toString(36), label: label.trim(), type };
    if (type === 'list' && options.trim()) col.options = options.split(',').map(o => o.trim()).filter(Boolean);
    onAdd(col);
    onClose();
  };

  return (
    <Modal
      title="Nova coluna personalizada"
      draggable
      overlay={false}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={!label.trim()} onClick={doAdd}>
            Adicionar coluna
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field full">
          <label>Nome da coluna</label>
          <input
            autoFocus className="input" value={label}
            onChange={e => setLabel(e.target.value)}
            placeholder="Ex.: Nota Fiscal, Observações..."
            onKeyDown={e => { if (e.key === 'Enter') doAdd(); }}
          />
        </div>
        <div className="field full">
          <label>Tipo de dados</label>
          <select className="input" value={type} onChange={e => setType(e.target.value)}>
            <option value="text">Texto</option>
            <option value="number">Número</option>
            <option value="currency">Moeda (R$)</option>
            <option value="percent">Percentual (%)</option>
            <option value="date">Data</option>
            <option value="duration">Duração (dias)</option>
            <option value="boolean">Sim / Não</option>
            <option value="list">Lista suspensa</option>
            <option value="autocomplete">Lista com sugestão automática</option>
          </select>
        </div>
        {type === 'list' && (
          <div className="field full">
            <label>Opções (separadas por vírgula)</label>
            <input
              className="input" value={options}
              onChange={e => setOptions(e.target.value)}
              placeholder="Ex.: Baixo, Médio, Alto"
            />
          </div>
        )}
      </div>
    </Modal>
  );
};

// ─── InformacoesProjetoModal (somente leitura) ───────────────────────────────
// Resumo do cronograma: obra, prazos, escopo, custos e calendário. Recebe um
// objeto `info` já calculado pelo pai (Cronograma) — não edita nada.
// Retângulo horizontal e compacto (tiles lado a lado, agrupados por assunto),
// em vez das seções empilhadas verticalmente — e arrastável pelo cabeçalho.
export const InformacoesProjetoModal = ({ info, onClose }) => {
  const Tile = ({ label, value, strong }) => (
    <div style={{ minWidth: 88 }}>
      <div style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-faint)', marginBottom: 3, whiteSpace: 'nowrap' }}>
        {label}
      </div>
      <div style={{ fontSize: 13.5, fontWeight: strong ? 700 : 600, color: 'var(--text)', whiteSpace: 'nowrap' }}>
        {value}
      </div>
    </div>
  );
  const Group = ({ title, children }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--brand)' }}>
        {title}
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>{children}</div>
    </div>
  );
  return (
    <Modal
      title="Informações do projeto"
      subtitle="Resumo do cronograma (somente leitura)"
      size="md"
      draggable
      overlay={false}
      onClose={onClose}
      footer={<button className="btn btn-primary" onClick={onClose}>Fechar</button>}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        <Group title="Obra">
          <Tile label="Nome" value={info.obraNome} strong />
          {info.obraCodigo && <Tile label="Código" value={info.obraCodigo} />}
        </Group>
        <Group title="Prazos">
          <Tile label="Início" value={info.inicio} />
          <Tile label="Término projetado" value={info.termino} />
          <Tile label="Duração total" value={info.duracao} />
          <Tile label="Data de status" value={info.dataStatus} />
        </Group>
        <Group title="Escopo">
          <Tile label="Etapas (grupos)" value={info.grupos} />
          <Tile label="Tarefas" value={info.tarefas} />
          <Tile label="Tarefas manuais" value={info.manuais} />
          <Tile label="Avanço geral" value={info.avanco} />
        </Group>
        <Group title="Custos">
          <Tile label="Custo previsto total" value={info.custoPrevisto} strong />
        </Group>
        <Group title="Calendário">
          <Tile label="Feriados/dias não úteis" value={info.feriados} />
          <Tile label="Sábado trabalhado" value={info.sabadoUtil} />
        </Group>
      </div>
    </Modal>
  );
};

// ─── DataInicioProjetoModal ───────────────────────────────────────────────────
// Permite reancorar o cronograma inteiro numa nova data de início. Como o motor
// (scheduleEngine) não tem um "início do projeto" separado das tarefas — cada
// tarefa-raiz sem predecessora guarda sua própria data (ver auditoria) — a forma
// correta de "mudar o início do projeto" é deslocar TODAS as tarefas pelo mesmo
// número de dias: isso preserva durações, dependências e a linha de base (que
// continua intacta, como snapshot do planejamento anterior).
export const DataInicioProjetoModal = ({ dataAtualISO, onConfirm, onClose }) => {
  const [data, setData] = React.useState(dataAtualISO || '');
  const toast = useToast();

  const deltaDias = data ? dateToOffset(data) - dateToOffset(dataAtualISO) : 0;

  const confirmar = () => {
    if (!data) { toast('Escolha uma data', { tone: 'warning' }); return; }
    if (deltaDias === 0) { onClose(); return; }
    onConfirm(deltaDias);
    onClose();
  };

  return (
    <Modal
      title="Data de início do projeto"
      subtitle="Desloca todas as tarefas do cronograma, mantendo durações e dependências"
      size="sm"
      draggable
      overlay={false}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" onClick={confirmar}>Aplicar</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field full">
          <label>Nova data de início</label>
          <input
            autoFocus type="date" className="input" value={data}
            onChange={e => setData(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') confirmar(); }}
          />
        </div>
        <div className="field full">
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {data && deltaDias !== 0
              ? `O cronograma inteiro vai ${deltaDias > 0 ? 'avançar' : 'recuar'} ${Math.abs(deltaDias)} dia(s). A linha de base (se houver) não é alterada.`
              : 'Data atual de início: ' + isoToBR(dataAtualISO)}
          </span>
        </div>
      </div>
    </Modal>
  );
};

// ─── RowHeightModal ───────────────────────────────────────────────────────────
// Caixa "Altura da linha" (estilo Excel). A grade usa altura uniforme, então o valor
// vale para todas as linhas da tabela.
export const RowHeightModal = ({ value, min, max, onApply, onReset, onClose, count = 1 }) => {
  const [val, setVal] = React.useState(String(value));

  const doApply = () => {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n)) { onClose(); return; }
    onApply(Math.min(max, Math.max(min, n)));
    onClose();
  };

  return (
    <Modal
      title="Altura da linha"
      onClose={onClose}
      size="sm"
      draggable
      overlay={false}
      footer={
        <>
          {/* Digitar um número "no chute" não garante bater com o padrão real da tabela
              (rowH pode não ser mais 21px) — Restaurar padrão remove o override em vez de
              setar um valor, então sempre fica idêntico a qualquer linha não customizada. */}
          <button className="btn btn-ghost" onClick={() => { onReset(); onClose(); }}>Restaurar padrão</button>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" onClick={doApply}>OK</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field full">
          <label>Altura da linha (px)</label>
          <input
            autoFocus type="number" className="input" value={val}
            min={min} max={max}
            onChange={e => setVal(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') doApply(); }}
          />
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
            Entre {min} e {max}px · vale para {count > 1 ? `as ${count} linhas selecionadas` : 'a linha selecionada'}.
          </span>
        </div>
      </div>
    </Modal>
  );
};

// ─── PavimentosModal ─────────────────────────────────────────────────────────
// `onSalvarOrdemPavimentos(nomes)`: grava a ordem dos pavimentos na obra e devolve true quando gravou
// (avisos de erro e de sucesso ficam com quem chama). Sem ela o botão "Salvar ordem" do Passo 2 não aparece.
export const PavimentosModal = ({ etapas, rowNumberMap = {}, customCols, onCommit, onClose, pavimentosSalvos = [], onPavimentosCriados, onPavimentoExcluir, onSalvarOrdemPavimentos, isAdmin = false }) => {
  const toast = useToast();
  const [step,          setStep]          = React.useState(1);
  // Pré-preenche com os pavimentos já cadastrados nesta obra (não precisa redigitar a cada vez).
  const [floors,        setFloors]        = React.useState(pavimentosSalvos.length ? [...pavimentosSalvos] : ['']);
  const [selectedTasks, setSelectedTasks] = React.useState([]);
  const [selectedFloors, setSelectedFloors] = React.useState([]);
  const [buscaTarefa,   setBuscaTarefa]   = React.useState('');
  // Recolhe a faixa de seleção de pavimentos no passo 2 — sobra mais altura pra lista de
  // tarefas, que já cresce com o redimensionamento do modal (ver flex abaixo).
  const [pavimentosCollapsed, setPavimentosCollapsed] = React.useState(false);
  const floorInputRefs = React.useRef([]);
  const prevFloorsLenRef = React.useRef(floors.length);
  // Ordem dos chips do Passo 2: um rascunho, separado de `floors` (a lista do Passo 1) de propósito.
  // Arrastar um chip só mexe aqui, então o Passo 1 só muda quando a pessoa clica em "Salvar ordem"
  // (que também grava na obra). A criação das subtarefas segue a ordem destes chips (ver handleConfirm).
  // Nasce no "Próximo", a partir do Passo 1.
  const [ordemChips, setOrdemChips] = React.useState([]);
  const [salvandoOrdem, setSalvandoOrdem] = React.useState(false);
  const salvandoOrdemRef = React.useRef(false);
  // Arrastar um chip: `dragFloorRef` guarda quem está sendo arrastado (os eventos não podem depender de
  // state, que só vale no render seguinte); `arrastandoChip` e `alvoChip` são só o visual: o chip pegado
  // esmaecido e uma linha no lado do alvo em que ele vai cair. Só move ao soltar, para os chips não
  // pularem debaixo do mouse e dar para ver o destino antes (mesmo padrão do OrdemPavimentosModal).
  const dragFloorRef = React.useRef(null);
  const [arrastandoChip, setArrastandoChip] = React.useState(null);
  const [alvoChip, setAlvoChip] = React.useState(null); // { nome, depois }
  const terminarArrasteChip = () => { dragFloorRef.current = null; setArrastandoChip(null); setAlvoChip(null); };
  const soltarChipEm = (nomeAlvo, depois) => {
    const pegado = dragFloorRef.current;
    terminarArrasteChip();
    if (pegado == null) return;
    setOrdemChips(atual => moverSelecionadosPara(atual, new Set([pegado]), nomeAlvo, depois));
  };

  const normBusca = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const etapasFiltradas = React.useMemo(() => {
    const q = normBusca(buscaTarefa);
    if (!q) return etapas;
    return etapas.filter(e => normBusca(e.etapa).includes(q));
  }, [etapas, buscaTarefa]);

  // Ao surgir um novo campo de pavimento (Enter na última linha, ou "Adicionar pavimento"),
  // já habilita a digitação nele — sem precisar clicar.
  React.useEffect(() => {
    if (floors.length > prevFloorsLenRef.current) floorInputRefs.current[floors.length - 1]?.focus();
    prevFloorsLenRef.current = floors.length;
  }, [floors.length]);

  const validFloors = floors.filter(f => f.trim());
  // A ordem dos chips (Passo 2) difere da lista do Passo 1: há uma ordem nova ainda não salva.
  const ordemMudou = ordemChips.length === validFloors.length && ordemChips.some((n, i) => n !== validFloors[i]);

  // Grava a ordem dos chips na obra e, só se gravou, leva a mesma ordem ao Passo 1. O que o pai grava é a
  // lista dos chips mais, no fim, os pavimentos do cadastro que não estão nela: sem isso eles manteriam a
  // posição antiga e se intercalariam com a ordem nova. A trava (ref + estado) evita o duplo clique e o
  // arraste fica desligado enquanto grava, para o que foi enviado ser o que vai ao Passo 1.
  const salvarOrdem = async () => {
    if (salvandoOrdemRef.current || !ordemMudou || !onSalvarOrdemPavimentos) return;
    salvandoOrdemRef.current = true;
    setSalvandoOrdem(true);
    const enviada = ordemChips;
    try {
      const restantes = pavimentosSalvos.filter(n => !enviada.includes(n));
      if (await onSalvarOrdemPavimentos([...enviada, ...restantes])) setFloors(enviada);
    } finally {
      salvandoOrdemRef.current = false;
      setSalvandoOrdem(false);
    }
  };

  // Preenche o primeiro campo vazio com o nome (chip de pavimento já usado), ou cria um novo
  // campo já com o nome — mesma lógica de "próximo campo" usada pelo Enter.
  const addOrFillFloor = (nome) => {
    setFloors(fl => {
      const emptyIdx = fl.findIndex(f => !f.trim());
      if (emptyIdx >= 0) {
        requestAnimationFrame(() => floorInputRefs.current[emptyIdx]?.focus());
        return fl.map((x, j) => j === emptyIdx ? nome : x);
      }
      return [...fl, nome];
    });
  };

  const handleConfirm = () => {
    if (!selectedFloors.length || !selectedTasks.length) return;
    let novas = etapas.map(e => ({ ...e }));
    let puladas = 0;
    const inicioProjeto = projectStartOffset(etapas);

    selectedTasks.forEach(taskId => {
      // Converter tarefa em grupo se ainda não for. Só zera a Predecessora/Sucessora própria
      // na PRIMEIRA vez (folha virando grupo agora) — se já era grupo (ex.: inserindo mais
      // pavimentos depois), preserva o dep como estava (ver recomputeHierarchy).
      novas = novas.map(e => e.id === taskId ? { ...e, isGroup: true, dep: e.isGroup ? e.dep : [] } : e);
      const task = novas.find(e => e.id === taskId);
      if (!task) return;

      // Não recria pavimento que já existe como subtarefa desta tarefa
      const existentes = new Set(
        novas.filter(e => e.parentId === taskId && e.pavimento)
             .map(e => e.pavimento.trim().toLowerCase())
      );
      // Ordem de criação = ordem VISUAL dos chips (ordemChips, que reflete o arrastar do
      // Passo 2, salvo ou não), não a ordem em que os checkboxes foram marcados (selectedFloors
      // por si só só registra isso) — sem isso, reordenar os pavimentos não tinha efeito nenhum
      // na sequência real das subtarefas criadas.
      const ordemSelecionada = ordemChips.filter(nome => selectedFloors.includes(nome));
      const paraInserir = ordemSelecionada.filter(nome => !existentes.has(nome.trim().toLowerCase()));
      puladas += ordemSelecionada.length - paraInserir.length;
      if (!paraInserir.length) return;

      // Encontra índice do último descendente para inserir subtarefas após ele
      let insertIdx = novas.findIndex(e => e.id === taskId);
      for (let i = insertIdx + 1; i < novas.length; i++) {
        let cur = novas[i], isDesc = false;
        while (cur && cur.parentId) {
          if (cur.parentId === taskId) { isDesc = true; break; }
          cur = novas.find(x => x.id === cur.parentId);
        }
        if (isDesc) insertIdx = i; else break;
      }

      // Cria subtarefas para cada pavimento, todas na MESMA data de início da tarefa-pai e
      // com 1 dia de duração fixo — pavimentos rodam em paralelo (equipes diferentes), sem
      // vínculo de Predecessora entre eles; o usuário ajusta data/duração de cada um depois,
      // na Lista/Gantt, conforme a necessidade real de cada pavimento. Sem predecessora nem
      // restrição a subtarefa iria ao início do projeto (voltarAoInicioDoProjeto), então a data do
      // pai, quando é depois do início, entra como "não iniciar antes de".
      const toInsert = paraInserir.map((nome, fi) => {
        return {
          id:         nextEtapaId([...novas, ...paraInserir.slice(0, fi).map((_, j) => ({ id: `E${9000 + j}` }))]),
          etapa:      `${task.etapa} - ${nome}`,
          nivel:      (task.nivel || 0) + 1,
          parentId:   taskId,
          isGroup:    false, collapsed: false,
          inicio:     task.inicio,
          ...(task.inicio > inicioProjeto ? { restricaoTipo: 'snet', restricaoData: offsetToISO(task.inicio) } : {}),
          dur:        1,
          avanco:     0, status: 'upcoming',
          dep:        [], milestone: false, responsavel: '',
          pavimento:  nome,
          modo:       'auto',
          customCols: emptyCustomCols(customCols),
          custo:      0,
        };
      });

      // Gera IDs únicos sequencialmente
      const uniqueSubs = [];
      for (const sub of toInsert) {
        const base = [...novas, ...uniqueSubs];
        uniqueSubs.push({ ...sub, id: nextEtapaId(base), displayId: nextDisplayId(base) });
      }

      novas = [
        ...novas.slice(0, insertIdx + 1),
        ...uniqueSubs,
        ...novas.slice(insertIdx + 1),
      ];
    });

    // A tarefa virou grupo, mas seu próprio inicio/dur (o envelope) ainda é o que ela tinha
    // como folha — sem isso o total geral (fim/duração da linha-pai) fica desatualizado em
    // relação aos pavimentos recém-criados (o arredondamento de subDur raramente fecha exato).
    novas = updateParentBounds(recomputeHierarchy(novas));
    onCommit(novas);
    onPavimentosCriados?.(validFloors);
    if (puladas > 0) toast(`${puladas} pavimento${puladas !== 1 ? 's' : ''} já existia${puladas !== 1 ? 'm' : ''} nas tarefas selecionadas e ${puladas !== 1 ? 'foram ignorados' : 'foi ignorado'}`, { tone: 'neutral' });
    onClose();
  };

  // Apenas registra os pavimentos na obra (disponíveis para reutilizar em inserções/fotos),
  // sem criar subtarefas agora. A lista da tela é a verdade: o que o usuário tirou daqui
  // sai também do cadastro da obra — senão o pavimento excluído voltava na próxima abertura.
  // Não fecha o modal: o usuário pode continuar ajustando a lista e seguir pro passo 2.
  const handleSalvarPreCadastro = () => {
    if (!validFloors.length) return;
    // Remoção implícita (pavimento tirado da lista) só é aplicada pra admin — pra quem
    // não é admin, o pavimento "removido" simplesmente reaparece na próxima abertura.
    if (isAdmin) pavimentosSalvos.filter(n => !validFloors.includes(n)).forEach(n => onPavimentoExcluir?.(n));
    onPavimentosCriados?.(validFloors);
    toast('Pré-cadastro salvo', { tone: 'success', icon: 'check' });
  };

  return (
    <Modal
      title="Inserção automática de pavimentos"
      subtitle={step === 1 ? 'Passo 1 de 2 — Definir pavimentos' : 'Passo 2 de 2 — Selecionar tarefas'}
      onClose={onClose}
      draggable
      resizable
      overlay={false}
      footer={
        <>
          <button className="btn btn-ghost" onClick={step === 1 ? onClose : () => setStep(1)}>
            {step === 1 ? 'Cancelar' : 'Voltar'}
          </button>
          {step === 1 ? (
            <>
              <button className="btn btn-ghost" disabled={!validFloors.length} onClick={handleSalvarPreCadastro}
                title="Sincroniza o cadastro da obra com esta lista (adiciona os novos e exclui os removidos), sem criar subtarefas agora">
                Salvar pré-cadastro
              </button>
              <button className="btn btn-primary" disabled={!validFloors.length} onClick={() => { setSelectedFloors(validFloors); setOrdemChips(validFloors); setStep(2); }}>
                Próximo →
              </button>
            </>
          ) : (
            <button className="btn btn-primary" disabled={!selectedTasks.length || !selectedFloors.length} onClick={handleConfirm}>
              Criar {selectedFloors.length} pavimento{selectedFloors.length !== 1 ? 's' : ''} em {selectedTasks.length} tarefa{selectedTasks.length !== 1 ? 's' : ''}
            </button>
          )}
        </>
      }
    >
      {step === 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <p style={{ marginBottom: 14, fontSize: 13, color: 'var(--text-muted)', flexShrink: 0 }}>
            Informe os nomes dos pavimentos. Use "Salvar pré-cadastro" para deixá-los disponíveis na obra (para reutilizar em inserções e fotos), ou "Próximo" para já criá-los como subtarefas das tarefas que você selecionar.
          </p>
          {/* flex-basis (não 0%) garante a altura padrão de 132px de hoje quando o modal ainda
              não foi redimensionado (altura indefinida); flex-grow é o que faz essa lista
              crescer de verdade ao arrastar o canto do modal — mesmo padrão já usado na lista
              de tarefas do Passo 2 abaixo (ver <Modal resizable>). */}
          <div style={{ flex: '1 1 132px', minHeight: 120, overflowY: 'auto', paddingRight: 4 }}>
            {floors.map((f, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <span style={{ width: 20, textAlign: 'right', fontSize: 12, color: 'var(--text-faint)', flexShrink: 0 }}>{i + 1}.</span>
                <input
                  ref={el => { floorInputRefs.current[i] = el; }}
                  className="input"
                  value={f}
                  autoFocus={i === 0}
                  onChange={ev => setFloors(fl => fl.map((x, j) => j === i ? ev.target.value : x))}
                  placeholder={`Ex.: Pavimento ${i + 1}`}
                  style={{ flex: 1 }}
                  onKeyDown={ev => {
                    if (ev.key !== 'Enter') return;
                    ev.preventDefault();
                    if (i < floors.length - 1) floorInputRefs.current[i + 1]?.focus();
                    else setFloors(fl => [...fl, '']);
                  }}
                />
                {floors.length > 1 && (
                  <button
                    className="btn btn-ghost"
                    style={{ width: 30, height: 30, padding: 0, fontSize: 16, lineHeight: 1, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    onClick={() => setFloors(fl => fl.filter((_, j) => j !== i))}
                  >×</button>
                )}
              </div>
            ))}
          </div>
          <button className="btn btn-ghost" style={{ fontSize: 12, marginTop: 4, gap: 5, flexShrink: 0 }} onClick={() => setFloors(fl => [...fl, ''])}>
            <Icon name="plus" size={12} /> Adicionar pavimento
          </button>

          {pavimentosSalvos.filter(n => !floors.includes(n)).length > 0 && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)', flexShrink: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-soft)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '.04em' }}>
                Pavimentos já usados nesta obra
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {pavimentosSalvos.filter(n => !floors.includes(n)).map(n => (
                  <span key={n} className="btn btn-ghost"
                    style={{ fontSize: 12, padding: '3px 6px 3px 10px', height: 26, borderRadius: 14, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ cursor: 'pointer' }} title="Adicionar aos pavimentos" onClick={() => addOrFillFloor(n)}>{n}</span>
                    {onPavimentoExcluir && isAdmin && (
                      <span role="button" title="Excluir do cadastro da obra"
                        onClick={() => onPavimentoExcluir(n)}
                        style={{ cursor: 'pointer', color: 'var(--text-faint)', fontSize: 13, lineHeight: 1, padding: '0 2px' }}>×</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, marginBottom: pavimentosCollapsed ? 10 : 8 }}>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>
              {pavimentosCollapsed
                ? `${selectedFloors.length} de ${validFloors.length} pavimento${validFloors.length !== 1 ? 's' : ''} selecionado${selectedFloors.length !== 1 ? 's' : ''}`
                : 'Escolha quais pavimentos serão criados:'}
            </p>
            {/* Só aparece quando a ordem dos chips mudou ("caso seja necessário"): grava na obra e leva a
                mesma ordem ao Passo 1. Sem salvar, a ordem vale só para criar os pavimentos agora. */}
            {onSalvarOrdemPavimentos && ordemMudou && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={salvarOrdem}
                disabled={salvandoOrdem}
                title="Grava esta ordem na obra: o Passo 1, a Medição e as Fotos passam a usá-la"
                style={{ marginLeft: 'auto', height: 26, padding: '0 10px', fontSize: 12, gap: 5, flexShrink: 0 }}
              >
                <Icon name="check" size={13} />{salvandoOrdem ? 'Salvando…' : 'Salvar ordem'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPavimentosCollapsed(v => !v)}
              title={pavimentosCollapsed ? 'Expandir pavimentos' : 'Recolher pavimentos'}
              style={{ marginLeft: onSalvarOrdemPavimentos && ordemMudou ? 0 : 'auto', width: 24, height: 24, padding: 0, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <Icon name="chevron-down" size={13} stroke={2.5}
                style={{ transform: pavimentosCollapsed ? 'rotate(-90deg)' : 'none', transition: 'transform .12s' }} />
            </button>
          </div>
          {!pavimentosCollapsed && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14, flexShrink: 0 }}>
              {ordemChips.map(nome => {
                const marcado = selectedFloors.includes(nome);
                // Lado do chip em que o pegado vai cair: metade esquerda = antes, direita = depois.
                const ladoDoMouse = (ev) => {
                  const r = ev.currentTarget.getBoundingClientRect();
                  return ev.clientX > r.left + r.width / 2;
                };
                return (
                  <label key={nome} className="btn btn-ghost"
                    onDragOver={ev => {
                      if (dragFloorRef.current == null) return; // arraste de outra coisa (arquivo, texto): não é daqui
                      ev.preventDefault();
                      ev.dataTransfer.dropEffect = 'move';
                      const depois = ladoDoMouse(ev);
                      // Só mostra a linha onde soltar muda alguma coisa: sobre o próprio chip, ou colado
                      // nele, a ordem continua a mesma e a linha enganaria.
                      const muda = moverSelecionadosPara(ordemChips, new Set([dragFloorRef.current]), nome, depois) !== ordemChips;
                      if (!muda) { if (alvoChip) setAlvoChip(null); return; }
                      if (alvoChip?.nome !== nome || alvoChip.depois !== depois) setAlvoChip({ nome, depois });
                    }}
                    // Saiu do chip (para o vão ou para fora): some a linha. Passar para um filho do próprio
                    // chip (alça, caixa, texto) também dispara dragleave, mas aí o relatedTarget está dentro.
                    onDragLeave={ev => { if (!ev.currentTarget.contains(ev.relatedTarget)) setAlvoChip(cur => cur?.nome === nome ? null : cur); }}
                    onDrop={ev => {
                      ev.preventDefault();
                      if (dragFloorRef.current == null) return;
                      soltarChipEm(nome, ladoDoMouse(ev));
                    }}
                    style={{ position: 'relative', fontSize: 12.5, padding: '4px 10px 4px 4px', height: 28, borderRadius: 14, cursor: 'pointer',
                             display: 'inline-flex', alignItems: 'center', gap: 4,
                             opacity: arrastandoChip === nome ? 0.4 : 1,
                             background: marcado ? 'var(--brand-tint)' : undefined,
                             borderColor: marcado ? 'var(--brand)' : undefined,
                             color: marcado ? 'var(--brand)' : undefined }}>
                    {/* A linha que mostra onde o chip pegado vai ficar: no vão de 6px entre os chips. */}
                    {alvoChip?.nome === nome && (
                      <span aria-hidden="true" data-pav-linha={alvoChip.depois ? 'depois' : 'antes'}
                        style={{ position: 'absolute', top: -3, bottom: -3, [alvoChip.depois ? 'right' : 'left']: -5,
                                 width: 3, borderRadius: 2, background: 'var(--brand)', pointerEvents: 'none' }} />
                    )}
                    <span
                      draggable={!salvandoOrdem}
                      onDragStart={ev => {
                        dragFloorRef.current = nome;
                        ev.dataTransfer.effectAllowed = 'move';
                        ev.dataTransfer.setData('text/plain', nome); // o Firefox só começa o arraste com algum dado
                        // Leva o chip inteiro como imagem do arraste (senão seria só a alça pequena).
                        const chip = ev.currentTarget.closest('label');
                        if (chip) ev.dataTransfer.setDragImage?.(chip, 12, 14);
                        // O esmaecido entra depois do evento: mexer no estilo dentro do dragstart deixa o
                        // navegador capturar (ou até cancelar) o arraste com o chip já alterado.
                        setTimeout(() => { if (dragFloorRef.current === nome) setArrastandoChip(nome); }, 0);
                      }}
                      onDragEnd={terminarArrasteChip}
                      title="Arrastar para reordenar"
                      style={{ cursor: salvandoOrdem ? 'default' : 'grab', display: 'flex', opacity: 0.45 }}
                    >
                      <Icon name="grip" size={11} />
                    </span>
                    <input type="checkbox" checked={marcado}
                      onChange={ev => setSelectedFloors(sf => ev.target.checked ? [...sf, nome] : sf.filter(n => n !== nome))} />
                    {nome}
                  </label>
                );
              })}
            </div>
          )}
          <p style={{ marginBottom: 12, fontSize: 13, color: 'var(--text-muted)', flexShrink: 0 }}>
            Selecione as tarefas que receberão os pavimentos como subtarefas.
          </p>
          <input
            className="input"
            placeholder="Buscar tarefa…"
            value={buscaTarefa}
            onChange={ev => setBuscaTarefa(ev.target.value)}
            style={{ width: '100%', marginBottom: 8, flexShrink: 0 }}
          />
          {/* flex-basis (não 0%) garante uma altura padrão de ~320/400px quando o modal ainda
              não foi redimensionado (altura indefinida); flex-grow é o que faz essa área
              crescer de verdade ao arrastar o canto do modal — ver <Modal resizable>. */}
          <div style={{ flex: `1 1 ${pavimentosCollapsed ? 400 : 320}px`, minHeight: 120, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
            {etapasFiltradas.length === 0 && (
              <div style={{ padding: '14px 16px', fontSize: 13, color: 'var(--text-faint)', textAlign: 'center' }}>
                Nenhuma tarefa encontrada para essa busca.
              </div>
            )}
            {etapasFiltradas.map(e => (
              <label key={e.id} style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '8px 14px', cursor: 'pointer',
                borderBottom: '1px solid var(--border)',
                background: selectedTasks.includes(e.id) ? 'var(--brand-tint)' : 'transparent',
              }}>
                <input
                  type="checkbox"
                  checked={selectedTasks.includes(e.id)}
                  onChange={ev => {
                    if (ev.target.checked) setSelectedTasks(ts => [...ts, e.id]);
                    else setSelectedTasks(ts => ts.filter(id => id !== e.id));
                  }}
                />
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-faint)', minWidth: 32 }}>{rowNumberMap[e.id] ?? e.id}</span>
                <span style={{ paddingLeft: (e.nivel || 0) * 16, fontSize: 13, fontWeight: e.isGroup ? 600 : 400 }}>
                  {e.etapa}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
};

// Mesmos 4 tipos de vínculo do Formulário de Tarefa (TaskFormPanel.jsx: DEP_TIPOS) — TI é o
// padrão (Término → Início); repetido aqui em vez de importado porque os dois arquivos não
// compartilham essa constante hoje.
const DEP_TIPOS = ['TI', 'TT', 'II', 'IT'];

// ─── OrdemPavimentosModal — ordem dos pavimentos no filtro da Medição ─────────
// Rascunho local com Subir/Descer e arrastar a linha para mover (HTML5, só com mouse: no toque
// ficam as setas). Dá para marcar vários pavimentos (caixa, ou Shift + clique para um intervalo)
// e mover todos juntos: as setas, o arraste e o "Ao topo" / "Ao fim" valem para a seleção inteira
// quando a linha tocada faz parte dela; senão movem só a linha tocada. Gravado de uma vez no
// Salvar (uma chamada para a obra inteira): um toque errado se desfaz no Cancelar, sem nada pela
// metade no banco. Quem não estiver na lista (pavimento criado depois) aparece no final até
// alguém reposicionar.
// `onSalvar(lista)` devolve true quando gravou. A janela NÃO fecha: dá para seguir ajustando e
// salvar de novo, e a lista gravada passa a ser a nova base da comparação (os avisos de erro e o
// de sucesso ficam com quem chama).
export const OrdemPavimentosModal = ({ pavimentos, onSalvar, onClose }) => {
  const [lista, setLista] = React.useState(pavimentos);
  // Última ordem gravada (ou a de abertura): "mudou" compara com ela, e não com a prop, que só
  // reflete a gravação depois que quem chama recarrega os pavimentos do banco.
  const [base, setBase] = React.useState(pavimentos);
  const [salvando, setSalvando] = React.useState(false);
  const [selecionados, setSelecionados] = React.useState(() => new Set());
  const ancoraRef = React.useRef(null); // última linha clicada: ponto de partida do Shift + clique
  const travaRef = React.useRef(false);
  const btnRefs = React.useRef({});
  const linhaRefs = React.useRef({});
  const focoRef = React.useRef(null);
  const verRef = React.useRef(null);
  const mudou = lista.some((p, i) => p !== base[i]);
  const qtdSel = selecionados.size;
  const todosMarcados = lista.length > 0 && qtdSel === lista.length;

  // Depois de mover, o foco volta ao botão que foi tocado (a linha troca de lugar no DOM e,
  // sem isso, quem usa o teclado perdia o ponto a cada Subir/Descer). Com "Ao topo" / "Ao fim" a
  // seleção pula para longe: leva a primeira (ou a última) linha dela para a área visível.
  React.useEffect(() => {
    if (focoRef.current) btnRefs.current[focoRef.current]?.focus();
    focoRef.current = null;
    if (verRef.current) linhaRefs.current[verRef.current]?.scrollIntoView?.({ block: 'nearest' });
    verRef.current = null;
  }, [lista]);

  // Quem se move: a seleção inteira, se a linha tocada faz parte dela; senão só a linha tocada.
  const grupoDe = (p) => (selecionados.has(p) ? selecionados : new Set([p]));

  const mover = (p, delta) => {
    if (travaRef.current) return;
    const nova = moverSelecionados(lista, grupoDe(p), delta);
    if (nova === lista) return; // já na ponta
    focoRef.current = `${p}:${delta}`;
    setLista(nova);
  };
  // Seta sem efeito (grupo já encostado na ponta): fica com aria-disabled, como a primeira e a
  // última linha sempre ficaram.
  const semMovimento = (p, delta) => moverSelecionados(lista, grupoDe(p), delta) === lista;

  const levarAoExtremo = (onde) => {
    if (travaRef.current || qtdSel === 0) return;
    const nova = moverSelecionadosExtremo(lista, selecionados, onde);
    if (nova === lista) return;
    const grupo = nova.filter(p => selecionados.has(p));
    verRef.current = onde === 'topo' ? grupo[0] : grupo[grupo.length - 1];
    setLista(nova);
  };

  // Clique na linha (ou na caixa): marca/desmarca. Com Shift, marca tudo entre a última linha
  // clicada e esta. A âncora é lida antes do setState: a função dele roda depois, já com a
  // âncora trocada.
  const clicarLinha = (p, shift) => {
    const ancora = ancoraRef.current;
    ancoraRef.current = p;
    setSelecionados(atual => {
      const novo = new Set(atual);
      if (shift && ancora) intervaloNaLista(lista, ancora, p).forEach(n => novo.add(n));
      else if (novo.has(p)) novo.delete(p);
      else novo.add(p);
      return novo;
    });
  };
  // Caixa do topo (como a do e-mail): sem nenhum marcado, marca todos; com algum marcado, limpa.
  const alternarTodos = () => {
    ancoraRef.current = null;
    setSelecionados(qtdSel === 0 ? new Set(lista) : new Set());
  };

  // Arrastar a linha: `dragRef` guarda quem está sendo arrastado (a lógica dos eventos não pode
  // depender de state, que só vale no render seguinte); `arrastando` e `alvo` são só o visual:
  // linhas esmaecidas (a seleção toda, se a linha pegada estiver nela) e uma linha azul no lado do
  // alvo em que o item vai cair (depois, se arrastando para baixo). Só move ao soltar, para a
  // lista não pular debaixo do mouse.
  const dragRef = React.useRef(null);
  const [arrastando, setArrastando] = React.useState(null);
  const [alvo, setAlvo] = React.useState(null); // { nome, depois }
  const terminarArraste = () => { dragRef.current = null; setArrastando(null); setAlvo(null); };
  const soltarEm = (nomeAlvo) => {
    const pegada = dragRef.current;
    const depois = lista.indexOf(pegada) < lista.indexOf(nomeAlvo);
    const nova = moverSelecionadosPara(lista, grupoDe(pegada), nomeAlvo, depois);
    terminarArraste();
    if (nova !== lista) setLista(nova);
  };
  const emArraste = arrastando != null ? grupoDe(arrastando) : null;

  // Rolagem automática enquanto arrasta: com muitos pavimentos, levar um para longe exigia soltar,
  // rolar e pegar de novo, porque o arraste nativo não rola a janela de forma confiável. Usa o mesmo
  // cálculo da Lista (passoDeRolagem), alimentado pelo `dragover` do document: durante um arraste
  // HTML5 o mousemove não dispara, e o dragover segue disparando mesmo com o mouse parado.
  const corpoRef = React.useRef(null);
  React.useEffect(() => {
    if (arrastando == null) return undefined;
    const sc = corpoRef.current?.closest('.modal-body'); // quem rola é o corpo da janela
    if (!sc) return undefined;
    let ptrY = null, raf = null;
    const quadro = () => {
      raf = null;
      if (ptrY == null) return;
      const r = sc.getBoundingClientRect();
      // A barra de seleção fica presa em cima da área rolável e cobre as primeiras linhas: o topo
      // "visível" da lista começa abaixo dela (o mouse sobre a barra rola para cima).
      const barra = sc.querySelector('.pav-barra');
      const topo = barra ? Math.max(r.top, barra.getBoundingClientRect().bottom) : r.top;
      const passo = passoDeRolagem(ptrY, { top: topo, bottom: Math.min(r.bottom, window.innerHeight) },
        sc.scrollTop, sc.scrollHeight - sc.clientHeight);
      if (passo) {
        sc.scrollTop += passo;
        raf = requestAnimationFrame(quadro); // só continua enquanto estiver rolando
      }
    };
    const aoArrastarSobre = (ev) => { ptrY = ev.clientY; if (raf == null) raf = requestAnimationFrame(quadro); };
    document.addEventListener('dragover', aoArrastarSobre);
    return () => {
      document.removeEventListener('dragover', aoArrastarSobre);
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, [arrastando]);

  const salvar = async () => {
    if (travaRef.current || !mudou) return;
    travaRef.current = true;
    setSalvando(true);
    const enviada = lista; // nada move a lista durante a gravação (mover/arrastar respeitam a trava)
    try {
      if (await onSalvar(enviada)) setBase(enviada);
    } finally {
      travaRef.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal title="Ordem dos pavimentos" subtitle="Todos os pavimentos do cronograma" onClose={onClose} size="compact" draggable overlay={false}
      footer={(
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={salvando}>{mudou ? 'Cancelar' : 'Fechar'}</button>
          <button className="btn btn-primary" onClick={salvar} disabled={salvando || !mudou}>
            <Icon name="check" size={14} />{salvando ? 'Salvando…' : 'Salvar ordem'}
          </button>
        </>
      )}>
      <div className="stack">
        <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
          Marque vários pavimentos (na caixa, ou com Shift + clique para um intervalo) e use as setas ou
          arraste uma das linhas marcadas para mover todos juntos. A Medição mostra, em cada mês, só os
          pavimentos daquele mês, nesta ordem. Pavimentos novos, que ainda não estiverem aqui, aparecem no final da lista.
        </div>
        {lista.length === 0
          ? <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Nenhum pavimento nas tarefas desta obra.</div>
          : (
            <div ref={corpoRef}>
              <div className="pav-barra">
                <label className="pav-barra-todos" title={qtdSel === 0 ? 'Marcar todos' : 'Limpar a seleção'}>
                  <input type="checkbox" checked={todosMarcados}
                    ref={el => { if (el) el.indeterminate = qtdSel > 0 && !todosMarcados; }}
                    onChange={alternarTodos} disabled={salvando} />
                  <span>{qtdSel === 0 ? 'Nenhum marcado' : `${qtdSel} ${qtdSel === 1 ? 'marcado' : 'marcados'}`}</span>
                </label>
                <div className="pav-barra-acoes">
                  <button type="button" className="btn btn-ghost btn-sm" title="Levar os selecionados para o início da lista"
                    onClick={() => levarAoExtremo('topo')} disabled={qtdSel === 0 || salvando}>
                    <Icon name="chevron-up" size={14} />Ao topo
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" title="Levar os selecionados para o fim da lista"
                    onClick={() => levarAoExtremo('fim')} disabled={qtdSel === 0 || salvando}>
                    <Icon name="chevron-down" size={14} />Ao fim
                  </button>
                </div>
              </div>
              <table className="tbl pav-lista">
                <tbody>
                  {lista.map((p, i) => {
                    const marcado = selecionados.has(p);
                    return (
                      <tr key={p}
                        ref={el => { linhaRefs.current[p] = el; }}
                        className={marcado ? 'pav-sel' : undefined}
                        draggable={!salvando}
                        title="Arraste para mover"
                        onClick={ev => { if (!ev.target.closest('button, input')) clicarLinha(p, ev.shiftKey); }}
                        onDragStart={ev => {
                          if (travaRef.current) { ev.preventDefault(); return; }
                          dragRef.current = p;
                          ev.dataTransfer.effectAllowed = 'move';
                          ev.dataTransfer.setData('text/plain', p); // o Firefox só começa o arraste com algum dado
                          // O visual esmaecido entra depois do evento: mexer no estilo dentro do dragstart
                          // deixa o navegador capturar (ou até cancelar) o arraste com a linha já alterada.
                          setTimeout(() => { if (dragRef.current === p) setArrastando(p); }, 0);
                        }}
                        onDragOver={ev => {
                          if (dragRef.current == null) return; // arraste de outra coisa (arquivo, texto): não é daqui
                          ev.preventDefault();
                          ev.dataTransfer.dropEffect = 'move';
                          // Sobre a própria linha pegada ou sobre outra do mesmo grupo: soltar aqui não faz nada.
                          if (grupoDe(dragRef.current).has(p)) { if (alvo) setAlvo(null); return; }
                          const depois = lista.indexOf(dragRef.current) < i;
                          if (alvo?.nome !== p || alvo.depois !== depois) setAlvo({ nome: p, depois });
                        }}
                        onDrop={ev => { ev.preventDefault(); if (dragRef.current != null) soltarEm(p); }}
                        onDragEnd={terminarArraste}
                        style={{
                          cursor: salvando ? 'default' : 'grab',
                          opacity: emArraste?.has(p) ? 0.4 : 1,
                          boxShadow: alvo?.nome === p ? `inset 0 ${alvo.depois ? '-' : ''}2px 0 var(--brand)` : undefined,
                        }}>
                        <td style={{ padding: '6px 0 6px 8px', width: 1 }}>
                          <input type="checkbox" checked={marcado} aria-label={`Selecionar ${p}`}
                            onChange={ev => clicarLinha(p, ev.nativeEvent.shiftKey)} />
                        </td>
                        <td style={{ padding: '6px 0', width: 1, color: 'var(--text-faint)' }} aria-hidden="true">
                          <Icon name="grip" size={14} />
                        </td>
                        <td style={{ padding: '6px 8px', wordBreak: 'break-word' }}>{p}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap', padding: '6px 8px', width: 1 }}>
                          {/* aria-disabled em vez de disabled: botão desabilitado perde o foco (mesmo
                              padrão do modal de pavimentos das Fotos). */}
                          <div className="pav-acoes">
                            <button className="icon-btn" title="Subir" aria-label={`Subir ${p}`} aria-disabled={salvando || semMovimento(p, -1)}
                              ref={el => { btnRefs.current[`${p}:-1`] = el; }} onClick={() => mover(p, -1)}>
                              <Icon name="chevron-up" size={14} />
                            </button>
                            <button className="icon-btn" title="Descer" aria-label={`Descer ${p}`} aria-disabled={salvando || semMovimento(p, 1)}
                              ref={el => { btnRefs.current[`${p}:1`] = el; }} onClick={() => mover(p, 1)}>
                              <Icon name="chevron-down" size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </Modal>
  );
};

// Altura das listas do modal Vincular tarefas (px): padrão, limites do ajuste por arraste e chave onde
// a escolha fica guardada. A tabela "Vínculos a criar" usa ALT_TOTAL_PAINEIS menos a das listas.
const ALT_LISTAS_PADRAO = 340;
const ALT_LISTAS_MIN = 140;
const ALT_LISTAS_MAX = 480;
const ALT_TOTAL_PAINEIS = 600;
const ALT_LISTAS_KEY = 'vincular_alt_listas';

// ─── VincularTarefasModal — cria vínculos de Predecessora/Sucessora em lote ───
// Duas listas com busca (predecessoras candidatas à esquerda, sucessoras candidatas à
// direita); pra cada sucessora marcada, um dropdown escolhe manualmente qual das
// predecessoras marcadas ela recebe. Sem casamento automático por nome/posição — o
// mapeamento entre os dois grupos pode ter deslocamento (ex.: Alvenaria Tipo 1 depende
// de Estrutura Tipo 2), então quem decide é o usuário. Atalho opcional: depois de escolher a
// predecessora de uma ou mais sucessoras, o botão "Vincular em sequência" liga as seguintes na ordem, a
// partir da ÚLTIMA escolha, até acabar (cobre o deslocamento). Só PREENCHE os dropdowns; o usuário
// confere e confirma em "Criar N vínculos". Os vínculos que a sucessora já tem aparecem como linhas
// "vínculo atual" editáveis (trocar predecessora, tipo, folga ou remover) e o botão passa a "Aplicar
// N alterações"; tudo num único commit (ver aplicarVinculosEmLote).
export const VincularTarefasModal = ({ etapas, rowNumberMap = {}, onCommit, onClose }) => {
  const toast = useToast();
  const [buscaPred, setBuscaPred] = React.useState('');
  const [buscaSucc, setBuscaSucc] = React.useState('');
  // Sempre começa vazio, mesmo que a Lista já tivesse uma tarefa selecionada ao abrir o
  // modal — o usuário escolhe as predecessoras/sucessoras aqui, não herda a seleção da grade.
  const [predSelected, setPredSelected] = React.useState([]);
  const [succSelected, setSuccSelected] = React.useState([]);
  const [links, setLinks] = React.useState({}); // succId -> predId ('' = "Nenhuma")
  // Tipo/folga por vínculo — separado de `links` de propósito: `links[succId]` continua só
  // o id (string), então o filtro "tem vínculo" (Object.values(links).filter(Boolean)) não
  // muda. Sem entrada aqui = padrão TI/0, igual o comportamento de antes desta tela ganhar
  // escolha de tipo.
  const [linkMeta, setLinkMeta] = React.useState({}); // succId -> { tipo, lag }
  // Alterações nos vínculos que a sucessora JÁ tem (linhas "vínculo atual" da tabela). Só guarda a
  // diferença em relação ao vínculo atual: succId -> predecessora atual -> { remover?, predId?, tipo?, lag? }
  // (ver aplicarVinculosEmLote). Fica fora de `links`, que só descreve vínculos NOVOS.
  const [edicoes, setEdicoes] = React.useState({});
  // Altura das listas de predecessoras/sucessoras; a tabela "Vínculos a criar" fica com o resto (a soma
  // é fixa), então arrastar a linha entre elas troca espaço de uma pela outra. Lembrada entre aberturas.
  const [alturaListas, setAlturaListas] = React.useState(() => {
    try {
      const v = parseInt(localStorage.getItem(ALT_LISTAS_KEY), 10);
      if (Number.isFinite(v)) return Math.min(ALT_LISTAS_MAX, Math.max(ALT_LISTAS_MIN, v));
    } catch { /* sem localStorage: usa o padrão */ }
    return ALT_LISTAS_PADRAO;
  });
  const iniciarAjusteListas = (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const y0 = ev.clientY, h0 = alturaListas;
    let atual = h0;
    const mv = (e) => {
      atual = Math.min(ALT_LISTAS_MAX, Math.max(ALT_LISTAS_MIN, Math.round(h0 + (e.clientY - y0))));
      setAlturaListas(atual);
    };
    const up = () => {
      document.removeEventListener('mousemove', mv);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try { localStorage.setItem(ALT_LISTAS_KEY, String(atual)); } catch { /* ignore */ }
    };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', mv);
    document.addEventListener('mouseup', up);
  };
  const restaurarAlturaListas = () => {
    setAlturaListas(ALT_LISTAS_PADRAO);
    try { localStorage.removeItem(ALT_LISTAS_KEY); } catch { /* ignore */ }
  };
  // Grupos recolhidos em cada lista (independentes uma da outra) — reduz a rolagem em
  // EAPs grandes, escondendo as folhas de um grupo que já foi todo marcado/descartado.
  const [predCollapsed, setPredCollapsed] = React.useState(() => new Set());
  const [succCollapsed, setSuccCollapsed] = React.useState(() => new Set());
  // Recolhe as duas listas de seleção (Predecessoras/Sucessoras) depois de escolhidas, pra
  // sobrar mais espaço na tela pra ver "Vínculos a criar" sem precisar rolar o modal inteiro.
  const [pickersCollapsed, setPickersCollapsed] = React.useState(false);

  const normBusca = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  // Nem toda tarefa-pai desta base tem `isGroup` marcado (dado legado/importado) — mesma
  // regra de robustez já usada na Lista (`e.isGroup || hasChildren`): considera tarefa-pai
  // quem tem filhas, mesmo sem a flag.
  const parentIdSet = React.useMemo(() => new Set(etapas.filter(e => e.parentId).map(e => e.parentId)), [etapas]);
  const ehGrupo = (e) => e.isGroup || parentIdSet.has(e.id);
  const leafTasks = React.useMemo(() => etapas.filter(e => !ehGrupo(e)), [etapas, parentIdSet]);

  // Ids do(s) pai(s) direto(s) até a raiz — usado pra manter a linha do grupo visível
  // quando a busca só casa com uma tarefa-filha (senão a filha aparecia "solta", sem
  // contexto de hierarquia).
  const ancestraisDe = (task) => {
    const out = [];
    let cur = task;
    while (cur?.parentId) {
      const pai = etapas.find(e => e.id === cur.parentId);
      if (!pai) break;
      out.push(pai.id);
      cur = pai;
    }
    return out;
  };
  // Busca que enxerga a subárvore (mesma regra do "Adicionar vínculo" do Orçamento x
  // Cronograma): uma tarefa entra se ela casa pelo nome, é ANCESTRAL de quem casou (dá
  // contexto — sem isso o grupo some e a filha marcada fica sem cabeçalho) ou
  // DESCENDENTE de quem casou (é o que o usuário quer marcar em massa).
  const filtrarComSubarvore = (busca) => {
    const q = normBusca(busca);
    if (!q) return etapas;
    const casaram = etapas.filter(e => normBusca(e.etapa).includes(q));
    if (!casaram.length) return [];
    const manter = new Set();
    const raizesIds = new Set(casaram.map(e => e.id));
    casaram.forEach(e => { manter.add(e.id); ancestraisDe(e).forEach(aid => manter.add(aid)); });
    const ehDescendente = (e) => ancestraisDe(e).some(aid => raizesIds.has(aid));
    return etapas.filter(e => manter.has(e.id) || ehDescendente(e));
  };
  const predFiltradas = React.useMemo(() => filtrarComSubarvore(buscaPred), [etapas, buscaPred]);
  const succFiltradas = React.useMemo(() => filtrarComSubarvore(buscaSucc), [etapas, buscaSucc]);
  const succRows = React.useMemo(() => leafTasks.filter(e => succSelected.includes(e.id)), [leafTasks, succSelected]);
  // Posição de cada tarefa no cronograma: as predecessoras dos dropdowns saem nessa ordem (não na ordem em
  // que as caixas foram marcadas), que também é a do "Vincular em sequência".
  const posicaoNoCronograma = React.useMemo(() => new Map(etapas.map((e, i) => [e.id, i])), [etapas]);
  // Cabeçalho de tarefa pai antes da primeira sucessora de cada trecho do mesmo pai (id da 1ª -> trecho):
  // só quando as sucessoras vêm de MAIS de um pai (com um pai só a tabela fica como sempre).
  const cabecalhosSucc = React.useMemo(() => {
    const grupos = agruparPorPai(etapas, succRows.map(s => s.id));
    return new Set(grupos.map(g => g.paiId)).size > 1 ? new Map(grupos.map(g => [g.ids[0], g])) : null;
  }, [etapas, succRows]);
  const qtdLinks = Object.values(links).filter(Boolean).length;
  const qtdEdicoes = Object.values(edicoes).reduce((n, porDep) => n + Object.values(porDep).filter(x => Object.keys(x).length).length, 0);
  const qtdAlteracoes = qtdLinks + qtdEdicoes;

  // Muda um campo de um vínculo atual da sucessora. Voltar ao valor de origem desfaz a alteração, para
  // o rodapé só contar o que de fato difere do que já está gravado.
  const editarVinculo = (succId, d, patch) => setEdicoes(cur => {
    const x = { ...(cur[succId]?.[d.id] || {}), ...patch };
    if (x.predId === d.id) delete x.predId;
    if (x.tipo !== undefined && x.tipo === (d.tipo || 'TI')) delete x.tipo;
    if (x.lag !== undefined && x.lag === (d.lag ?? 0)) delete x.lag;
    if (!x.remover) delete x.remover;
    const porDep = { ...(cur[succId] || {}) };
    if (Object.keys(x).length) porDep[d.id] = x; else delete porDep[d.id];
    const next = { ...cur };
    if (Object.keys(porDep).length) next[succId] = porDep; else delete next[succId];
    return next;
  });

  // Delete com o dropdown de predecessora em foco apaga o vínculo daquela linha (como no Project): na
  // linha de vínculo NOVO volta a "Nenhuma" (e o tipo/folga ao padrão); no "vínculo atual" marca para
  // remover (continua desfazível pelo botão "Desfazer", e só vale ao clicar em Aplicar).
  const aoApertarDelete = (ev, acao) => {
    if (ev.key !== 'Delete') return;
    ev.preventDefault();
    acao();
  };
  const limparVinculoNovo = (succId) => {
    setLinks(l => ({ ...l, [succId]: '' }));
    setLinkMeta(m => { const n = { ...m }; delete n[succId]; return n; });
  };

  // <option> de uma predecessora, com início/término junto do nome — <option> nativo só aceita texto
  // puro (sem segunda linha/coluna própria), então entra tudo na mesma label. predSelected só guarda
  // folha (o checkbox de grupo marca os descendentes, nunca o próprio grupo), então p.inicio/dur bastam,
  // sem precisar do envelope de grupo (groupVals).
  const opcaoPred = (pid) => {
    const p = etapas.find(e => e.id === pid);
    const datas = p ? `${isoToBR(offsetToISO(p.inicio))} → ${isoToBR(offsetToISO(taskEndDisplay(p)))}` : '';
    return <option key={pid} value={pid}>{(p?.etapa ?? pid) + (datas ? ` · ${datas}` : '')}</option>;
  };
  // Opções de um dropdown de predecessora, na ordem do cronograma. Vindo de MAIS de um pai, cada trecho
  // do mesmo pai fica num <optgroup> com o nome dele; com um pai só, lista plana como sempre.
  const opcoesDePredecessora = (pids) => {
    const ordenados = [...pids].sort((a, b) => (posicaoNoCronograma.get(a) ?? Infinity) - (posicaoNoCronograma.get(b) ?? Infinity));
    const grupos = agruparPorPai(etapas, ordenados);
    if (new Set(grupos.map(g => g.paiId)).size <= 1) return ordenados.map(opcaoPred);
    return grupos.map((g, i) => (g.rotulo
      ? <optgroup key={`${g.paiId}|${i}`} className="optgroup-pai" label={g.rotulo}>{g.ids.map(opcaoPred)}</optgroup>
      : <React.Fragment key={`sem-pai|${i}`}>{g.ids.map(opcaoPred)}</React.Fragment>));
  };

  // Folhas (não-grupo) abaixo de `pai`, dentro da lista VISÍVEL (`lista`, não a completa) —
  // clicar no grupo marca só o que está na tela, igual ao "Adicionar vínculo" do Orçamento.
  const folhasDaSubarvore = (pai, lista) => {
    const descIds = collectDescendantIds(pai.id, etapas);
    return lista.filter(e => !ehGrupo(e) && e.id !== pai.id && descIds.has(e.id));
  };

  // Desmarcar uma predecessora limpa qualquer dropdown que apontava pra ela (evita vínculo
  // "fantasma" apontando pra uma opção que sumiu da lista).
  const togglePred = (ids, checked) => {
    const alvo = Array.isArray(ids) ? ids : [ids];
    setPredSelected(cur => checked
      ? [...new Set([...cur, ...alvo])]
      : cur.filter(x => !alvo.includes(x)));
    if (!checked) {
      setLinks(l => {
        const next = { ...l };
        for (const k of Object.keys(next)) if (alvo.includes(next[k])) delete next[k];
        return next;
      });
      // Vínculo atual com ELA (a linha some da tabela, ver o filtro das linhas "vínculo atual"): as
      // alterações dele são descartadas. Troca de predecessora de um vínculo atual que apontava para
      // ela: volta à predecessora de origem.
      setEdicoes(cur => {
        let mudou = false;
        const next = {};
        for (const [sid, porDep] of Object.entries(cur)) {
          const novoPorDep = {};
          for (const [did, x] of Object.entries(porDep)) {
            if (alvo.includes(did)) {
              mudou = true;
            } else if (alvo.includes(x.predId)) {
              mudou = true;
              const resto = { ...x };
              delete resto.predId;
              if (Object.keys(resto).length) novoPorDep[did] = resto;
            } else novoPorDep[did] = x;
          }
          if (Object.keys(novoPorDep).length) next[sid] = novoPorDep;
        }
        return mudou ? next : cur;
      });
    }
  };
  // Desmarcar uma sucessora remove a linha de vínculo dela (some da seção de baixo).
  const toggleSucc = (ids, checked) => {
    const alvo = Array.isArray(ids) ? ids : [ids];
    setSuccSelected(cur => checked
      ? [...new Set([...cur, ...alvo])]
      : cur.filter(x => !alvo.includes(x)));
    if (!checked) {
      setLinks(l => {
        const next = { ...l };
        alvo.forEach(id => delete next[id]);
        return next;
      });
      setLinkMeta(m => {
        const next = { ...m };
        alvo.forEach(id => delete next[id]);
        return next;
      });
      setEdicoes(cur => {
        const next = { ...cur };
        alvo.forEach(id => delete next[id]);
        return next;
      });
    }
  };

  // "Vincular em sequência": parte da ÚLTIMA sucessora que já tem predecessora escolhida e liga as
  // seguintes na ordem (ver parearEmSequencia); o que a pessoa escolheu à mão, em qualquer linha, fica
  // como está. Só precisa de uma escolha feita.
  const temEscolha = succRows.some(s => links[s.id] && predSelected.includes(links[s.id]));
  const dicaEmSequencia = temEscolha
    ? 'Liga as sucessoras seguintes em sequência, a partir da última que você escolheu: cada uma recebe a predecessora seguinte da lista, até acabar. As suas escolhas ficam como estão. Confira antes de criar.'
    : 'Escolha a predecessora de uma sucessora na coluna Predecessora; o botão liga as seguintes em sequência a partir da última escolhida.';
  const vincularEmSequencia = () => {
    const { pares, semPar } = parearEmSequencia(etapas, predSelected, succSelected, links);
    const n = Object.keys(pares).length;
    if (!n && !semPar.length) { toast('Não há sucessora depois da que você escolheu', { tone: 'neutral' }); return; }
    // Substitui o dropdown das sucessoras seguintes à escolhida (as que ficaram sem predecessora voltam a
    // "Nenhuma"); as de antes e o tipo/folga (linkMeta) ficam como estão.
    setLinks(l => ({ ...l, ...Object.fromEntries(semPar.map(id => [id, ''])), ...pares }));
    if (n) toast(`${n} sucessora${n !== 1 ? 's' : ''} ligada${n !== 1 ? 's' : ''} em sequência. Confira e clique em Criar`, { tone: 'success', icon: 'check' });
    if (semPar.length) toast(`${semPar.length} sucessora${semPar.length !== 1 ? 's' : ''} sem predecessora: acabaram as marcadas`, { tone: 'warning', icon: 'alert-triangle' });
  };

  const handleConfirm = () => {
    const novos = Object.entries(links).filter(([, predId]) => predId);
    if (!novos.length && !qtdEdicoes) return;
    // Vínculos novos e alterações nos atuais num único commit (um passo de Ctrl+Z).
    const r = aplicarVinculosEmLote(etapas, { novos, edicoes, meta: linkMeta });
    if (r.etapas !== etapas) onCommit(autoScheduleFromDeps(r.etapas));
    const partes = [];
    if (r.criados) partes.push(`${r.criados} criado${r.criados !== 1 ? 's' : ''}`);
    if (r.alterados) partes.push(`${r.alterados} alterado${r.alterados !== 1 ? 's' : ''}`);
    if (r.removidos) partes.push(`${r.removidos} removido${r.removidos !== 1 ? 's' : ''}`);
    if (partes.length) toast(`Vínculos: ${partes.join(', ')}`, { tone: 'success', icon: 'check' });
    if (r.ignorados > 0) {
      toast(`${r.ignorados} vínculo${r.ignorados !== 1 ? 's' : ''} já exist${r.ignorados !== 1 ? 'iam' : 'ia'} e ${r.ignorados !== 1 ? 'foram ignorados' : 'foi ignorado'}`, { tone: 'neutral' });
    }
    // Vínculo cruzado (a predecessora já depende da sucessora, direto ou por cadeia) é recusado, como no Project.
    if (r.ciclos.length) toast(resumoDeCiclos(etapas, r.ciclos), { tone: 'warning', icon: 'alert-triangle' });
    // Nada entrou (tudo recusado): mantém as marcas e os pares montados, para a pessoa corrigir.
    if (r.ciclos.length && r.etapas === etapas) return;
    // Não fecha o modal: fica fácil encadear outro grupo de vínculos na mesma sessão (ex.:
    // IMPERMEABILIZAÇÃO→REVESTIMENTO e, na sequência, PISO→TETO) sem reabrir o modal a cada
    // vez — só limpa a seleção e os pares montados, senão a seleção antiga (de um grupo já
    // vinculado) ficava arrastando pro próximo par e confundia qual tarefa pertencia a qual.
    setPredSelected([]);
    setSuccSelected([]);
    setLinks({});
    setLinkMeta({});
    setEdicoes({});
  };

  // Mesma escala de cor por nível de aninhamento usada na Lista/Gantt/Curva Física pras
  // tarefas-pai (mais forte na raiz, enfraquecendo a cada nível mais fundo).
  const groupTintDoNivel = (nivel) =>
    (nivel || 0) <= 0 ? 'var(--brand-100)' : nivel === 1 ? 'var(--brand-50)' : 'var(--brand-tint)';

  const listaTarefas = (itens, selecionados, toggle, collapsed, setCollapsed) => (
    <div style={{ maxHeight: alturaListas, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
      {itens.filter(e => !ancestraisDe(e).some(aid => collapsed.has(aid))).map(e => {
        if (ehGrupo(e)) {
          const folhas = folhasDaSubarvore(e, itens);
          const marcadas = folhas.filter(f => selecionados.includes(f.id)).length;
          const checked = folhas.length > 0 && marcadas === folhas.length;
          const parcial = marcadas > 0 && marcadas < folhas.length;
          const inerte = folhas.length === 0;
          const recolhido = collapsed.has(e.id);
          return (
            <div key={e.id} style={{ display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--border)',
              background: groupTintDoNivel(e.nivel), opacity: inerte ? 0.6 : 1 }}>
              <button type="button" title={recolhido ? 'Expandir' : 'Recolher'}
                onClick={() => setCollapsed(s => { const n = new Set(s); n.has(e.id) ? n.delete(e.id) : n.add(e.id); return n; })}
                style={{ display: 'flex', padding: '7px 4px 7px 8px', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--brand)' }}>
                <Icon name={recolhido ? 'chevron-right' : 'chevron-down'} size={13} />
              </button>
              <label
                title={inerte ? 'Grupo sem tarefas-folha disponíveis nesta lista'
                  : 'Tarefa-pai: marca ou desmarca todas as folhas listadas (o grupo em si não recebe vínculo)'}
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px 7px 0', flex: 1, minWidth: 0,
                  cursor: inerte ? 'not-allowed' : 'pointer' }}>
                <input type="checkbox" checked={checked} disabled={inerte}
                  ref={el => { if (el) el.indeterminate = parcial; }}
                  onChange={ev => !inerte && toggle(folhas.map(f => f.id), ev.target.checked)} />
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-faint)', minWidth: 28 }}>
                  {rowNumberMap[e.id] ?? e.id}
                </span>
                <span style={{ paddingLeft: (e.nivel || 0) * 12, fontSize: 12.5, fontWeight: 700, color: 'var(--brand)' }}>
                  {e.etapa}
                </span>
              </label>
            </div>
          );
        }
        return (
          <label key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px',
            cursor: 'pointer', borderBottom: '1px solid var(--border)',
            background: selecionados.includes(e.id) ? 'var(--brand-tint)' : 'transparent' }}>
            <input type="checkbox" checked={selecionados.includes(e.id)}
              onChange={ev => toggle(e.id, ev.target.checked)} />
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-faint)', minWidth: 28 }}>
              {rowNumberMap[e.id] ?? e.id}
            </span>
            <span style={{ paddingLeft: (e.nivel || 0) * 12, fontSize: 12.5 }}>{e.etapa}</span>
          </label>
        );
      })}
    </div>
  );

  return (
    <Modal
      title="Vincular tarefas"
      subtitle="Marque as predecessoras e sucessoras, depois escolha o vínculo de cada sucessora"
      size="xl"
      draggable
      resizable
      minimizable
      overlay={false}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Fechar</button>
          {/* Só desfaz as predecessoras escolhidas (e tipo/folga): as tarefas marcadas nas duas listas
              continuam marcadas, para refazer os vínculos sem marcar tudo de novo. */}
          <button className="btn btn-ghost" disabled={qtdAlteracoes === 0 && !Object.keys(linkMeta).length}
            title="Volta todas as predecessoras escolhidas para Nenhuma e desfaz as alterações nos vínculos atuais; as tarefas marcadas continuam marcadas"
            onClick={() => { setLinks({}); setLinkMeta({}); setEdicoes({}); }}>
            Limpar vínculos
          </button>
          <div className="spacer"></div>
          <button className="btn btn-primary" disabled={qtdAlteracoes === 0} onClick={handleConfirm}>
            {qtdEdicoes > 0
              ? `Aplicar ${qtdAlteracoes} alteraç${qtdAlteracoes !== 1 ? 'ões' : 'ão'}`
              : `Criar ${qtdLinks} vínculo${qtdLinks !== 1 ? 's' : ''}`}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: pickersCollapsed ? 12 : 8 }}>
        <button type="button" onClick={() => setPickersCollapsed(v => !v)}
          title={pickersCollapsed ? 'Expandir a seleção de predecessoras/sucessoras' : 'Recolher a seleção pra ver melhor os vínculos a criar'}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 20, cursor: 'pointer', fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)' }}>
          <Icon name={pickersCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
          {pickersCollapsed
            ? `Predecessoras (${predSelected.length}) · Sucessoras (${succSelected.length})`
            : 'Recolher seleção'}
        </button>
      </div>

      {!pickersCollapsed && (
      <div style={{ display: 'flex', gap: 14, marginBottom: 16 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 6 }}>
            Predecessoras ({predSelected.length})
          </div>
          <input className="input" placeholder="Buscar tarefa…" value={buscaPred}
            onChange={e => setBuscaPred(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
          {listaTarefas(predFiltradas, predSelected, togglePred, predCollapsed, setPredCollapsed)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 6 }}>
            Sucessoras ({succSelected.length})
          </div>
          <input className="input" placeholder="Buscar tarefa…" value={buscaSucc}
            onChange={e => setBuscaSucc(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
          {listaTarefas(succFiltradas, succSelected, toggleSucc, succCollapsed, setSuccCollapsed)}
        </div>
      </div>
      )}

      {/* Linha entre as listas e "Vínculos a criar": arrastar para baixo aumenta as listas, para cima
          aumenta a tabela de vínculos; duplo clique volta ao tamanho padrão. */}
      {!pickersCollapsed && (
        <div role="separator" aria-orientation="horizontal"
          title="Arraste para aumentar ou diminuir as listas (duplo clique restaura)"
          onMouseDown={iniciarAjusteListas} onDoubleClick={restaurarAlturaListas}
          style={{ height: 14, margin: '-8px 0 2px', cursor: 'row-resize', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ width: 64, height: 4, borderRadius: 2, background: 'var(--border-strong, #cbd5e1)' }} />
        </div>
      )}

      {succRows.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <div style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em' }}>
              Vínculos a criar
            </div>
            <div style={{ flex: 1 }} />
            <button type="button" className="btn btn-ghost" disabled={!temEscolha} title={dicaEmSequencia}
              onClick={vincularEmSequencia} style={{ padding: '3px 10px', fontSize: 12 }}>
              Vincular em sequência
            </button>
          </div>
          <div style={{ maxHeight: pickersCollapsed ? 460 : ALT_TOTAL_PAINEIS - alturaListas, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '6px 12px' }}>Sucessora</th>
                  <th style={{ textAlign: 'left', padding: '6px 12px' }}>Predecessora</th>
                  <th style={{ textAlign: 'left', padding: '6px 12px' }}>Tipo</th>
                  <th style={{ textAlign: 'left', padding: '6px 12px' }}>Lat.</th>
                  <th style={{ width: 70 }} />
                </tr>
              </thead>
              <tbody>
                {succRows.map(s => {
                  // Vínculos que a tarefa JÁ tem (fora deste modal): viram linhas editáveis logo abaixo
                  // dela, para trocar a predecessora, mudar tipo/folga ou remover antes de decidir se
                  // vale somar mais uma predecessora. Só aparece o vínculo com uma predecessora MARCADA
                  // à esquerda (a tarefa escolhida); os demais da sucessora ficam fora da tela.
                  const existentes = (s.dep || []).map(d => (typeof d === 'string' ? { id: d, tipo: 'TI', lag: 0 } : d));
                  const cabecalho = cabecalhosSucc?.get(s.id);
                  return (
                    <React.Fragment key={s.id}>
                    {cabecalho && (
                      <tr style={{ borderTop: '1px solid var(--border)', background: 'var(--brand-50)' }}>
                        <td colSpan={5} style={{ padding: '6px 12px', fontSize: 11.5, fontWeight: 700, color: 'var(--brand)' }}>
                          {cabecalho.rotulo || 'Sem tarefa pai'}
                          <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}> ({cabecalho.ids.length})</span>
                        </td>
                      </tr>
                    )}
                    <tr style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 12px' }}>
                        {s.etapa}
                      </td>
                      <td style={{ padding: '6px 12px' }}>
                        <select className="input" value={links[s.id] || ''}
                          title="Delete limpa a predecessora desta linha"
                          onChange={ev => setLinks(l => ({ ...l, [s.id]: ev.target.value }))}
                          onKeyDown={ev => aoApertarDelete(ev, () => limparVinculoNovo(s.id))}
                          style={{ width: '100%' }}>
                          <option value="">Nenhuma</option>
                          {/* Nunca lista a própria tarefa — evita vincular uma tarefa a ela mesma
                              quando ela também está marcada do lado das predecessoras. */}
                          {opcoesDePredecessora(predSelected.filter(pid => pid !== s.id))}
                        </select>
                      </td>
                      {/* Tipo/folga só fazem sentido com uma Predecessora escolhida na linha —
                          desabilitados até lá, mesmo padrão "TI/0 por padrão" do Formulário de
                          Tarefa (TaskFormPanel.jsx), só que aqui valendo pro lote inteiro de uma vez. */}
                      <td style={{ padding: '6px 12px' }}>
                        <select className="input" value={linkMeta[s.id]?.tipo || 'TI'} disabled={!links[s.id]}
                          onChange={ev => setLinkMeta(m => ({ ...m, [s.id]: { ...m[s.id], tipo: ev.target.value } }))}
                          style={{ width: 62 }}>
                          {DEP_TIPOS.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: '6px 12px' }}>
                        <input type="number" className="input" value={linkMeta[s.id]?.lag ?? 0} disabled={!links[s.id]}
                          onFocus={ev => ev.target.select()} /* o 0 padrão já vem selecionado: digitar substitui, sem virar "05" */
                          onChange={ev => setLinkMeta(m => ({ ...m, [s.id]: { ...m[s.id], lag: parseInt(ev.target.value, 10) || 0 } }))}
                          style={{ width: 52, textAlign: 'right' }} />
                      </td>
                      <td />
                    </tr>
                    {existentes.filter(d => predSelected.includes(d.id)).map(d => {
                      const ed = edicoes[s.id]?.[d.id] || {};
                      const removido = !!ed.remover;
                      // Predecessora atual + as marcadas à esquerda, sem a própria tarefa e sem as que a
                      // sucessora já tem em OUTRO vínculo (a mesma predecessora não entra duas vezes).
                      const opcoes = [d.id, ...predSelected.filter(pid => pid !== s.id && pid !== d.id && !existentes.some(o => o.id === pid))];
                      return (
                        <tr key={s.id + '|' + d.id} style={{ background: 'var(--surface-muted)', opacity: removido ? 0.55 : 1 }}>
                          <td style={{ padding: '4px 12px 4px 28px', fontSize: 11.5, color: 'var(--text-muted)' }}>↳ vínculo atual</td>
                          <td style={{ padding: '4px 12px' }}>
                            <select className="input" value={ed.predId || d.id} disabled={removido}
                              title="Delete remove este vínculo"
                              onChange={ev => editarVinculo(s.id, d, { predId: ev.target.value })}
                              onKeyDown={ev => aoApertarDelete(ev, () => editarVinculo(s.id, d, { remover: true }))}
                              style={{ width: '100%', textDecoration: removido ? 'line-through' : undefined }}>
                              {opcoesDePredecessora(opcoes)}
                            </select>
                          </td>
                          <td style={{ padding: '4px 12px' }}>
                            <select className="input" value={ed.tipo ?? (d.tipo || 'TI')} disabled={removido}
                              onChange={ev => editarVinculo(s.id, d, { tipo: ev.target.value })}
                              style={{ width: 62 }}>
                              {DEP_TIPOS.map(t => <option key={t} value={t}>{t}</option>)}
                            </select>
                          </td>
                          <td style={{ padding: '4px 12px' }}>
                            <input type="number" className="input" value={ed.lag ?? (d.lag ?? 0)} disabled={removido}
                              onFocus={ev => ev.target.select()}
                              onChange={ev => editarVinculo(s.id, d, { lag: parseInt(ev.target.value, 10) || 0 })}
                              style={{ width: 52, textAlign: 'right' }} />
                          </td>
                          <td style={{ padding: '4px 12px' }}>
                            <button type="button" className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: 12 }}
                              title={removido ? 'Desfazer a remoção deste vínculo' : 'Remover este vínculo'}
                              onClick={() => editarVinculo(s.id, d, { remover: !removido })}>
                              {removido ? 'Desfazer' : '×'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
};

// ─── TarefasLivresModal — revisão das tarefas sem predecessora e sem restrição fora do início ───
// Tarefa livre (sem predecessora e sem restrição) fica no início do projeto, como no Project (ver
// voltarAoInicioDoProjeto). As que ficaram com data própria antes dessa regra, ou chegaram por colar,
// não mudam sozinhas: aqui a pessoa escolhe levar ao início do projeto ou manter a data, que vira a
// restrição "não iniciar antes de". Cada botão é um único commit (um passo de Ctrl+Z).
export const TarefasLivresModal = ({ etapas, onCommit, onClose }) => {
  const toast = useToast();
  const lista = React.useMemo(() => tarefasLivresForaDoInicio(etapas), [etapas]);
  const inicioProjeto = React.useMemo(() => projectStartOffset(etapas), [etapas]);
  const [desmarcadas, setDesmarcadas] = React.useState(() => new Set()); // todas começam marcadas
  const ativas = lista.filter(e => !desmarcadas.has(e.id));
  const nomeDoPai = (e) => etapas.find(x => x.id === e.parentId)?.etapa || '';
  const alternar = (id) => setDesmarcadas(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const marcarTodas = (marcar) => setDesmarcadas(marcar ? new Set() : new Set(lista.map(e => e.id)));
  const nTarefas = (n) => `${n} tarefa${n !== 1 ? 's' : ''}`;

  const aplicar = (acao) => {
    if (!ativas.length) return;
    const ids = new Set(ativas.map(e => e.id));
    const novas = acao === 'inicio'
      ? autoScheduleFromDeps(etapas.map(e => (ids.has(e.id) ? { ...e, inicio: inicioProjeto } : e)))
      : etapas.map(e => (ids.has(e.id) ? { ...e, restricaoTipo: 'snet', restricaoData: offsetToISO(e.inicio) } : e));
    onCommit(novas);
    toast(acao === 'inicio'
      ? `${nTarefas(ids.size)} levada${ids.size !== 1 ? 's' : ''} ao início do projeto`
      : `${nTarefas(ids.size)} com a data mantida (não iniciar antes de)`, { tone: 'success', icon: 'check' });
    if (ids.size === lista.length) onClose();
  };

  return (
    <Modal
      title="Tarefas sem predecessora fora do início do projeto"
      subtitle={`Início do projeto: ${isoToBR(offsetToISO(inicioProjeto))}. Estas tarefas não têm predecessora nem restrição, mas começam depois dele.`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Fechar</button>
          <div className="spacer"></div>
          <button className="btn btn-ghost" disabled={!ativas.length} onClick={() => aplicar('manter')}
            title="Cria a restrição 'não iniciar antes de' na data atual: a tarefa fica onde está">
            Manter a data ({ativas.length})
          </button>
          <button className="btn btn-primary" disabled={!ativas.length} onClick={() => aplicar('inicio')}>
            Levar ao início do projeto ({ativas.length})
          </button>
        </>
      }
    >
      <div style={{ maxHeight: 380, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr>
              <th style={{ width: 32, padding: '6px 12px', textAlign: 'left' }}>
                <input type="checkbox" checked={ativas.length === lista.length && lista.length > 0}
                  onChange={ev => marcarTodas(ev.target.checked)} title="Marcar ou desmarcar todas" />
              </th>
              <th style={{ textAlign: 'left', padding: '6px 12px' }}>ID</th>
              <th style={{ textAlign: 'left', padding: '6px 12px' }}>Tarefa</th>
              <th style={{ textAlign: 'left', padding: '6px 12px' }}>Início atual</th>
            </tr>
          </thead>
          <tbody>
            {lista.map(e => (
              <tr key={e.id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '6px 12px' }}>
                  <input type="checkbox" checked={!desmarcadas.has(e.id)} onChange={() => alternar(e.id)} />
                </td>
                <td style={{ padding: '6px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-faint)' }}>{e.displayId ?? e.id}</td>
                <td style={{ padding: '6px 12px' }}>
                  {e.etapa}
                  {nomeDoPai(e) && <div style={{ fontSize: 10.5, color: 'var(--text-faint)', marginTop: 2 }}>{nomeDoPai(e)}</div>}
                </td>
                <td style={{ padding: '6px 12px', whiteSpace: 'nowrap' }}>{isoToBR(offsetToISO(e.inicio))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
};

// ─── ImportarEAPModal — importa uma EAP pronta de planilha Excel/CSV ──────────
export const ImportarEAPModal = ({ etapas, customCols, onCommit, onClose }) => {
  const toast = useToast();
  const [step,     setStep]     = React.useState(1);
  const [fileName, setFileName] = React.useState('');
  const [parsed,   setParsed]   = React.useState(null); // { nodes, warnings }
  const [busy,     setBusy]     = React.useState(false);
  const fileRef = React.useRef(null);
  // Descarta resultado obsoleto: se o usuário clicar de novo antes do parse anterior
  // terminar (o import('xlsx') dinâmico é lento na 1ª vez da sessão), a Promise mais
  // ANTIGA pode resolver DEPOIS da mais nova e sobrescrever a prévia com o arquivo errado.
  const requestIdRef = React.useRef(0);

  const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  // Separa um codigo de EAP colado no inicio do nome ("1.2.1 Fundacao" ou "1.2.1 - Fundacao").
  // O codigo da planilha serve SO para descobrir a hierarquia: o WBS exibido e sempre
  // gerado pelo sistema (computeAllWBS, a partir do parentId). Sem isso, uma planilha de
  // coluna unica trazia o codigo dentro do nome da tarefa e a hierarquia vinha plana.
  const separarCodigoNome = (texto) => {
    const t = String(texto ?? '').trim();
    // O separador é obrigatório: sem ele, "1.2.1" era quebrado em código "1.2" + nome "1",
    // e uma linha que só tem o código viraria uma tarefa chamada "1".
    const m = t.match(/^(\d+(?:\.\d+)*)(?:\s*[-–—:]\s*|[).]?\s+)(.+)$/);
    if (!m) return { code: '', name: t };
    return { code: m[1], name: m[2].trim() };
  };

  // Converte a matriz (linhas x colunas) da planilha em nós de EAP com parentId.
  const parseRows = (matrix) => {
    const rows = (matrix || []).filter(r => Array.isArray(r) && r.some(c => String(c ?? '').trim() !== ''));
    if (!rows.length) return { nodes: [], warnings: ['A planilha está vazia.'] };

    // Detecta cabeçalho por palavras-chave
    let codeIdx = -1, levelIdx = -1, nameIdx = -1, durIdx = -1;
    const head = rows[0].map(norm);
    const findIdx = (re) => head.findIndex(h => re.test(h));
    codeIdx  = findIdx(/^(eap|wbs|codigo|cod|item)$/);
    levelIdx = findIdx(/^(nivel|level)$/);
    nameIdx  = findIdx(/(nome|tarefa|descri|atividade|etapa|servico)/);
    durIdx   = findIdx(/(dura|dias|prazo)/);
    const hasHeader = nameIdx >= 0 || codeIdx >= 0 || levelIdx >= 0 || durIdx >= 0;
    const dataRows = hasHeader ? rows.slice(1) : rows;

    // Sem cabeçalho reconhecível: adivinha pelo formato da 1ª linha de dados
    if (!hasHeader) {
      const c0 = String((dataRows[0] || [])[0] ?? '').trim();
      if (/^\d+(\.\d+)*$/.test(c0)) { codeIdx = 0; nameIdx = 1; durIdx = 2; }
      else { nameIdx = 0; durIdx = 1; }
    }
    if (nameIdx < 0) nameIdx = codeIdx >= 0 ? codeIdx + 1 : 0;

    const warnings = [];
    const items = [];
    dataRows.forEach(r => {
      const bruto = String(r[nameIdx] ?? '').trim();
      if (!bruto) return;
      const codigoNaColuna = codeIdx >= 0 ? String(r[codeIdx] ?? '').trim() : '';
      // Sem coluna de código própria, tenta extrair do começo do nome.
      const sep  = codigoNaColuna ? { code: codigoNaColuna, name: bruto } : separarCodigoNome(bruto);
      const name = sep.name;
      if (!name) return;
      const code   = sep.code;
      const level  = levelIdx >= 0 ? parseInt(r[levelIdx], 10) : null;
      const durRaw = durIdx   >= 0 ? parseFloat(String(r[durIdx] ?? '').replace(',', '.')) : NaN;
      const dur    = Number.isFinite(durRaw) && durRaw > 0 ? Math.round(durRaw) : null;
      items.push({ code, level, name, dur });
    });
    if (!items.length) return { nodes: [], warnings: ['Nenhuma tarefa encontrada. Verifique a coluna de nomes.'] };

    // Cunha ids únicos (base crescente inclui as etapas atuais + as já criadas)
    let base = etapas.slice();
    items.forEach(it => {
      it.id = nextEtapaId(base);
      it.displayId = nextDisplayId(base);
      base = [...base, { id: it.id, displayId: it.displayId }];
    });

    // Resolve parentId: por código EAP (1, 1.1, 1.1.2) ou por coluna de nível
    const useCode = items.some(it => /\d+\.\d+/.test(it.code)) || (codeIdx >= 0 && items.every(it => it.code));
    const codeMap = {};
    const stack = [];
    items.forEach(it => {
      let parentId = null;
      if (useCode && it.code) {
        const parts = it.code.split('.').filter(Boolean);
        const parentCode = parts.slice(0, -1).join('.');
        parentId = parentCode ? (codeMap[parentCode] ?? null) : null;
        codeMap[it.code] = it.id;
      } else if (it.level != null && !Number.isNaN(it.level)) {
        while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
        parentId = stack.length ? stack[stack.length - 1].id : null;
        stack.push({ level: it.level, id: it.id });
      }
      it.parentId = parentId;
    });

    // Distribui datas em cascata só nas folhas (grupos têm datas calculadas depois)
    const childCount = {};
    items.forEach(it => { if (it.parentId) childCount[it.parentId] = (childCount[it.parentId] || 0) + 1; });
    // Início do projeto (como as tarefas novas); sem tarefas ainda, hoje. A planilha não traz datas e
    // tarefa sem predecessora nem restrição ficaria no início do projeto de qualquer jeito.
    const cursor = etapas.length ? projectStartOffset(etapas) : todayOffset();
    const nodes = items.map(it => {
      const isLeaf = !childCount[it.id];
      const dur    = isLeaf ? (it.dur || 1) : 1;
      const inicio = isLeaf ? cursor : 0;
      return { ...it, isLeaf, dur, inicio };
    });
    if (!useCode && levelIdx < 0) warnings.push('Sem coluna EAP ou Nível: todas as tarefas entraram no mesmo nível. Use recuo depois se precisar.');
    return { nodes, warnings };
  };

  const handleFile = async (file) => {
    if (!file) return;
    const myId = ++requestIdRef.current;
    setBusy(true);
    setFileName(file.name);
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb  = XLSX.read(buf, { type: 'array' });
      const ws  = wb.Sheets[wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' });
      if (myId !== requestIdRef.current) return; // uma seleção mais nova já está em voo — descarta esta
      setParsed(parseRows(matrix));
      setStep(2);
    } catch {
      if (myId !== requestIdRef.current) return;
      toast('Não foi possível ler o arquivo. Verifique se é um Excel/CSV válido.', { tone: 'danger', icon: 'alert' });
    } finally {
      if (myId === requestIdRef.current) setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleConfirm = () => {
    const nodes = parsed?.nodes || [];
    if (!nodes.length) return;
    const novos = nodes.map(n => ({
      id: n.id, displayId: n.displayId, etapa: n.name,
      nivel: 0, parentId: n.parentId, isGroup: false, collapsed: false,
      inicio: n.inicio, dur: n.dur, avanco: 0, status: 'upcoming',
      dep: [], milestone: false, responsavel: '',
      custo: 0, custoRealizado: 0, showInDist: false,
      restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
      customCols: emptyCustomCols(customCols),
    }));
    let novas = recomputeHierarchy([...etapas, ...novos]);
    novas = updateParentBounds(novas);
    onCommit(novas);
    toast(`EAP importada: ${nodes.length} tarefa${nodes.length !== 1 ? 's' : ''} adicionada${nodes.length !== 1 ? 's' : ''}.`, { tone: 'success', icon: 'check' });
    onClose();
  };

  const nodes = parsed?.nodes || [];
  const depthOf = (id) => { let d = 0, cur = nodes.find(n => n.id === id); while (cur && cur.parentId) { d++; cur = nodes.find(n => n.id === cur.parentId); } return d; };
  const isGroupNode = (id) => nodes.some(n => n.parentId === id);

  return (
    <Modal
      title="Importar EAP de planilha"
      subtitle={step === 1 ? 'Passo 1 de 2 — Escolher arquivo' : 'Passo 2 de 2 — Conferir e importar'}
      size="lg"
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <button className="btn btn-ghost" onClick={step === 1 ? onClose : () => { setStep(1); setParsed(null); }}>
            {step === 1 ? 'Cancelar' : 'Voltar'}
          </button>
          {step === 2 && (
            <button className="btn btn-primary" disabled={!nodes.length} onClick={handleConfirm}>
              Importar {nodes.length} tarefa{nodes.length !== 1 ? 's' : ''}
            </button>
          )}
        </>
      }
    >
      {step === 1 && (
        <div>
          <p style={{ marginBottom: 14, fontSize: 13, color: 'var(--text-muted)' }}>
            Selecione um arquivo Excel (.xlsx/.xls) ou CSV. A hierarquia vem do código EAP
            (<strong>1</strong>, <strong>1.1</strong>, <strong>1.1.2</strong>) ou de uma coluna <strong>Nível</strong>.
            Colunas reconhecidas: <strong>EAP</strong>, <strong>Nome</strong>, <strong>Duração</strong> (opcional).
          </p>
          <div
            onClick={busy ? undefined : () => fileRef.current?.click()}
            style={{
              border: '2px dashed var(--border)', borderRadius: 10, padding: '32px 16px',
              textAlign: 'center', cursor: busy ? 'default' : 'pointer', background: 'var(--surface-muted)',
              opacity: busy ? 0.6 : 1, pointerEvents: busy ? 'none' : 'auto',
            }}
          >
            <Icon name="upload" size={26} />
            <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600 }}>
              {busy ? 'Lendo arquivo...' : 'Clique para escolher a planilha'}
            </div>
            <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text-faint)' }}>.xlsx, .xls ou .csv</div>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            disabled={busy}
            style={{ display: 'none' }}
            onChange={e => handleFile(e.target.files?.[0])}
          />
        </div>
      )}

      {step === 2 && (
        <div>
          {parsed?.warnings?.map((w, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, fontSize: 12.5, color: 'var(--warning, #a15c00)' }}>
              <Icon name="alert-triangle" size={14} /> {w}
            </div>
          ))}
          {!nodes.length ? (
            <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              Nenhuma tarefa foi reconhecida no arquivo <strong>{fileName}</strong>.
            </p>
          ) : (
            <>
              <p style={{ marginBottom: 12, fontSize: 13, color: 'var(--text-muted)' }}>
                <strong>{fileName}</strong> — {nodes.length} tarefa{nodes.length !== 1 ? 's' : ''} pronta{nodes.length !== 1 ? 's' : ''} para adicionar ao fim do cronograma.
              </p>
              <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                {nodes.map(n => (
                  <div key={n.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '6px 14px', borderBottom: '1px solid var(--border)',
                  }}>
                    <span style={{
                      paddingLeft: depthOf(n.id) * 18, fontSize: 13, flex: 1,
                      fontWeight: isGroupNode(n.id) ? 600 : 400,
                    }}>{n.name}</span>
                    {!isGroupNode(n.id) && (
                      <span style={{ fontSize: 11.5, color: 'var(--text-faint)', fontVariantNumeric: 'tabular-nums' }}>
                        {n.dur} dia{n.dur !== 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
};

// ─── Modal: Salvar Linha de Base ─────────────────────────────────────────────
export const CriarLinhaModal = ({ baselines, totalEtapas, nomesUsados = [], onClose, onCreate, onUpdate }) => {
  const toast = useToast();
  const temExistentes = baselines.length > 0;
  const [modo,     setModo]     = React.useState('nova');  // 'nova' | 'sobrescrever'
  const [nome,     setNome]     = React.useState(`Linha de Base ${baselines.length + 1}`);
  const [targetId, setTargetId] = React.useState(temExistentes ? baselines[0].id : '');

  const targetBL = baselines.find(b => b.id === targetId);
  const labelBtn = modo === 'nova' ? 'Criar' : 'Sobrescrever';
  const nomeDup  = modo === 'nova' && !!nome.trim() && nomesUsados.includes(nome.trim().toLowerCase());
  const disabled = modo === 'nova' ? !nome.trim() : !targetId;

  const handleConfirm = () => {
    if (modo === 'nova' && nome.trim()) {
      if (nomeDup) { toast('Já existe uma linha de base ou reprogramação com esse nome.', { tone: 'danger' }); return; }
      onCreate(nome.trim()); onClose();
    }
    else if (modo === 'sobrescrever' && targetId) { onUpdate(targetId, targetBL?.nome || nome.trim()); onClose(); }
  };

  const radioSt = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13,
    cursor: 'pointer', padding: '8px 12px', borderRadius: 6,
    border: '1px solid var(--border)', marginBottom: 6 };

  return (
    <Modal title="Salvar Linha de Base" size="sm" draggable overlay={false} onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={disabled} onClick={handleConfirm}>
            <Icon name="check" size={14} />{labelBtn}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {/* Modo: nova ou sobrescrever */}
        {temExistentes && (
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)', display: 'block', marginBottom: 8 }}>
              Ação
            </label>
            <label style={{ ...radioSt, background: modo === 'nova' ? 'var(--brand-tint, #eef4fb)' : undefined }}>
              <input type="radio" name="bl-modo" value="nova" checked={modo === 'nova'}
                onChange={() => setModo('nova')} style={{ accentColor: 'var(--brand)' }} />
              Criar nova linha de base
            </label>
            <label style={{ ...radioSt, background: modo === 'sobrescrever' ? 'var(--brand-tint, #eef4fb)' : undefined }}>
              <input type="radio" name="bl-modo" value="sobrescrever" checked={modo === 'sobrescrever'}
                onChange={() => setModo('sobrescrever')} style={{ accentColor: 'var(--brand)' }} />
              Sobrescrever linha existente
            </label>
          </div>
        )}

        {/* Nova: campo de nome */}
        {modo === 'nova' && (
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)', display: 'block', marginBottom: 6 }}>
              Nome
            </label>
            <input className="input" value={nome} autoFocus
              onChange={e => setNome(e.target.value)}
              placeholder="Ex: Planejamento Inicial"
              style={{ width: '100%' }}
            />
            {nomeDup && (
              <p style={{ fontSize: 12, color: 'var(--danger, #dc2626)', margin: '6px 0 0' }}>
                Já existe uma linha de base ou reprogramação com esse nome.
              </p>
            )}
          </div>
        )}

        {/* Sobrescrever: select */}
        {modo === 'sobrescrever' && (
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)', display: 'block', marginBottom: 6 }}>
              Linha de base a sobrescrever
            </label>
            <select className="input" value={targetId} onChange={e => setTargetId(e.target.value)}
              style={{ width: '100%' }}>
              {baselines.map(b => (
                <option key={b.id} value={b.id}>{b.nome} — {b.criadaEm}</option>
              ))}
            </select>
            <p style={{ fontSize: 12, color: '#b45309', margin: '8px 0 0' }}>
              O conteúdo atual substituirá os dados salvos. Esta ação não pode ser desfeita.
            </p>
          </div>
        )}

        <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
          O estado atual do cronograma ({totalEtapas} etapas) será salvo na linha de base selecionada.
        </p>
      </div>
    </Modal>
  );
};

// ─── Modal: Gerenciar Linhas de Base ─────────────────────────────────────────
export const GerenciarLinhasModal = ({ baselines, blVisivelId, onSelect, onDuplicar, onExcluir, onClose }) => {
  const [confirmId, setConfirmId] = React.useState(null); // id aguardando 2ª confirmação

  return (
    <Modal title="Gerenciar Linhas de Base" subtitle={`${baselines.length} linha${baselines.length !== 1 ? 's' : ''} de base`} size="xl" draggable resizable overlay={false} onClose={onClose}
      footer={<button className="btn btn-ghost" onClick={onClose}>Fechar</button>}
    >
      {baselines.length === 0
        ? <p style={{ fontSize: 13.5, color: 'var(--text-muted)', padding: '24px 0', textAlign: 'center' }}>
            Nenhuma linha de base cadastrada. Clique em "Criar Linha de Base" para começar.
          </p>
        : (
          <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Criada em</th>
                <th className="right">Etapas</th>
                <th style={{ textAlign: 'center' }}>Visível</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {baselines.map(b => (
                <tr key={b.id}>
                  <td className="strong">{b.nome}</td>
                  <td className="mono text-muted">{isoToBR(b.criadaEm)}</td>
                  <td className="right num">{b.etapas.length}</td>
                  <td style={{ textAlign: 'center' }}>
                    <input type="radio" name="bl-visivel"
                      checked={blVisivelId === b.id}
                      onChange={() => onSelect(blVisivelId === b.id ? null : b.id)}
                      style={{ cursor: 'pointer' }}
                    />
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => { onDuplicar(b.id); setConfirmId(null); }}>Duplicar</button>

                      {confirmId === b.id ? (
                        /* — 2ª confirmação — */
                        <>
                          <span style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            Excluir definitivamente?
                          </span>
                          <button className="btn btn-sm"
                            style={{ background: 'var(--danger)', color: 'white', fontWeight: 700 }}
                            onClick={() => { onExcluir(b.id); setConfirmId(null); }}>
                            Sim, excluir
                          </button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setConfirmId(null)}>
                            Cancelar
                          </button>
                        </>
                      ) : (
                        /* — 1ª confirmação — */
                        <button className="btn btn-sm" style={{ color: 'var(--danger)' }}
                          onClick={() => setConfirmId(b.id)}>
                          Excluir
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )
      }
    </Modal>
  );
};

// ─── Modal: Feriados / dias não trabalhados ──────────────────────────────────
export const FeriadosModal = ({ cfg, onChange, onClose }) => {
  const toast = useToast();
  const [data, setData] = React.useState('');
  const [descricao, setDescricao] = React.useState('');
  const dias = cfg.dias || [];
  const add = () => {
    if (!data) return;
    if (!descricao.trim()) { toast('Informe a descrição do feriado', { tone: 'error', icon: 'alert' }); return; }
    if (dias.some(d => d.data === data)) { toast('Essa data já está cadastrada', { tone: 'error', icon: 'alert' }); return; }
    const next = { ...cfg, dias: [...dias, { data, descricao: descricao.trim() }].sort((a, b) => a.data.localeCompare(b.data)) };
    onChange(next); setData(''); setDescricao('');
  };
  const remove = (d) => onChange({ ...cfg, dias: dias.filter(x => x.data !== d) });
  const [confirmDel, setConfirmDel] = React.useState(null); // data aguardando 2ª confirmação
  const [editKey, setEditKey]   = React.useState(null); // data original em edição
  const [editDate, setEditDate] = React.useState('');
  const [editDesc, setEditDesc] = React.useState('');
  const startEdit = (d) => { setEditKey(d.data); setEditDate(d.data); setEditDesc(d.descricao || ''); };
  const saveEdit = () => {
    if (!editDate) return;
    if (!editDesc.trim()) { toast('Informe a descrição do feriado', { tone: 'error', icon: 'alert' }); return; }
    if (editDate !== editKey && dias.some(x => x.data === editDate)) { toast('Essa data já está cadastrada', { tone: 'error', icon: 'alert' }); return; }
    const next = { ...cfg, dias: dias.map(x => x.data === editKey ? { data: editDate, descricao: editDesc.trim() } : x).sort((a, b) => a.data.localeCompare(b.data)) };
    onChange(next); setEditKey(null);
  };
  return (
    <Modal
      title="Feriados / dias não trabalhados"
      subtitle="Domingos e feriados não são trabalhados; o sábado é configurável."
      onClose={onClose} size="md" draggable resizable overlay={false}
      footer={<button className="btn btn-primary" onClick={onClose}>Concluir</button>}
    >
      <div className="stack" style={{ gap: 14 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="field">
            <label>Data</label>
            <input type="date" className="input" value={data} onChange={e => setData(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
          </div>
          <div className="field" style={{ flex: 1, minWidth: 180 }}>
            <label>Descrição</label>
            <input className="input" placeholder="Ex.: Natal, Independência…" value={descricao} onChange={e => setDescricao(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
          </div>
          <button className="btn btn-primary" onClick={add} disabled={!data || !descricao.trim()}><Icon name="plus" size={14} />Adicionar</button>
        </div>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={!!cfg.sabadoUtil} onChange={() => onChange({ ...cfg, sabadoUtil: !cfg.sabadoUtil })} />
          Trabalhar aos sábados (sábado conta como dia útil)
        </label>

        {dias.length === 0 ? (
          <div className="text-muted" style={{ textAlign: 'center', padding: '16px 0', fontSize: 13 }}>Nenhum feriado cadastrado.</div>
        ) : (
          <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
            <table className="tbl">
              <thead><tr><th style={{ width: 120 }}>Data</th><th>Descrição</th><th></th></tr></thead>
              <tbody>
                {dias.map(d => (
                  editKey === d.data ? (
                    <tr key={d.data}>
                      <td>
                        <input type="date" className="input" value={editDate} style={{ height: 30 }}
                          onChange={e => setEditDate(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditKey(null); }} />
                      </td>
                      <td>
                        <input className="input" value={editDesc} style={{ height: 30 }} autoFocus
                          onChange={e => setEditDesc(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditKey(null); }} />
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button className="btn btn-sm btn-primary" onClick={saveEdit} disabled={!editDate || !editDesc.trim()}>Salvar</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setEditKey(null)}>Cancelar</button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={d.data}>
                      <td className="mono">{isoToBR(d.data)}</td>
                      <td>{d.descricao || <span className="text-muted">—</span>}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {confirmDel === d.data ? (
                          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                            <span style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                              Excluir definitivamente?
                            </span>
                            <button className="btn btn-sm"
                              style={{ background: 'var(--danger)', color: 'white', fontWeight: 700 }}
                              onClick={() => { remove(d.data); setConfirmDel(null); }}>
                              Sim, excluir
                            </button>
                            <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDel(null)}>Cancelar</button>
                          </span>
                        ) : (
                          <span style={{ display: 'inline-flex', gap: 6 }}>
                            <button className="btn btn-sm btn-ghost" onClick={() => startEdit(d)}>Editar</button>
                            <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirmDel(d.data)}>Excluir</button>
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
};

// ─── Modal: Salvar Reprogramação ─────────────────────────────────────────────
export const CriarReprogramacaoModal = ({ totalEtapas, nomesUsados = [], months = [], reprogramacoes = [], obraId, onClose, onCreate }) => {
  const toast = useToast();
  // Sugere o mês real de hoje só se a obra realmente o tiver no cronograma; senão o
  // último mês do cronograma — mesma regra que a Medição Mensal usa pra abrir o mês
  // (ver mesAtualOuUltimo, scheduleEngine.js), pra não sugerir um mês que a obra nem tem.
  const mesSugeridoKey = mesAtualOuUltimo(months);

  // Reprogramação representa "o cronograma logo depois de fechar/aprovar o mês" — criar
  // pra um mês cuja Medição ainda não foi aprovada deixaria o retrato desalinhado do que
  // vai ser realmente congelado. Mesma checagem que a Medição já faz pra liberar o mês
  // seguinte (anteriorNaoAprovada, MedicaoMensal.jsx), só que aqui, pra travar o "Criar".
  // Sem `itens` no select (mesmo endpoint que MedicaoMensal.jsx já usa pro cabeçalho de
  // cada mês) — não precisa do JSONB pesado só pra saber o status.
  const [statusPorMes, setStatusPorMes] = React.useState({});
  React.useEffect(() => {
    let vivo = true;
    medicaoMensalService.listarMeses(obraId).then(({ data }) => {
      if (vivo) setStatusPorMes(Object.fromEntries(data.map(m => [m.mes_referencia, m.status])));
    });
    return () => { vivo = false; };
  }, [obraId]);

  const mesesCobertos = React.useMemo(() => mesesComReprogramacao(reprogramacoes), [reprogramacoes]);
  const mesesPendentes = React.useMemo(
    () => months.filter(m => !mesesCobertos.has(m.key)),
    [months, mesesCobertos]
  );
  // Só os meses com Medição já aprovada podem de fato virar reprogramação — mesesPendentes
  // continua mostrando TODOS os meses sem reprogramação (pra não esconder o que falta),
  // mas só os liberados entram como opção no seletor de mês custom, abaixo.
  const mesesLiberados = React.useMemo(
    () => mesesPendentes.filter(m => statusPorMes[m.key] === 'aprovada'),
    [mesesPendentes, statusPorMes]
  );
  // Mensagem de por que "Criar" está desabilitado pra um mês — mesmo padrão de 3 casos já
  // usado em anteriorNaoAprovada (MedicaoMensal.jsx): sem medição nenhuma, só rascunho, ou
  // fechada mas ainda não aprovada.
  const motivoBloqueio = (key) => {
    const st = statusPorMes[key];
    if (st === 'aprovada') return null;
    if (st === 'fechada')  return 'Aprove a medição deste mês antes de criar a reprogramação';
    if (st === 'rascunho') return 'Feche e aprove a medição deste mês antes de criar a reprogramação';
    return 'Abra, feche e aprove a medição deste mês antes de criar a reprogramação';
  };
  // Mesmo salvando com nome personalizado, a reprogramação precisa ficar amarrada a um
  // mês do cronograma — e só a um LIBERADO (aprovado), senão o seletor abre mostrando um
  // mês que já saiu da lista de liberados logo acima (confuso: parece que o mês "sumiu"
  // sozinho). Prefere o mês sugerido se ele estiver liberado; senão o primeiro liberado;
  // sem nenhum liberado, fica vazio (reprogramação avulsa, sem mês atrelado).
  const mesCustomPadrao = mesesLiberados.some(m => m.key === mesSugeridoKey)
    ? mesSugeridoKey
    : (mesesLiberados[0]?.key || '');
  const [mesCustom, setMesCustom] = React.useState(mesCustomPadrao);
  // Se o mês escolhido aqui sair da lista de liberados (ex.: acabou de ser usado pelo
  // botão "Criar" da lista acima, com o modal ainda aberto), troca sozinho pro próximo
  // liberado — o seletor só pode oferecer mês aprovado e ainda sem reprogramação. Sem
  // nenhum liberado, volta pra vazio (reprogramação sem mês). Reaproveita trocarMesCustom
  // pra também re-sugerir o nome (mesma regra: só se não foi editado à mão).
  React.useEffect(() => {
    if (mesesLiberados.length && !mesesLiberados.some(m => m.key === mesCustom)) {
      trocarMesCustom(mesesLiberados[0].key);
    } else if (!mesesLiberados.length && mesCustom) {
      trocarMesCustom('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mesesLiberados, mesCustom]);
  // Nome sugerido pra um mês: se já existe uma reprogramação/linha de base com esse nome
  // (ex.: já salvou uma "Reprogramação 09/2026" antes, no mesmo mês), sugere direto um
  // nome livre — sem isso o campo abria/trocava para um nome já usado, disparando o
  // aviso de duplicidade na hora. Mesma função tanto pro nome inicial quanto pro botão
  // "Criar" de cada mês da lista. `key` vazio (nenhum mês liberado ainda, mesCustomPadrao
  // cai em '') vira nome genérico, sem "undefined/" no meio.
  const nomeParaMes = (key) => {
    if (!key) return nomesUsados.includes('reprogramação') ? `Reprogramação (${Date.now()})` : 'Reprogramação';
    const [y, m] = key.split('-');
    const base = `Reprogramação ${m}/${y}`;
    if (!nomesUsados.includes(base.toLowerCase())) return base;
    let i = 2;
    while (nomesUsados.includes(`${base} (${i})`.toLowerCase())) i++;
    return `${base} (${i})`;
  };
  const [nome, setNome] = React.useState(() => nomeParaMes(mesCustomPadrao));
  const nomeDup = !!nome.trim() && nomesUsados.includes(nome.trim().toLowerCase());
  // Nome personalizado começa recolhido — a lista de meses pendentes é o caminho
  // principal (um clique por mês); isso fica escondido até quem precisar clicar pra abrir.
  const [nomeAberto, setNomeAberto] = React.useState(false);
  // Troca de mês no seletor abaixo: só re-sugere o nome se o campo ainda estiver com a
  // sugestão automática do mês anterior — se o usuário já digitou algo próprio, mantém
  // (não atropela o que ele escreveu).
  const trocarMesCustom = (novoMes) => {
    setNome(prev => (prev === nomeParaMes(mesCustom) ? nomeParaMes(novoMes) : prev));
    setMesCustom(novoMes);
  };
  // Cria direto (sem passar pelo campo Nome) e fecha o modal.
  const criarParaMes = (key) => { onCreate(nomeParaMes(key), key); onClose(); };

  const handleConfirm = () => {
    if (!nome.trim()) return;
    if (nomeDup) { toast('Já existe uma linha de base ou reprogramação com esse nome.', { tone: 'danger' }); return; }
    onCreate(nome.trim(), mesCustom || undefined); onClose();
  };

  return (
    <Modal title="Salvar Reprogramação" size="sm" draggable resizable overlay={false} onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Fechar</button>
          {nomeAberto && (
            <button className="btn btn-primary" disabled={!nome.trim()} onClick={handleConfirm}>
              <Icon name="check" size={14} />Salvar com esse nome
            </button>
          )}
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {months.length > 0 && (
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)', display: 'block', marginBottom: 6 }}>
              Meses do cronograma sem reprogramação
            </label>
            {mesesPendentes.length === 0 ? (
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
                Todos os meses do cronograma já têm uma reprogramação salva.
              </p>
            ) : (
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, maxHeight: 180, overflowY: 'auto' }}>
                {mesesPendentes.map(m => {
                  const bloqueio = motivoBloqueio(m.key);
                  return (
                    <div key={m.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderBottom: '1px solid var(--border-subtle)' }}>
                      <span style={{ fontSize: 12 }} title={bloqueio || undefined}>
                        {m.label}
                        {bloqueio && <Icon name="lock" size={10} style={{ marginLeft: 4, color: 'var(--text-faint)', verticalAlign: 'middle' }} />}
                      </span>
                      <button className="btn btn-primary" onClick={() => criarParaMes(m.key)}
                        disabled={!!bloqueio} title={bloqueio || undefined}
                        style={{ height: 22, padding: '0 8px', fontSize: 11, gap: 4 }}>
                        <Icon name="check" size={10} />Criar
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div>
          <button type="button" onClick={() => setNomeAberto(v => !v)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
            <Icon name={nomeAberto ? 'chevron-down' : 'chevron-right'} size={14} style={{ color: 'var(--text-muted)' }} />
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)' }}>Ou com um nome personalizado</span>
          </button>
          {nomeAberto && (
            <div style={{ marginTop: 8 }}>
              <input className="input" value={nome} autoFocus
                onChange={e => setNome(e.target.value)}
                placeholder="Ex: Reprogramação 07/2026"
                style={{ width: '100%', marginBottom: 8 }}
              />
              {mesesLiberados.length > 0 ? (
                <>
                  <label style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                    Mês do cronograma que essa reprogramação representa
                  </label>
                  {/* Só meses sem reprogramação E com Medição já aprovada — assim que este é
                     usado, some daqui e da lista acima junto (as duas vêm de mesesPendentes,
                     esta filtrada por mesesLiberados). Sem nenhum liberado, fica sem seletor:
                     ainda dá pra salvar, só que como reprogramação avulsa, sem mês atrelado. */}
                  <select className="input" value={mesCustom} onChange={e => trocarMesCustom(e.target.value)} style={{ width: '100%' }}>
                    {mesesLiberados.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                </>
              ) : mesesPendentes.length > 0 && (
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: 0 }}>
                  Nenhum mês liberado ainda (precisa da Medição Mensal aprovada) — esta
                  reprogramação vai ficar avulsa, sem mês atrelado.
                </p>
              )}
              {nomeDup && (
                <p style={{ fontSize: 12, color: 'var(--danger, #dc2626)', margin: '6px 0 0' }}>
                  Já existe uma linha de base ou reprogramação com esse nome.
                </p>
              )}
            </div>
          )}
        </div>
        <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
          Salva uma cópia do cronograma atual ({totalEtapas} etapas), como ele está agora, para você
          comparar depois na Curva Física — use antes de reprogramar.
        </p>
      </div>
    </Modal>
  );
};

// ─── Modal: Gerenciar Reprogramações ─────────────────────────────────────────
export const GerenciarReprogramacoesModal = ({ reprogramacoes, repVisivelId, onSelect, onExcluir, onClose }) => {
  const [confirmId, setConfirmId] = React.useState(null); // id aguardando 2ª confirmação

  return (
    <Modal title="Gerenciar Reprogramações" subtitle={`${reprogramacoes.length} reprogramação${reprogramacoes.length !== 1 ? 'ões' : ''} salva${reprogramacoes.length !== 1 ? 's' : ''}`} size="xl" draggable resizable overlay={false} onClose={onClose}
      footer={<button className="btn btn-ghost" onClick={onClose}>Fechar</button>}
    >
      {reprogramacoes.length === 0
        ? <p style={{ fontSize: 13.5, color: 'var(--text-muted)', padding: '24px 0', textAlign: 'center' }}>
            Nenhuma reprogramação salva. Clique em "Salvar Reprogramação" para começar.
          </p>
        : (
          <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Criada em</th>
                <th className="right">Etapas</th>
                <th style={{ textAlign: 'center' }}>Comparando</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {reprogramacoes.map(r => (
                <tr key={r.id}>
                  <td className="strong">{r.nome}</td>
                  <td className="mono text-muted">{isoToBR(r.criadaEm)}</td>
                  <td className="right num">{r.etapas.length}</td>
                  <td style={{ textAlign: 'center' }}>
                    <input type="radio" name="rep-visivel"
                      checked={repVisivelId === r.id}
                      onChange={() => onSelect(repVisivelId === r.id ? null : r.id)}
                      style={{ cursor: 'pointer' }}
                    />
                  </td>
                  <td>
                    {confirmId === r.id ? (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          Excluir definitivamente?
                        </span>
                        <button className="btn btn-sm"
                          style={{ background: 'var(--danger)', color: 'white', fontWeight: 700 }}
                          onClick={() => { onExcluir(r.id); setConfirmId(null); }}>
                          Sim, excluir
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setConfirmId(null)}>
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <button className="btn btn-sm" style={{ color: 'var(--danger)' }}
                        onClick={() => setConfirmId(r.id)}>
                        Excluir
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )
      }
    </Modal>
  );
};
