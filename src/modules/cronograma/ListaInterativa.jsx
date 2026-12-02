// ListaInterativa — grade/tabela editável (EAP) do Cronograma. Extraído de
// Cronograma.jsx (movimento verbatim). Recebe etapas/callbacks via props.

import React from 'react';
import { flushSync } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { passoDeRolagem } from './listaAutoScroll';
import { logger } from '../../services/logger';
import { formatNum } from '../../utils/formatters';

// Alvo de mousedown que já é um campo de edição aberto. A grade rouba foco e chama
// preventDefault em vários handlers; dentro de um input isso impede posicionar o cursor
// e destacar um trecho com o mouse.
const ehCampoDeEdicao = (el) =>
  !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
import { Icon } from '../../components/Icons';
import { Modal, useToast } from '../../components/Modals';
import { offsetToDate, offsetToISO, isoToBR, projectStartOffset, workEnd, taskEnd, taskEndDisplay, dateToOffset, dateToExcelSerial } from './cronogramaDateUtils';
import {
  fmtBRL, indentTasks, outdentTasks,
  effStatus, getVisibleEtapas, nextEtapaId, nextDisplayId, emptyCustomCols,
  createGroup, autoScheduleFromDeps, formatDepList, parseDep,
  moveTaskBlock, RESCHEDULE_FIELDS, applyFieldToEtapa, commitFieldChange, etapaMudouParaAgendamento, tarefasLivresForaDoInicio,
  reprogramarRestante, computeSuccessors, computeIdMap, computeRowNumberMap, filtrarComAncestrais,
  destinoNaSubarvoreDoRecorte,
  criaCiclo, depsRecusadosPorCiclo, resumoDeCiclos, grafoDeAntecessoras, converterGrupoEmTarefa,
} from './scheduleEngine';
import { computeAutofillSeries } from './autofillSeries';
import { AddColModal, RowHeightModal, PavimentosModal, ImportarEAPModal, VincularTarefasModal, TarefasLivresModal, ExcluirTarefasModal } from './cronogramaModais';
import { TaskFormPanel } from './TaskFormPanel';
import { OrtografiaModal } from './OrtografiaModal';
import { substituirTokens } from './spellcheckPure';
import { LIMITE_RESULTADOS, ancestraisRecolhidos, buscarNaLista, proximoPassoFoco } from './localizarPure';
import {
  EditableCell, ColorMenu, LISTA_COL_DEFS, LISTA_BAND_LABELS, LISTA_DEFAULT_ORDER,
  LISTA_FROZEN, GUTTER_W, ROW_DRAG_COLS, VIRT_MIN,
  ColumnHeaderFilterMenu, resolveColType, teclaNativaNoCampo, FILTER_BLANK_KEY, passaFiltroColuna,
  buildTaskFilterPredicate, FILTRO_PRESETS, TaskMultiSelectFilter, ConflitosPopover,
  XLSX_HEADER_STYLE, XLSX_GROUP_ROW_STYLE, XLSX_TOTAL_ROW_STYLE, XLSX_TITLE_STYLE,
  XLSX_SUBTITLE_STYLE, aplicarEstiloLinha,
} from './cronogramaShared';
import { classificarConflitos } from './conflitosOkPure';
import { usePosicaoDaTela } from './usePosicaoDaTela';
import { alvoDistribuicao } from './distribuicaoAlvoPure';
import { celulasAlvoFormatacao, alternarCelulaMarcada, alternarLinhaMarcada } from './alvoFormatacaoPure';
import { passaCondicoes, passaCor, coresDaColuna } from './filtroCondicaoPure';
import { repartirLarguras, minimosCabem } from './larguraColunasPdfPure';
import { recorteEsquerdoDoMarquee, clipPathDoMarquee } from './marqueePure';
import { montarSomasDosGrupos } from './excelSomaGrupos';
import { niveisDeAgrupamento, aplicarAgrupamentoNaPlanilha, aplicarNivelDeLinhaNoXlsx } from './excelAgrupamentoPure';
import { montarTextoDaGrade, textoExibidoParaPlanilha, mesmoTextoCopiado } from './copiaParaPlanilha';

// Fallback estável para a prop `hiddenCols` (evita recriar um Set novo a cada render
// quando o componente é usado sem o estado ligado ao Cronograma, ex.: testes isolados).
const EMPTY_HIDDEN_COLS = new Set();
// Idem para `rowHeights`.
const EMPTY_ROW_HEIGHTS = {};

// ── Alça de preenchimento (fill handle) ─────────────────────────────────────────
// Colunas de cellSpec que fazem sentido arrastar em sequência: dep/succ guardam
// referência a OUTRA tarefa (id de linha), não uma série — ficam de fora mesmo
// sendo 'text'.
const FILL_EXCLUDED_COLS = new Set(['dep', 'succ']);
// Campos que a própria grade já trava para tarefa-resumo (rollup automático a
// partir dos filhos) — preenchimento pula essas linhas nesses campos.
// Percentual com duas casas e virgula (pt-BR), como os valores em R$ dos totais.
const fmtPct2 = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';

const GROUP_BLOCKED_FIELDS = new Set(['inicio', 'fim', 'avanco', 'custo', 'custoRealizado', 'duracaoDias']);

export const ListaInterativa = ({ etapas, onCommit, customCols, onCustomColsChange, hiddenCols = EMPTY_HIDDEN_COLS, onHiddenColsChange, rowHeights: rowHeightsProp = EMPTY_ROW_HEIGHTS, onRowHeightsChange, obraId, undo, redo, canUndo = true, canRedo = true, vinculos = [], orcamentoItensMap = {}, readOnly = false, onConflitoOk, onConflitoOkDesfazer, isAdmin = false,
  baselines = [], reprogramacoes = [], onCriarBaseline, onGerenciarBaselines, onSalvarRep, onGerenciarReps, onFeriados, onOutlineLevel, onProjectInfo, onDataInicioProjeto,
  pavimentosSalvos = [], onPavimentosCriados, onPavimentoExcluir, onSalvarOrdemPavimentos,
  obraNome = 'Projeto', showProjSummary = false, showSummaryTasks = true, onToggleProjSummary, onToggleSummaryTasks,
  filtroResp = '', setFiltroResp,
  filtroPreset = '', setFiltroPreset, filtroPresetRange = { de: '', ate: '' }, setFiltroPresetRange,
  filtroTaskIds = [], setFiltroTaskIds,
  filtroTexto = '', setFiltroTexto, filtroVinculo = '', setFiltroVinculo, vinculadoIds,
  // Derivados de etapas/vínculos calculados 1x em CronogramaFull (nunca desmonta ao trocar
  // de aba) e repassados por prop — evita recalcular sobre todas as etapas a cada remontagem.
  valorVinculadoMap = {}, custoOrcadoMap = {}, groupVals = {}, succMap = {}, wbsMap = {},
  focusTaskId = null, selecaoRef = null,
  // Posição de cada aba guardada no CronogramaFull (ver usePosicaoDaTela.js); sem ela a Lista nasce no início.
  posicaoRef = null,
  // Atalho do menu de contexto "Distribuir pesos": recebe o id do GRUPO cuja distribuição abrir (o Orçamento ×
  // Cronograma mora fora da Lista, então quem navega é o CronogramaFull). Sem a prop (módulo não liberado para a
  // pessoa), o item nem aparece.
  onIrParaDistribuicao = null,
  // Realce de alterações (estilo Project): Map<idDaTarefa, Set<'inicio'|'duracao'|'fim'>> com as células que a
  // última edição mudou (ver realceAlteracoesPure.js). Vem do CronogramaFull por prop, e não de estado
  // da linha, para as linhas que a virtualização monta ao rolar já nascerem realçadas.
  realce = null, onLimparRealce }) => {
  const toast = useToast();
  // Voltar de outra aba (Medição, Gantt...) devolve a Lista onde foi deixada: rolagem da página e da grade, e a
  // célula selecionada. Só muda quando a pessoa rola/seleciona de novo, e recarregar a página zera (ver
  // usePosicaoDaTela.js). Fica aqui em cima porque a seleção inicial e o virtualizador dependem do que foi lido.
  const listaScrollRef = React.useRef(null); // container rolável da lista (foco p/ navegação por setas)
  const selecaoAtualRef = React.useRef(null); // seleção mais recente, guardada ao sair da aba
  const { salva: posicaoSalva } = usePosicaoDaTela({
    memoriaRef: posicaoRef, chave: 'lista', obraId, elementoRef: listaScrollRef,
    coletarExtra: () => selecaoAtualRef.current,
    // Aberta com pedido de foco (duplo clique na Medição, "Editar tarefa"): o foco manda na rolagem.
    pular: !!focusTaskId?.id,
  });
  const selecaoSalva = posicaoSalva?.extra;
  const tarefaExiste = (id) => id != null && etapas.some(e => e.id === id); // tarefa pode ter saído enquanto estava fora
  const [selectedId,     setSelectedId]     = React.useState(() => (tarefaExiste(selecaoSalva?.selectedId) ? selecaoSalva.selectedId : null));
  const [showTaskForm,   setShowTaskForm]   = React.useState(false); // painel "Formulário de Tarefa" (estilo Project)
  const [showAddCol,     setShowAddCol]     = React.useState(false);
  const [deleteConfirm,  setDeleteConfirm]  = React.useState(null); // array de ids a excluir (ou null)
  const [showPavimentos, setShowPavimentos] = React.useState(false);
  // Nível aplicado no combo "Estrutura" — controlado, pra mostrar no próprio <select> qual
  // opção foi escolhida (antes ele voltava pro placeholder a cada escolha e só um texto
  // auxiliar embaixo mostrava o nível, o que passava despercebido). Reseta pra '' em
  // handleToggleCollapse (expandir/recolher uma linha manualmente) — assim reaplicar o MESMO
  // nível depois de mexer manualmente ainda dispara onChange (mudança de '' pro nível).
  const [nivelEstruturaValue, setNivelEstruturaValue] = React.useState('');
  const [nivelEstruturaLabel, setNivelEstruturaLabel] = React.useState(null);
  const [showVincularTarefas, setShowVincularTarefas] = React.useState(false);
  const [showTarefasLivres, setShowTarefasLivres] = React.useState(false);
  // Tarefas sem predecessora e sem restrição fora do início do projeto (datas de antes da regra):
  // a etiqueta da faixa de status abre a revisão (TarefasLivresModal).
  const tarefasLivresFora = React.useMemo(() => tarefasLivresForaDoInicio(etapas), [etapas]);
  const [showImportEAP, setShowImportEAP] = React.useState(false);
  const [showRowHDialog, setShowRowHDialog] = React.useState(false); // caixa "Altura da linha"
  const [rowHDialogTargets, setRowHDialogTargets] = React.useState([]); // linhas alvo da altura
  const [pendingFontSize, setPendingFontSize] = React.useState(null); // tamanho armado p/ texto novo
  const [pendingFontFamily, setPendingFontFamily] = React.useState(null); // fonte armada p/ texto novo
  // Recolher o ribbon inteiro. Chave nova (não reaproveita 'ls_crono_fmt_collapsed') para
  // começar expandido — senão quem tinha a barra de formatação recolhida abriria com todas as ações ocultas.
  const [ribbonCollapsed, setRibbonCollapsed] = React.useState(() => localStorage.getItem('ls_crono_ribbon_collapsed') === '1');
  React.useEffect(() => {
    try { localStorage.setItem('ls_crono_ribbon_collapsed', ribbonCollapsed ? '1' : '0'); } catch { /* ignore */ }
  }, [ribbonCollapsed]);
  // Aba ativa do menu (ribbon): Tarefa | Inserir | Exibir. Persistida por sessão.
  const [activeTab, setActiveTab] = React.useState(() => localStorage.getItem('ls_crono_ribbon_tab') || 'tarefa');
  React.useEffect(() => {
    try { localStorage.setItem('ls_crono_ribbon_tab', activeTab); } catch { /* ignore */ }
  }, [activeTab]);
  const [multiSel,       setMultiSel]       = React.useState([]);   // seleção ordenada para Ctrl+F2
  const [multiSelCols,   setMultiSelCols]   = React.useState([]);   // colunas selecionadas via Ctrl+clique no cabeçalho
  // Células SOLTAS marcadas com Ctrl+clique (podem ser de linhas/colunas diferentes, sem
  // formar um retângulo) — estilo Excel. Array<{taskId, colId}>, preserva a ordem do clique
  // (importa pro Ctrl+C, que copia na ordem marcada). Independente de multiSel (linha
  // inteira, só pela calha — ver onMouseDown da calha) e do retângulo selectedCell/selAnchor.
  const [multiSelCells,  setMultiSelCells]  = React.useState([]);
  const [rolarParaCelula, setRolarParaCelula] = React.useState(null); // { taskId, colId, n }: rola até a célula após colar
  const [editingCusto,   setEditingCusto]   = React.useState(null); // 'id_custo' | 'id_real'
  const [editingFatorPeso, setEditingFatorPeso] = React.useState(null); // id da tarefa em edição
  const [editingDep,     setEditingDep]     = React.useState(null); // id da tarefa com predecessora em edição
  const [editingSucc,    setEditingSucc]    = React.useState(null); // id da tarefa com sucessora em edição
  const [showLocalizar,  setShowLocalizar]  = React.useState(false); // modal Localizar (Ctrl+L)
  const [showOrtografia, setShowOrtografia] = React.useState(false); // modal Ortografia (F7)
  const [localizarTermo, setLocalizarTermo] = React.useState('');
  const [substituirTermo, setSubstituirTermo] = React.useState(''); // "Substituir por" do modal Localizar
  const localizarIdxRef = React.useRef(-1);
  // "Localizar tudo": { itens, truncado, ocultosPorFiltro } | null. Some ao digitar de novo
  // (a lista antiga já não corresponde ao termo).
  const [localizarResultados, setLocalizarResultados] = React.useState(null);
  const [localizarSel, setLocalizarSel] = React.useState(-1); // resultado escolhido na lista
  // Célula a selecionar assim que o grupo recolhido que a esconde terminar de abrir.
  const alvoLocalizarRef = React.useRef(null);
  // Trocar de aba do ribbon (Tarefa/Inserir/Exibir/...) limpa o que ficou digitado em
  // Localizar/Substituir — o modal continua aberto entre trocas de aba (não desmonta como
  // ao trocar de VIEW do Cronograma, que reseta tudo sozinho), então sem isto o termo da
  // busca/troca anterior ficava preso lá até o usuário apagar na mão.
  const limparLocalizar = () => {
    setLocalizarTermo('');
    setSubstituirTermo('');
    setLocalizarResultados(null);
    setLocalizarSel(-1);
    localizarIdxRef.current = -1;
  };
  React.useEffect(() => { limparLocalizar(); }, [activeTab]);
  // Cada abertura do Localizar (Ctrl+L) também começa limpa: o termo e os resultados da busca anterior não ficam
  // esperando ao fechar e reabrir. useLayoutEffect para o campo já nascer vazio, sem piscar o texto antigo.
  React.useLayoutEffect(() => { if (showLocalizar) limparLocalizar(); }, [showLocalizar]);
  const [openModoMenu,   setOpenModoMenu]   = React.useState(null); // id da tarefa com o menu de Modo aberto
  const modoMenuRef = React.useRef(null);
  React.useEffect(() => {
    if (!openModoMenu) return;
    const h = (e) => { if (modoMenuRef.current && !modoMenuRef.current.contains(e.target)) setOpenModoMenu(null); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [openModoMenu]);
  // Linha "Nova tarefa" (k) que está só SELECIONADA (clicou, ainda não digitou nada) —
  // mostra destaque de seleção sem cursor piscando, até a primeira tecla de verdade.
  const [blankSelectedIdx, setBlankSelectedIdx] = React.useState(null);
  const [ctxMenu,        setCtxMenu]        = React.useState(null); // { x, y, taskId }
  const [ctxMenuPos,     setCtxMenuPos]     = React.useState(null); // { left, top } já ajustado pra caber na tela
  const ctxMenuRef = React.useRef(null);
  React.useLayoutEffect(() => {
    if (!ctxMenu) { setCtxMenuPos(null); return; }
    const el = ctxMenuRef.current;
    if (!el) { setCtxMenuPos({ left: ctxMenu.x, top: ctxMenu.y }); return; }
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(ctxMenu.x, window.innerWidth - rect.width - 8));
    const top  = Math.max(8, Math.min(ctxMenu.y, window.innerHeight - rect.height - 8));
    setCtxMenuPos({ left, top });
  }, [ctxMenu]);
  // Submenu-flyout "Colar" (colar especial) do menu de contexto: fecha junto com o menu pai
  // e recalcula o lado (direita/esquerda) para não estourar a borda da janela. Estado
  // pasteFlyoutOpen/pasteFlyoutCloseTimer só é declarado mais abaixo (perto do clipboard
  // interno) — os efeitos que os usam ficam depois dessa declaração, ver mais abaixo.
  const pasteSubmenuRef = React.useRef(null);
  const [pasteSubmenuFlip, setPasteSubmenuFlip] = React.useState(false);
  const [dragOverId,     setDragOverId]     = React.useState(null);
  const [dragOverPos,    setDragOverPos]    = React.useState('before'); // 'before' | 'after': de que lado da linha sob o cursor a linha arrastada cai
  const [showColPanel,   setShowColPanel]   = React.useState(false);
  const [selectedCell,   setSelectedCell]   = React.useState(() => (tarefaExiste(selecaoSalva?.selectedCell?.taskId) ? selecaoSalva.selectedCell : null)); // { taskId, colId } — foco ativo (planilha)
  const [selAnchor,      setSelAnchor]      = React.useState(() => (tarefaExiste(selecaoSalva?.selAnchor?.taskId) ? selecaoSalva.selAnchor : null)); // { taskId, colId } — âncora do intervalo
  selecaoAtualRef.current = { selectedId, selectedCell, selAnchor };
  const [marquee,        setMarquee]        = React.useState(null); // retângulo "marching ants" da cópia
  const marqueeRef = React.useRef(null); // elemento da moldura: o recorte ao rolar é aplicado direto nele
  const [painterOn,      setPainterOn]      = React.useState(false); // pincel de formatação ativo
  // Último comando de formatação da faixa (descritor, não função: o F4 roda com o estado ATUAL da
  // tela; uma closure guardada aqui carregaria etapas/seleção de um render antigo).
  const ultimoFmtRef = React.useRef(null);
  const painterRef = React.useRef(null); // fmt capturado pelo pincel
  // true só durante um arraste que COMEÇOU numa célula da grade com o pincel ligado (ver
  // onMouseDown abaixo) — nunca em qualquer outro mouseup (ex.: soltar o clique no próprio
  // botão do pincel, pra ligar/desligar), senão o listener global de mouseup aplicaria o
  // formato numa seleção antiga por engano.
  const painterDragRef = React.useRef(false);
  const isSelectingRef = React.useRef(false); // arraste de seleção de intervalo em andamento
  const fillDragRef = React.useRef(null); // arraste da alça de preenchimento em andamento (ver startFillDrag)
  const [fillPreview, setFillPreview] = React.useState(null); // { colId, ids: Set } — destaque das linhas-alvo enquanto arrasta
  const blankFirstRef = React.useRef(null);   // input da 1ª linha em branco
  const blankFocusPending = React.useRef(false); // após criar da linha em branco, foca a linha abaixo (blank-0)
  // Altura real da topbar (para congelar o cabeçalho exatamente abaixo dela, sem corte)
  const [topbarH, setTopbarH] = React.useState(60);
  React.useEffect(() => {
    const measure = () => { const tb = document.querySelector('.topbar'); if (tb) setTopbarH(tb.offsetHeight); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  // Altura da linha de banda (para empilhar o cabeçalho de colunas logo abaixo dela, ambos fixos)
  const bandRowRef = React.useRef(null);
  const [bandH, setBandH] = React.useState(26);
  React.useEffect(() => {
    if (bandRowRef.current) {
      // getBoundingClientRect dá altura fracionária real; Math.ceil garante inteiro >= real
      // (offsetHeight arredondava e abria a fresta por onde o corpo aparecia rolando).
      const h = Math.ceil(bandRowRef.current.getBoundingClientRect().height);
      if (h && h !== bandH) setBandH(h);
    }
  }); // sem deps: mede após cada render (leitura barata; auto-estabiliza pelo guard acima)
  // Onde a linha de nomes gruda: 1px acima de bandH para sobrepor a banda e cobrir a costura.
  const bandTop = Math.max(0, bandH - 1);

  // Fixa o bloco (formatação+banda+cabeçalho+tabela) sob a topbar ao rolar a página.
  // sticky não serve aqui (o card é o último elemento e preenche a viewport), então
  // usamos um sentinela + position:fixed via JS. `listaPinned` = null (fluxo normal) ou
  // { left, width } (fixado). Um espaçador preserva a altura para não haver salto.
  const listaSentinelRef = React.useRef(null);
  const [listaPinned, setListaPinned] = React.useState(null);
  // Offset do topo do card no documento (topbar + abas + ribbon acima dele). Usado para a
  // altura do card caber na viewport sem estourar a página (barra de rolagem interna própria).
  const [listaDocTop, setListaDocTop] = React.useState(null);
  React.useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      const s = listaSentinelRef.current;
      if (!s) return;
      const r = s.getBoundingClientRect();
      const dt = Math.round(r.top + window.scrollY);
      setListaDocTop(prev => (prev === dt ? prev : dt));
      if (r.top <= topbarH) {
        setListaPinned(prev => (prev && Math.abs(prev.left - r.left) < 0.5 && Math.abs(prev.width - r.width) < 0.5) ? prev : { left: r.left, width: r.width });
      } else {
        setListaPinned(prev => (prev ? null : prev));
      }
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    // Reajusta left/width quando a largura do conteúdo muda sem scroll/resize
    // (ex.: fixar/soltar a sidebar, que anima o padding). Observa o sentinela (largura do conteúdo).
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && listaSentinelRef.current) {
      ro = new ResizeObserver(onScroll);
      ro.observe(listaSentinelRef.current);
    }
    const id = setTimeout(check, 0);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); clearTimeout(id); if (raf) cancelAnimationFrame(raf); if (ro) ro.disconnect(); };
  }, [topbarH]);

  const dragRowRef   = React.useRef(null);
  const hoverRowRef  = React.useRef(null);   // linha sob o cursor (para o arraste manual de linha)
  const dragPosRef   = React.useRef('before'); // espelho de dragOverPos para o mouseup (o handler guarda a closure do mousedown)
  const rowDragMovedRef = React.useRef(false); // houve movimento de linha (suprime o clique seguinte)
  const rowSelectingRef = React.useRef(false); // arraste de seleção de LINHAS pela calha em andamento
  const rowSelAnchorRef = React.useRef(null);  // id da linha-âncora do arraste pela calha
  const rowClickHandledRef = React.useRef(false); // mousedown de célula/calha já tratou a seleção deste clique
  const colPanelRef  = React.useRef(null);
  const cellClipRef  = React.useRef(null); // clipboard interno de célula { value, kind, fmt }
  const rowClipRef   = React.useRef(null); // clipboard interno de LINHA (clone da tarefa copiada)
  // Recorte pendente (Ctrl+X): { type: 'cell', cellList } ou { type: 'row', ids }. Consumido no
  // próximo colar bem-sucedido (limpa a origem); zerado por uma nova cópia/recorte ou Escape.
  const cutPendingRef = React.useRef(null);
  const [pasteFlyoutOpen, setPasteFlyoutOpen] = React.useState(false); // submenu "Colar" do menu de contexto
  const pasteFlyoutCloseTimer = React.useRef(null);
  // Fecha o submenu junto com o menu de contexto pai e recalcula o lado (direita/esquerda,
  // via pasteSubmenuFlip lá em cima) para não estourar a borda da janela.
  React.useEffect(() => { if (!ctxMenu) setPasteFlyoutOpen(false); }, [ctxMenu]);
  React.useLayoutEffect(() => {
    if (!pasteFlyoutOpen) { setPasteSubmenuFlip(false); return; }
    const el = pasteSubmenuRef.current;
    if (!el) return;
    setPasteSubmenuFlip(el.getBoundingClientRect().right > window.innerWidth - 8);
  }, [pasteFlyoutOpen]);
  // Ctrl+Enter nos editores de Valor (gravam no onBlur): avisa o onBlur que o valor já foi aplicado ao intervalo
  // inteiro por preencherSelecao, para ele só fechar o campo e não sobrescrever o preenchimento.
  const ctrlEnterRef = React.useRef(false);
  const celulaAtivaRef = React.useRef(null); // { ativa, outra }: pontas do intervalo já trocadas por celulaDeEdicao

  // Altura das linhas da lista (ajustável na UI, estilo MS Project), persistida no navegador.
  // Mínimo 20 e não menos: o maior piso que sobra numa linha é o .lista-toggle de 18px (seta
  // de recolher, só nas linhas de grupo e de pai) dentro de uma caixa útil de altura-1px, ou
  // seja 19px. Abaixo disso o grupo voltaria a renderizar mais alto que a folha com o MESMO
  // valor configurado, que é exatamente o bug que a altura autoritativa resolveu.
  const ROW_H_MIN = 20, ROW_H_MAX = 120;
  // Chave versionada (_v2): o padrão passou de 34 para 21px; a chave antiga já tinha 34
  // gravado no 1º render de todos, então bumpar a chave faz todos caírem no novo padrão.
  const [rowH, setRowH] = React.useState(() => {
    const v = parseInt(localStorage.getItem('ls_crono_row_h_v2') || '', 10);
    return Number.isFinite(v) ? Math.min(ROW_H_MAX, Math.max(ROW_H_MIN, v)) : 21;
  });
  React.useEffect(() => {
    try { localStorage.setItem('ls_crono_row_h_v2', String(rowH)); } catch { /* ignore */ }
  }, [rowH]);
  // Alturas por linha (override só das linhas selecionadas) — vêm do Cronograma via prop
  // (persistidas por obra e no histórico de undo/redo, ver onRowHeightsChange). Durante um
  // arraste da borda da linha, `dragRowH` sobrepõe visualmente uma altura "ao vivo" sem
  // gerar um passo de undo a cada pixel — só ao soltar o mouse é que vira commit de verdade.
  const [dragRowH, setDragRowH] = React.useState(null); // { taskId, h } | null
  const rowHeights = dragRowH ? { ...rowHeightsProp, [dragRowH.taskId]: dragRowH.h } : rowHeightsProp;

  const visible     = React.useMemo(() => getVisibleEtapas(etapas), [etapas]);
  // Número de linha "cedo" (baseado só em `visible`, sem os filtros de busca/coluna) —
  // usado apenas dentro de colFilterValue/filterKeyOf, que por sua vez alimentam o
  // cálculo de `filtrada` mais abaixo. O "ID" é o displayId PERMANENTE (computeIdMap): não depende
  // de filtro nem de grupo recolhido, então um único mapa sobre TODAS as etapas serve a coluna ID, a
  // busca/filtro e os exports (os nomes rowNumberMap* são só apelidos dele). Predecessora e Sucessora
  // usam o outro mapa, linhaMapFull (calha), logo abaixo.
  const idMapFull = React.useMemo(() => computeIdMap(etapas), [etapas]);
  const rowNumberMapEarly = idMapFull;
  // Número da LINHA na calha cinza: a posição real da tarefa na lista COMPLETA, igual ao Excel.
  // Filtro, grupo recolhido e "Tarefas Resumo" desligado escondem linhas mas não renumeram as que
  // sobram (antes a calha contava só as linhas visíveis e mudava a cada filtro).
  const linhaMapFull = React.useMemo(() => computeRowNumberMap(etapas), [etapas]);
  // Sugestões (datalist) das colunas "Lista com sugestão automática": valores já digitados em
  // qualquer linha da mesma coluna, sem restringir a digitação a essa lista (livre, não fixa).
  const autocompleteOptionsByCol = React.useMemo(() => {
    const out = {};
    customCols.filter(c => c.type === 'autocomplete').forEach(c => {
      out[c.id] = [...new Set(etapas.map(e => (e.customCols || {})[c.id]).filter(Boolean))];
    });
    return out;
  }, [etapas, customCols]);
  // Sugestões da coluna "Pavimento": primeiro os pavimentos pré-cadastrados (cadastro da obra),
  // depois os valores já digitados nas etapas. Continua aceitando texto livre.
  const pavimentoOptions = React.useMemo(
    () => [...new Set([...pavimentosSalvos, ...etapas.map(e => e.pavimento).filter(Boolean)])],
    [pavimentosSalvos, etapas]
  );
  const totalCusto  = React.useMemo(() => etapas.filter(e => !e.isGroup).reduce((s, e) => s + (e.custo || 0), 0), [etapas]);
  const totalReal   = React.useMemo(() => etapas.filter(e => !e.isGroup).reduce((s, e) => s + (e.custoRealizado || 0), 0), [etapas]);
  const totalSaldo  = totalCusto - totalReal;

  // Integração Orçamento × Cronograma — valorVinculadoMap vem por prop (ver acima)
  const hasVinculos = vinculos.length > 0;
  // Total para calcular o peso % (soma das folhas)
  const totalValorVinculado = React.useMemo(
    () => etapas.filter(e => !e.isGroup).reduce((s, e) => s + (valorVinculadoMap[e.id] || 0), 0),
    [etapas, valorVinculadoMap]
  );
  // custoOrcadoMap e groupVals também vêm por prop (Valor Vinculado + Custo Real de cada
  // etapa, cobrindo folhas e grupos via bubble-up — mesmo cálculo, feito 1x no pai).
  const totalCustoOrcado = totalValorVinculado + totalReal;

  // Sem vínculo o fator peso não divide nada: ele só rateia, entre irmãs, o valor que a
  // tarefa-pai recebe do orçamento. computeValorVinculadoMap cria a chave de todo nó que
  // participa de um rateio, inclusive com valor 0 (irmã de peso zero), então a ausência da
  // chave é exatamente "não está em nenhuma subárvore vinculada" — e aí o peso não é exibido
  // nem editável. O dado continua gravado: revincular traz a distribuição de volta.
  const pesoVale = (id) => valorVinculadoMap[id] !== undefined;

  // Custo efetivo: quando há vínculos, o custo de cada etapa é o valor vinculado distribuído
  // (valorVinculadoMap já cobre folhas e grupos via bubble-up). Nunca grava no dado — só exibe.
  const custoEf = (e, gv) => hasVinculos
    ? (valorVinculadoMap[e.id] || 0)
    : (e.isGroup ? (gv?.custo || 0) : (e.custo || 0));
  const totalCustoEf = hasVinculos ? totalValorVinculado : totalCusto;

  // Avisa quando há vínculos mas a soma dos fatores impediu a distribuição (RN003)
  React.useEffect(() => {
    if (hasVinculos && totalValorVinculado === 0) {
      toast('Fator Peso de todas as tarefas é zero — distribuição não realizada. Defina valores > 0.', { tone: 'warning', icon: 'alert-triangle' });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasVinculos, totalValorVinculado]);

  // ── Gerenciamento de colunas ────────────────────────────────────────────────
  const [colOrder, setColOrder] = React.useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`ls_cols_${obraId}`) || 'null');
      if (!saved) return LISTA_DEFAULT_ORDER;
      const missing = LISTA_DEFAULT_ORDER.filter(c => !saved.includes(c));
      return missing.length ? [...saved, ...missing] : saved;
    }
    catch { return LISTA_DEFAULT_ORDER; }
  });
  // Sanitiza a ordem salva: remove colunas que não existem mais (ex.: "saldo" removida)
  // para não gerar célula sem cabeçalho em quem já tinha a ordem no localStorage.
  React.useEffect(() => {
    setColOrder(prev => {
      const valid = prev.filter(c => LISTA_COL_DEFS[c] || customCols.some(cc => cc.id === c));
      return valid.length === prev.length ? prev : valid;
    });
  }, [customCols]);
  const [colWidths, setColWidths] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(`ls_widths_${obraId}`) || 'null') || {}; }
    catch { return {}; }
  });
  // Filtro por coluna (seta do cabeçalho, estilo Project): { [colId]: { excluded: string[] } }.
  // A presença da chave indica filtro ativo; 'excluded' guarda os valores DESMARCADOS.
  const [columnFilters, setColumnFilters] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(`ls_filters_${obraId}`) || 'null') || {}; }
    catch { return {}; }
  });
  // Ordenação por coluna (seta do cabeçalho): um único critério ativo por vez, como no Project.
  const [sortSpec, setSortSpec] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(`ls_sort_${obraId}`) || 'null'); }
    catch { return null; }
  });

  // Valor bruto ("raw", para ordenar/comparar) + rótulo exibido ("label", para filtrar) de
  // uma coluna — mesma resolução usada nas células interativas e nos exports, reaproveitada
  // pelo menu de ordenar/filtrar do cabeçalho (seta estilo Project).
  const colFilterValue = React.useCallback((e, colId) => {
    const gv  = e.isGroup ? groupVals[e.id] : null;
    const ini = gv ? gv.inicio : e.inicio;
    const dur = gv ? gv.dur    : e.dur;
    // Recursivo (não só filhas diretas): custoOrcadoMap e valorVinculadoMap já são bubble-up
    // do mesmo jeito (soma por folha, propaga nivel a nivel) — a diferença entre os dois
    // isola exatamente o Custo Real acumulado das folhas descendentes, grupo ou não.
    const realCst = e.isGroup
      ? (custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0)
      : (e.custoRealizado || 0);
    switch (colId) {
      case 'wbs':   { const v = wbsMap[e.id] || ''; return { raw: v, label: v }; }
      case 'id':    { const v = String(rowNumberMapEarly[e.id] ?? e.id); return { raw: v, label: v }; }
      case 'etapa': return { raw: e.etapa || '', label: e.etapa || '' };
      case 'modo':  { const v = e.isGroup ? '' : (e.modo === 'manual' ? 'Manual' : 'Automático'); return { raw: v, label: v }; }
      case 'inicio': { const d = offsetToDate(ini); return { raw: d, label: isoToBR(offsetToISO(ini)) }; }
      case 'fim':    { const off = taskEndDisplay({ isGroup: e.isGroup, inicio: ini, dur }); const d = offsetToDate(off); return { raw: d, label: isoToBR(offsetToISO(off)) }; }
      case 'restricao': return e.restricaoData
        ? { raw: offsetToDate(dateToOffset(e.restricaoData)), label: isoToBR(e.restricaoData) }
        : { raw: null, label: '' };
      case 'duracao': return { raw: dur, label: `${dur}d` };
      case 'avanco':  { const v = gv ? gv.avanco : e.avanco; return { raw: v, label: `${v}%` }; }
      case 'status':  { const v = e.isGroup ? '' : (effStatus(e) === 'done' ? 'Concluída' : effStatus(e) === 'late' ? 'Atrasada' : 'Futura'); return { raw: v, label: v }; }
      case 'peso': {
        if (e.isGroup) return { raw: null, label: '' };
        const pct = totalCustoOrcado > 0 ? (custoOrcadoMap[e.id] || 0) / totalCustoOrcado : 0;
        return { raw: pct * 100, label: (pct * 100).toFixed(1) + '%' };
      }
      case 'fatorPeso': { const v = pesoVale(e.id) ? (e.fator_peso ?? 1) : null; return { raw: v, label: v == null ? '' : v.toLocaleString('pt-BR') }; }
      case 'valorVinculado': { const v = valorVinculadoMap[e.id]; return { raw: v || null, label: v ? fmtBRL(v) : '' }; }
      case 'custo':     { const v = custoEf(e, gv); return { raw: v, label: fmtBRL(v) }; }
      case 'custoReal': return { raw: realCst, label: fmtBRL(realCst) };
      case 'custoOrcado': { const v = custoOrcadoMap[e.id] || 0; return { raw: v, label: fmtBRL(v) }; }
      case 'saldo':     { const v = custoEf(e, gv) - realCst; return { raw: v, label: fmtBRL(v) }; }
      case 'dep':  { const v = e.isGroup ? '' : formatDepList(e.dep, etapas, linhaMapFull); return { raw: v, label: v === '—' ? '' : v }; }
      case 'succ': { const v = e.isGroup ? '' : (succMap[e.id] || []).map(id => linhaMapFull[id] ?? id).join('; '); return { raw: v, label: v }; }
      case 'resp': { const v = e.isGroup ? '' : (e.responsavel || ''); return { raw: v, label: v }; }
      case 'pavimento': { const v = e.isGroup ? '' : (e.pavimento || ''); return { raw: v, label: v }; }
      case 'participa': { if (e.isGroup && !(e.nivel > 0)) return { raw: null, label: '' }; const v = e.showInDist ? 'Sim' : 'Não'; return { raw: v, label: v }; }
      default: {
        const cc = customCols.find(c => c.id === colId);
        const raw = (e.customCols || {})[colId] ?? '';
        if (!cc) return { raw, label: String(raw) };
        if (cc.type === 'boolean') { const v = raw === 'sim' ? 'Sim' : raw === 'não' ? 'Não' : ''; return { raw: v, label: v }; }
        if (cc.type === 'date') return raw ? { raw: offsetToDate(dateToOffset(raw)), label: isoToBR(raw) } : { raw: null, label: '' };
        if (cc.type === 'currency' || cc.type === 'number') { const n = Number(raw); return { raw: Number.isFinite(n) ? n : null, label: raw === '' ? '' : String(raw) }; }
        if (cc.type === 'percent')  { const n = Number(raw); return { raw: Number.isFinite(n) ? n : null, label: raw === '' ? '' : `${raw}%` }; }
        if (cc.type === 'duration') { const n = Number(raw); return { raw: Number.isFinite(n) ? n : null, label: raw === '' ? '' : `${raw}d` }; }
        return { raw, label: String(raw) };
      }
    }
  }, [groupVals, etapas, wbsMap, hasVinculos, totalValorVinculado, totalCusto, valorVinculadoMap, custoOrcadoMap, totalCustoOrcado, succMap, rowNumberMapEarly, linhaMapFull, customCols]);

  const filterKeyOf = React.useCallback((colId, e) => {
    const type = resolveColType(colId, customCols);
    const { raw, label } = colFilterValue(e, colId);
    if (type === 'date') return raw ? `${raw.getFullYear()}-${raw.getMonth() + 1}-${raw.getDate()}` : FILTER_BLANK_KEY;
    return (label === '' || label == null) ? FILTER_BLANK_KEY : label;
  }, [colFilterValue, customCols]);

  // `included` (o que está marcado) tem prioridade sobre `excluded` — ver passaFiltroColuna.
  // Filtro por condição (Maior que, Contém...) olha o valor bruto e o texto exibido da célula.
  const passaFiltro = React.useCallback((colId, f, e) => {
    const tipo = resolveColType(colId, customCols);
    if (f?.cor) return passaCor(f, e, colId);
    if (f?.condicoes) {
      const { raw, label } = colFilterValue(e, colId);
      return passaCondicoes(f, { tipo, raw, label });
    }
    return passaFiltroColuna(f, filterKeyOf(colId, e), tipo === 'date');
  }, [filterKeyOf, colFilterValue, customCols]);
  const passesColumnFilters = React.useCallback((e) =>
    Object.entries(columnFilters).every(([colId, f]) => passaFiltro(colId, f, e)),
  [columnFilters, passaFiltro]);

  // Comparador por tipo resolvido — em branco sempre por último, nas duas direções.
  const compareByType = (type) => (a, b) => {
    const aNull = a === null || a === undefined || a === '';
    const bNull = b === null || b === undefined || b === '';
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    if (type === 'date')   return a.getTime() - b.getTime();
    if (type === 'number') return a - b;
    return String(a).localeCompare(String(b), 'pt-BR', { numeric: true, sensitivity: 'base' });
  };

  // Ordena só os IRMÃOS dentro de cada grupo-pai, preservando a estrutura EAP — nunca achata
  // a hierarquia. Um grupo cujo pai foi filtrado vira uma "raiz" pseudo, junto com as raízes reais.
  const applySiblingSort = (rows, spec) => {
    if (!spec || rows.length < 2) return rows;
    const cmp = compareByType(resolveColType(spec.colId, customCols));
    const present = new Set(rows.map(r => r.id));
    const byParent = new Map();
    rows.forEach(r => {
      const key = (r.parentId && present.has(r.parentId)) ? r.parentId : '__root__';
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(r);
    });
    const sortSiblings = (arr) => arr
      .map((r, i) => ({ r, i, raw: colFilterValue(r, spec.colId).raw }))
      .sort((a, b) => {
        const c = cmp(a.raw, b.raw);
        const bothReal = a.raw != null && a.raw !== '' && b.raw != null && b.raw !== '';
        const signed = bothReal && spec.dir === 'desc' ? -c : c;
        return signed !== 0 ? signed : a.i - b.i;
      })
      .map(x => x.r);
    const out = [];
    const visit = (key) => sortSiblings(byParent.get(key) || []).forEach(r => {
      out.push(r);
      if (byParent.has(r.id)) visit(r.id);
    });
    visit('__root__');
    return out;
  };

  // Valores distintos elegíveis para o menu de uma coluna, considerando os OUTROS filtros já
  // ativos (cross-filter, estilo Excel) — assim a lista não mostra opção que já daria zero linhas.
  const linhasDoDominio = React.useCallback((colId) => {
    const rest = Object.fromEntries(Object.entries(columnFilters).filter(([cid]) => cid !== colId));
    const passesGlobal = buildTaskFilterPredicate({ filtroResp, filtroPreset, filtroPresetRange, filtroTaskIds, filtroTexto, filtroVinculo, vinculadoIds, etapas });
    const rows = visible.filter(e =>
      (showSummaryTasks || !e.isGroup) &&
      passesGlobal(e) &&
      Object.entries(rest).every(([cid, f]) => passaFiltro(cid, f, e))
    );
    // Mesma ordem da grade (applySiblingSort — hierarquia da EAP, ou o sortSpec ativo): o
    // menu do cabeçalho lista os valores "como está na Lista", não em ordem alfabética à
    // parte (ColumnHeaderFilterMenu só ordena números; texto preserva a ordem de chegada).
    return applySiblingSort(rows, sortSpec);
  }, [columnFilters, visible, showSummaryTasks, filtroResp, filtroPreset, filtroPresetRange, filtroTaskIds, filtroTexto, filtroVinculo, vinculadoIds, etapas, passaFiltro, sortSpec]);
  const buildDomainEntries = React.useCallback((colId) => linhasDoDominio(colId).map(e => colFilterValue(e, colId)), [linhasDoDominio, colFilterValue]);
  // Cores usadas na coluna (menu "Filtrar por Cor"), entre as linhas que os OUTROS filtros deixam passar.
  const buildDomainCores = React.useCallback((colId) => coresDaColuna(linhasDoDominio(colId), colId), [linhasDoDominio]);

  const dragColRef = React.useRef(null);
  const [dragOverCol, setDragOverCol] = React.useState(null); // { id, side: 'before' | 'after' }
  const listaRef   = React.useRef(null);
  const [exportingPDF, setExportingPDF] = React.useState(false);
  const [pdfFormat, setPdfFormat] = React.useState('a3');

  React.useEffect(() => {
    if (obraId) localStorage.setItem(`ls_cols_${obraId}`, JSON.stringify(colOrder));
  }, [colOrder, obraId]);
  React.useEffect(() => {
    if (obraId) localStorage.setItem(`ls_widths_${obraId}`, JSON.stringify(colWidths));
  }, [colWidths, obraId]);
  React.useEffect(() => {
    if (obraId) localStorage.setItem(`ls_filters_${obraId}`, JSON.stringify(columnFilters));
  }, [columnFilters, obraId]);
  React.useEffect(() => {
    if (obraId) localStorage.setItem(`ls_sort_${obraId}`, JSON.stringify(sortSpec));
  }, [sortSpec, obraId]);

  const toggleColVisibility = (colId) => {
    onHiddenColsChange(prev => {
      const next = new Set(prev);
      next.has(colId) ? next.delete(colId) : next.add(colId);
      return next;
    });
  };

  // Fecha painel de colunas ao clicar fora
  React.useEffect(() => {
    if (!showColPanel) return;
    const onDown = (ev) => { if (colPanelRef.current && !colPanelRef.current.contains(ev.target)) setShowColPanel(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showColPanel]);

  const getColW = (colId) => colWidths[colId] ?? LISTA_COL_DEFS[colId]?.defWidth ?? 100;

  const frozenLeft = React.useMemo(() => {
    const out = {}; let acc = GUTTER_W; // reserva a faixa da calha de número de linha
    for (const cid of LISTA_FROZEN) { out[cid] = acc; acc += (colWidths[cid] ?? LISTA_COL_DEFS[cid]?.defWidth ?? 100); }
    return out;
  }, [colWidths]);

  const startColResize = (ev, colId) => {
    ev.preventDefault(); ev.stopPropagation();
    const startX = ev.clientX;
    const startW = getColW(colId);
    const onMove = (e2) => setColWidths(prev => ({ ...prev, [colId]: Math.max(50, startW + e2.clientX - startX) }));
    const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  // Arraste da borda inferior da calha (estilo Excel): redimensiona a altura só desta linha.
  // Só vira commit (undo/redo) uma vez, ao soltar o mouse — não a cada pixel arrastado.
  const startRowResize = (ev, taskId) => {
    ev.preventDefault(); ev.stopPropagation();
    const startY = ev.clientY;
    // Parte da altura REAL renderizada, não do valor salvo: se a linha estiver maior que o
    // configurado (conteúdo empurrando), o arraste "pulava" pro valor salvo já no primeiro
    // mousemove. getBoundingClientRect é border-box, a mesma medida que --lista-row-h.
    const trH    = ev.currentTarget.closest('tr')?.getBoundingClientRect().height;
    const startH = Math.round(trH || rowHeights[taskId] || rowH);
    let liveH = startH;
    const onMove = (e2) => {
      liveH = Math.min(ROW_H_MAX, Math.max(ROW_H_MIN, startH + e2.clientY - startY));
      setDragRowH({ taskId, h: liveH });
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp);
      setDragRowH(null);
      if (liveH !== startH) onRowHeightsChange?.(prev => ({ ...prev, [taskId]: liveH }));
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  // Duplo clique na borda da coluna (estilo Excel): ajusta a largura ao maior conteúdo
  // visível, medindo o texto num <canvas> fora da tela — colFilterValue já resolve o
  // rótulo de exibição de QUALQUER coluna (padrão ou personalizada).
  const autoFitColumn = (colId) => {
    const col = LISTA_COL_DEFS[colId];
    const cc = customCols.find(c => c.id === colId);
    const label = col?.label || cc?.label || '';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const fontFamily = getComputedStyle(document.body).fontFamily || 'sans-serif';
    ctx.font = `700 10.5px ${fontFamily}`;
    let max = ctx.measureText(label.toUpperCase()).width + 30; // espaço da seta/redimensionar do cabeçalho
    filtrada.forEach(e => {
      const text = String(colFilterValue(e, colId)?.label ?? '');
      // A coluna TAREFA tem indentação da árvore (10 + nível*20) + o botão de recolher (20px),
      // que precisam entrar na largura, senão os nomes ficam cortados. Fonte maior/negrito no grupo.
      let lead = 0;
      if (colId === 'etapa') {
        lead = 30 + (e.nivel || 0) * 20;
        ctx.font = e.isGroup ? `700 12px ${fontFamily}` : `400 11px ${fontFamily}`;
      } else {
        ctx.font = `11px ${fontFamily}`;
      }
      const w = lead + ctx.measureText(text).width;
      if (w > max) max = w;
    });
    setColWidths(prev => ({ ...prev, [colId]: Math.max(50, Math.ceil(max) + 24) }));
  };

  const onColDragStart = (ev, colId) => { dragColRef.current = colId; ev.dataTransfer.effectAllowed = 'move'; };
  const onColDragOver  = (ev, colId) => {
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    const from = dragColRef.current;
    if (!from || from === colId || LISTA_FROZEN.includes(colId)) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const side = (ev.clientX - rect.left) < rect.width / 2 ? 'before' : 'after';
    setDragOverCol(prev => (prev && prev.id === colId && prev.side === side) ? prev : { id: colId, side });
  };
  const onColDrop      = (ev, targetColId) => {
    ev.preventDefault();
    const from = dragColRef.current;
    const side = dragOverCol?.side;
    dragColRef.current = null;
    setDragOverCol(null);
    if (!from || from === targetColId || LISTA_FROZEN.includes(from) || LISTA_FROZEN.includes(targetColId)) return;
    setColOrder(prev => {
      const next = [...prev];
      const fi = next.indexOf(from);
      if (fi < 0) return prev;
      next.splice(fi, 1);
      const ti = next.indexOf(targetColId);
      if (ti < 0) return prev;
      next.splice(side === 'after' ? ti + 1 : ti, 0, from);
      return next;
    });
  };

  const renderTh = (colId) => {
    const col = LISTA_COL_DEFS[colId];
    if (!col) return null;
    const isFrozen = col.frozen;
    const w = getColW(colId);
    return (
      <th key={colId}
        title={col.label}
        className={dragOverCol?.id === colId ? `drag-over-col-${dragOverCol.side}` : undefined}
        style={{
          width: w, minWidth: w,
          position: 'sticky', top: bandTop, zIndex: isFrozen ? 6 : 3,
          // Mesma promoção de camada das células congeladas do corpo (ver stickyStyle),
          // pro cabeçalho não sofrer o mesmo flash ao rolar.
          ...(isFrozen ? { left: frozenLeft[colId], willChange: 'transform', transform: 'translateZ(0)' } : {}),
          cursor: !isFrozen ? 'grab' : undefined,
          userSelect: 'none',
          textAlign: 'left',
          // Faixa opaca 1px abaixo do cabeçalho: veda a costura sub-pixel por onde o corpo aparecia rolando.
          boxShadow: '0 1px 0 0 var(--brand)',
          ...(multiSelCols.includes(colId) ? { background: 'color-mix(in srgb, white 22%, var(--brand))' } : {}),
        }}
        draggable={!isFrozen}
        title={colId === 'dep' || colId === 'succ' ? 'Número da linha (calha cinza), não o ID' : undefined}
        onClick={(ev) => { if (ev.target.closest('[data-colmenu]')) return; selectColumn(colId, ev); }}
        onContextMenu={(ev) => { if (ev.target.closest('[data-colmenu]')) return; ev.preventDefault(); setCtxMenu({ x: ev.clientX, y: ev.clientY, kind: 'col', colId }); }}
        onDragStart={!isFrozen ? (ev) => { if (ev.target.closest('[data-colmenu]')) { ev.preventDefault(); return; } onColDragStart(ev, colId); } : undefined}
        onDragOver={!isFrozen ? (ev) => onColDragOver(ev, colId) : undefined}
        onDragLeave={!isFrozen ? () => setDragOverCol(prev => prev?.id === colId ? null : prev) : undefined}
        onDragEnd={!isFrozen ? () => { dragColRef.current = null; setDragOverCol(null); } : undefined}
        onDrop={!isFrozen ? (ev) => onColDrop(ev, colId) : undefined}
      >
        <span style={{ display: 'block', paddingRight: 24, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{col.label}</span>
        <span data-colmenu
          style={{ position: 'absolute', right: 4, top: 0, bottom: 0, zIndex: 4, display: 'flex', alignItems: 'center', paddingLeft: 2, background: 'var(--brand)' }}>
          <ColumnHeaderFilterMenu
            label={col.label}
            type={resolveColType(colId, customCols)}
            activeFilter={columnFilters[colId] || null}
            sortDir={sortSpec?.colId === colId ? sortSpec.dir : null}
            onSort={(dir) => setSortSpec({ colId, dir })}
            onApplyFilter={(excluded, included) => setColumnFilters(prev => {
              if (!excluded.length) { const n = { ...prev }; delete n[colId]; return n; }
              return { ...prev, [colId]: { excluded, included } };
            })}
            onApplyCondicoes={(condicoes, juncao) => setColumnFilters(prev => ({ ...prev, [colId]: { condicoes, juncao } }))}
            getDomainCores={() => buildDomainCores(colId)}
            onApplyCor={(tipo, valor) => setColumnFilters(prev => ({ ...prev, [colId]: { cor: { tipo, valor } } }))}
            onClearFilter={() => setColumnFilters(prev => { const n = { ...prev }; delete n[colId]; return n; })}
            getDomainEntries={() => buildDomainEntries(colId)}
          />
        </span>
        <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 5, cursor: 'col-resize', zIndex: 5 }}
          draggable={false} onClick={(ev) => ev.stopPropagation()} onMouseDown={(ev) => { ev.stopPropagation(); startColResize(ev, colId); }}
          onDoubleClick={(ev) => { ev.stopPropagation(); autoFitColumn(colId); }} />
      </th>
    );
  };

  // Aplica os filtros ativos a um conjunto de linhas (`fonte`). `filtrada` usa só as visíveis; o
  // Localizar usa TODAS as tarefas (inclusive as de grupo recolhido) para poder achá-las e abrir o
  // grupo, com a mesma regra de filtro e a mesma ordem da tela.
  const filtrarLinhas = React.useCallback((fonte) => {
    const passesGlobal = buildTaskFilterPredicate({ filtroResp, filtroPreset, filtroPresetRange, filtroTaskIds, filtroTexto, filtroVinculo, vinculadoIds, etapas });
    // Com filtro ativo, o grupo-pai de quem passa fica junto (contexto da EAP), mesmo que ele
    // próprio não passe: o início de um grupo é o da primeira filha, então filtrar "início em
    // fevereiro" derrubava o grupo que começa em janeiro e deixava as filhas de fevereiro soltas.
    // Sem filtro, segue a expressão de sempre.
    const filtrando = !!(filtroResp || filtroPreset || filtroTaskIds.length || filtroTexto || filtroVinculo || Object.keys(columnFilters).length);
    const base = filtrando
      ? filtrarComAncestrais(
          showSummaryTasks ? fonte : fonte.filter(e => !e.isGroup),
          etapas,
          e => passesGlobal(e) && passesColumnFilters(e),
        )
      : fonte.filter(e => (showSummaryTasks || !e.isGroup) && passesGlobal(e) && passesColumnFilters(e));
    return applySiblingSort(base, sortSpec);
  }, [filtroResp, filtroPreset, filtroPresetRange, filtroTaskIds, filtroTexto, filtroVinculo, vinculadoIds, etapas, showSummaryTasks, columnFilters, sortSpec, passesColumnFilters]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtrada = React.useMemo(() => filtrarLinhas(visible), [filtrarLinhas, visible]);

  // ID permanente (displayId) de cada tarefa — é o que aparece na coluna "ID". Não muda quando entram
  // ou saem linhas, nem com grupo recolhido ou filtro ativo. Predecessora e Sucessora usam o número
  // da LINHA (calha cinza, linhaMapFull), que muda quando entram linhas; os vínculos são os mesmos.
  const rowNumberMap = idMapFull;
  const idToDisplayId = idMapFull;
  const fullRowNumberMap = idMapFull;
  // Número da LINHA (calha): é o que Predecessora, Sucessora e o popover de conflitos mostram.
  const numeroDaLinha = (id) => linhaMapFull[id] ?? id;
  // Busca por id em O(1) pras colunas Predecessora/Sucessora — etapas.find por vínculo, por
  // linha, no texto e no title, somava milhões de comparações a cada render da Lista.
  const etapaById = React.useMemo(() => new Map(etapas.map(e => [e.id, e])), [etapas]);

  // Conflitos de precedência (mesmo indicador do Gantt) — mantém a lista bruta pra
  // alimentar o popover que detalha cada par pred/suces em violação.
  const { ativos: conflitosAtivos, confirmados: conflitosConfirmados } = React.useMemo(() => classificarConflitos(etapas), [etapas]);

  // Virtualização (windowing) da Lista — ativa só acima de VIRT_MIN. Abaixo, renderiza
  // todas as linhas (comportamento atual). Altura variável (rowH + overrides por linha)
  // é MEDIDA de verdade via measureElement (o height do <td> funciona como min-height).
  const virtualize = filtrada.length > VIRT_MIN;
  const rowVirt = useVirtualizer({
    count: filtrada.length,
    getScrollElement: () => listaScrollRef.current,
    estimateSize: (i) => rowHeights[filtrada[i]?.id] ?? rowH,
    overscan: 24, // buffer maior: rolagem rápida (inércia) não expõe as linhas de spacer (em branco)
    getItemKey: (i) => filtrada[i]?.id ?? i,
    // Sem isso o 1º render (ao abrir a aba) não tem altura do scroll ainda, a janela vinha
    // vazia e a rede de segurança abaixo renderizava as ~1400 linhas de uma vez — era o
    // travamento ao trocar de aba. Com um retângulo inicial a janela já nasce preenchida.
    initialRect: { width: 1, height: typeof window !== 'undefined' ? window.innerHeight : 800 },
    // Voltando de outra aba a janela já nasce na posição guardada, sem piscar no topo antes de rolar.
    initialOffset: posicaoSalva?.top ?? 0,
  });
  const vItems  = rowVirt.getVirtualItems();
  // Rede de segurança: se a janela virtual ficar vazia por um instante (relayout ao editar/
  // confirmar ou ao fixar o card), reaproveita a ÚLTIMA janela válida neste frame para não
  // ficar em branco nem perder a marcação da célula; measureElement repovoa no frame
  // seguinte. Antes renderizava a lista INTEIRA (1392 linhas medidas e descartadas).
  const ultimaJanelaRef = React.useRef(null); // { ini, fim, topPad, botPad }
  let winRows, topPad, botPad;
  if (!virtualize) {
    winRows = filtrada.map((e, i) => [e, i]); topPad = 0; botPad = 0;
  } else if (vItems.length) {
    winRows = vItems.map(vi => [filtrada[vi.index], vi.index]);
    topPad  = vItems[0].start;
    botPad  = rowVirt.getTotalSize() - vItems[vItems.length - 1].end;
    ultimaJanelaRef.current = { ini: vItems[0].index, fim: vItems[vItems.length - 1].index, topPad, botPad };
  } else {
    const j = ultimaJanelaRef.current;
    const ini = j ? Math.min(j.ini, Math.max(0, filtrada.length - 1)) : 0;
    const fim = j ? Math.min(j.fim, filtrada.length - 1) : Math.min(59, filtrada.length - 1);
    winRows = filtrada.slice(ini, fim + 1).map((e, k) => [e, ini + k]);
    topPad  = j ? j.topPad : 0;
    botPad  = j ? j.botPad : 0;
  }
  // Conjunto de ids que são pai de alguém — evita o scan O(n) por linha (etapas.some(...))
  // dentro do render de cada linha, que alonga o commit e piora o branco na rolagem rápida.
  const parentIdSet = React.useMemo(
    () => new Set(etapas.map(e => e.parentId).filter(Boolean)),
    [etapas]
  );

  // ── Seleção de célula estilo planilha: copiar/colar + navegação ──────────────
  // Colunas cujo valor pode ser copiado/colado (por tipo). 'text' aceita colar de qualquer origem.
  const COPY_COLS = {
    etapa:     { kind: 'text',   get: e => e.etapa || '',                    field: 'etapa' },
    inicio:    { kind: 'date',   get: e => offsetToISO(e.inicio),            field: 'inicio' },
    fim:       { kind: 'date',   get: e => offsetToISO(taskEndDisplay(e)),   field: 'fim' },
    duracao:   { kind: 'number', get: e => String(e.dur ?? ''),             field: 'duracaoDias' },
    avanco:    { kind: 'number', get: e => String(e.avanco ?? 0),           field: 'avanco' },
    // formatNum (vírgula decimal, ponto de milhar — "441.346,23"), não String(número) cru
    // ("441346.23"): isso ia direto pra área de transferência (copiar/colar, preenchimento
    // Ctrl+D) e caía no MESMO parseBRL que já espera formato BR (colar do Excel, digitar
    // direto) — String() cru colava certo no sistema por coincidência (parseBRL removia o
    // ponto como se fosse milhar), mas colado NUM Excel de verdade aparecia com ponto em vez
    // de vírgula, fora do padrão brasileiro.
    custo:     { kind: 'number', get: e => formatNum(e.custo ?? 0),            field: 'custo' },
    custoReal: { kind: 'number', get: e => formatNum(e.custoRealizado ?? 0),   field: 'custoRealizado' },
    resp:      { kind: 'text',   get: e => e.responsavel || '',              field: 'responsavel' },
    restricao: { kind: 'date',   get: e => e.restricaoData || '',            field: 'restricao' },
    pavimento: { kind: 'text',   get: e => e.pavimento || '',                field: 'pavimento' },
    // e.isGroup ? '' : ...: mesmo branco que a célula já mostra pra grupo em todo canto da
    // Lista (duplo-clique, F2, colFilterValue) — sem isso, Ctrl+C numa linha de grupo
    // copiava o texto do vínculo antigo mesmo a célula aparecendo vazia na tela.
    dep:       { kind: 'text',   get: e => e.isGroup ? '' : formatDepList(e.dep, etapas, linhaMapFull), field: 'dep' },
    // Sucessora é derivada (vínculo reverso, gravado no `dep` de OUTRAS tarefas) — colar aqui
    // não usa applyFieldToEtapa como as demais colunas; ver applySuccEdits/applyBlockEdits.
    succ:      { kind: 'text',   get: e => e.isGroup ? '' : formatSucc(e.id),                  field: 'succ' },
    // Fator peso: em branco onde a tela mostra "—" (tarefa fora de qualquer rateio), para copiar não trazer o 1
    // padrão escondido. Vírgula decimal e sem arredondar (String, não formatNum), para copiar e colar não mudar o
    // valor. Quem pode receber é decidido em bloqueiaEdicaoEmMassa (folha, não concluída, dentro de um rateio).
    fatorPeso: { kind: 'number', get: e => pesoVale(e.id) ? String(e.fator_peso ?? 1).replace('.', ',') : '', field: 'fator_peso' },
  };
  const cellSpec = (colId) => {
    if (colId?.startsWith('cc_')) return { kind: 'text', get: e => (e.customCols || {})[colId] ?? '', field: colId };
    return COPY_COLS[colId] || null;
  };
  // Texto da célula que vai para a área de transferência (é o que o Excel cola). Coluna editável em linha de tarefa
  // mantém o valor de sempre (spec.get). Coluna calculada (Valor Total, WBS, Peso...) não tem spec e saía VAZIA, e a
  // linha de GRUPO tem números que são a soma dos filhos (Valor Real, datas, avanço), não o campo do próprio grupo:
  // nesses dois casos sai como a tela mostra. A grade interna de colar (cellClipRef.grid) segue como era.
  const textoDaCelula = (e, colId) => {
    if (!e) return '';
    const spec = cellSpec(colId);
    if (spec && !e.isGroup) return spec.get(e);
    return textoExibidoParaPlanilha(colId, colFilterValue(e, colId));
  };
  const gravarNaAreaDeTransferencia = (texto) => {
    try { navigator.clipboard?.writeText(texto)?.catch?.(() => { /* best-effort */ }); } catch { /* best-effort */ }
  };
  // Copia o RETÂNGULO selecionado (grade valores+fmt) e também as LINHAS distintas do
  // intervalo (para o Ctrl++ inserir N cópias).
  // Marching ants: retângulo tracejado animado sobre a seleção copiada (estilo Excel).
  // `soCelulaAtiva`: o pincel de formatação só copia o formato da célula ativa, então a moldura dele
  // contorna só ela; contornar o intervalo inteiro sugeriria que o intervalo todo foi copiado.
  const showMarquee = (soCelulaAtiva = false) => {
    const sc = listaScrollRef.current;
    if (!sc || !selectedCell) return;
    const a = soCelulaAtiva ? selectedCell : (selAnchor || selectedCell);
    const el1 = sc.querySelector(`td[data-ck="${a.taskId}|${a.colId}"]`);
    const el2 = sc.querySelector(`td[data-ck="${selectedCell.taskId}|${selectedCell.colId}"]`);
    if (!el1 || !el2) { setMarquee(null); return; }
    const scr = sc.getBoundingClientRect();
    const r1 = el1.getBoundingClientRect(), r2 = el2.getBoundingClientRect();
    const left   = Math.min(r1.left, r2.left)     - scr.left + sc.scrollLeft;
    const top    = Math.min(r1.top,  r2.top)      - scr.top  + sc.scrollTop;
    const right  = Math.max(r1.right, r2.right)   - scr.left + sc.scrollLeft;
    const bottom = Math.max(r1.bottom, r2.bottom) - scr.top  + sc.scrollTop;
    // `tocaCongelado`: a moldura envolve coluna fixa. As células fixas não rolam e a moldura sim, então
    // ao rolar para o lado ela não consegue acompanhá-las (ver onScroll da lista): `sl0` é o scrollLeft
    // de quando foi desenhada.
    const tocaCongelado = LISTA_FROZEN.includes(a.colId) || LISTA_FROZEN.includes(selectedCell.colId);
    setMarquee({ left, top, width: right - left, height: bottom - top, sl0: sc.scrollLeft, tocaCongelado });
  };

  // Borda direita da área congelada (calha + colunas fixas visíveis), a mesma conta do cabeçalho.
  const bordaCongelado = () => GUTTER_W + LISTA_FROZEN.filter(c => !hiddenCols.has(c)).reduce((a, c) => a + getColW(c), 0);
  // Corta da moldura a parte que rolou para baixo da área congelada (ver marqueePure.js). Direto no
  // elemento, sem setState: rolar não pode re-renderizar a Lista inteira a cada quadro.
  const recortarMarquee = () => {
    const el = marqueeRef.current, sc = listaScrollRef.current;
    if (!el || !sc || !marquee || marquee.tocaCongelado) return;
    el.style.clipPath = clipPathDoMarquee(recorteEsquerdoDoMarquee({
      scrollLeft: sc.scrollLeft, bordaCongelado: bordaCongelado(), left: marquee.left, width: marquee.width,
    }));
  };
  // Moldura nova já nasce recortada (a lista pode estar rolada para o lado na hora do Ctrl+C).
  React.useLayoutEffect(() => { recortarMarquee(); }, [marquee]); // eslint-disable-line react-hooks/exhaustive-deps

  // A moldura está em pixels do conteúdo: se as linhas ou colunas mudam de lugar ou de tamanho
  // (filtro, ordenação, recolher grupo, inserir/excluir, largura/ordem/ocultar coluna, altura de
  // linha) ela fica no lugar errado. Rolar já não a apaga, então apaga aqui. A assinatura dos ids
  // evita apagar à toa num re-render com as mesmas linhas.
  const linhasSig = React.useMemo(() => filtrada.map(x => x.id).join('|'), [filtrada]);
  React.useEffect(() => { setMarquee(null); }, [linhasSig, colOrder, hiddenCols, colWidths, rowHeights]);

  const copyCell = () => {
    if (!selectedCell) return;
    cutPendingRef.current = null; // uma cópia nova cancela um recorte pendente (mesma regra do Excel)
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    const a = selAnchor || selectedCell;
    let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
    let c1 = cols.indexOf(a.colId), c2 = cols.indexOf(selectedCell.colId);
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return;
    if (r1 > r2) [r1, r2] = [r2, r1];
    if (c1 > c2) [c1, c2] = [c2, c1];
    const grid = [];
    const textos = [];
    const rowClones = [];
    for (let r = r1; r <= r2; r++) {
      const e = etapas.find(x => x.id === rows[r]);
      if (!e) continue;
      rowClones.push(JSON.parse(JSON.stringify(e)));
      const gr = [];
      const tx = [];
      for (let c = c1; c <= c2; c++) {
        const colId = cols[c];
        const spec = cellSpec(colId);
        gr.push({ colId, value: spec ? spec.get(e) : null, kind: spec?.kind, fmt: e.fmt?.[colId] });
        tx.push(textoDaCelula(e, colId));
      }
      grid.push(gr);
      textos.push(tx);
    }
    // O texto fica guardado junto da grade: o Ctrl+V compara com ele para saber que veio daqui (cola com formatação).
    const texto = montarTextoDaGrade(textos);
    cellClipRef.current = { grid, texto };
    rowClipRef.current = rowClones; // permite Ctrl++ inserir o nº de linhas copiadas
    gravarNaAreaDeTransferencia(texto);
  };
  // Copia as células SOLTAS marcadas com Ctrl+clique (multiSelCells) — sem formato retangular
  // pra reconstruir, então sai uma lista vertical (uma célula por linha), na ordem do clique.
  // rowClipRef fica limpo: não são linhas inteiras, então Ctrl++ depois insere linha em
  // branco (comportamento de sempre sem cópia de linha pendente), não reaproveita uma cópia
  // de linha antiga que ficou no ref.
  const copyMultiSelCells = () => {
    cutPendingRef.current = null;
    const textos = [];
    const grid = multiSelCells.map(({ taskId, colId }) => {
      const e = etapas.find(x => x.id === taskId);
      const spec = cellSpec(colId);
      textos.push([textoDaCelula(e, colId)]);
      return [{ colId, value: e && spec ? spec.get(e) : null, kind: spec?.kind, fmt: e?.fmt?.[colId] }];
    });
    const texto = montarTextoDaGrade(textos);
    cellClipRef.current = { grid, texto };
    rowClipRef.current = null;
    gravarNaAreaDeTransferencia(texto);
  };
  // A cópia de LINHA (rowClipRef) existe só para o Ctrl++ inserir as linhas copiadas, e vale enquanto a
  // moldura tracejada está na tela. Colar células apaga a moldura (setMarquee(null)), então a cópia
  // de linha acaba junto: sem isto o Ctrl++ seguinte, mesmo depois de outras ações, trazia a cópia antiga
  // em vez de uma linha em branco. A grade de células (cellClipRef) fica, então o Ctrl+V continua colando
  // a mesma cópia quantas vezes for preciso. Recorte de LINHA pendente fica de fora: o Ctrl++ é quem o conclui
  // (move a linha), e depende do rowClipRef.
  const encerrarCopiaDeLinha = () => {
    if (cutPendingRef.current?.type !== 'row') rowClipRef.current = null;
  };
  // Depois de colar, a seleção vira o bloco colado (da primeira à última célula) e a tela rola até a
  // última, para a pessoa ver onde terminou o que colou. A rolagem fica num efeito (abaixo): as
  // linhas novas e o novo estado só existem depois do render que o commit da colagem provoca.
  const selecionarBlocoColado = (primeira, ultima) => {
    if (!primeira || !ultima) return;
    setMultiSelCells([]); setMultiSel([]);
    setSelAnchor(primeira); setSelectedCell(ultima); setSelectedId(primeira.taskId);
    setRolarParaCelula({ taskId: ultima.taskId, colId: ultima.colId, n: Date.now() });
  };
  // Cola o bloco a partir da célula selecionada (canto superior esquerdo), estilo Excel.
  // mode: 'all' (padrão, valores+formatação) | 'values' (só valores) | 'format' (só formatação) —
  // usado pelo submenu "Colar" (colar especial) do menu de contexto.
  const pasteCell = (mode = 'all') => {
    if (readOnly || !selectedCell) return;
    const clip = cellClipRef.current;
    if (!clip || !clip.grid) return;
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    const r0 = rows.indexOf(selectedCell.taskId);
    const c0 = cols.indexOf(selectedCell.colId);
    if (r0 < 0 || c0 < 0) return;
    const edits = [];
    const destKeys = new Set();
    // Copiou 1 célula só, mas o destino selecionado pra colar cobre várias (estilo Excel):
    // repete o mesmo valor/formatação em toda a seleção, em vez de colar só na âncora e
    // deixar o resto da seleção sem efeito nenhum.
    const clipEhUmaCelula = clip.grid.length === 1 && clip.grid[0]?.length === 1;
    const destinoAmplo = clipEhUmaCelula ? rangeCellList() : null;
    if (destinoAmplo && destinoAmplo.length > 1) {
      const cellData = clip.grid[0][0];
      destinoAmplo.forEach(({ taskId, colId }) => {
        destKeys.add(`${taskId}|${colId}`);
        const spec = cellSpec(colId);
        const compat = spec && cellData.value != null && (spec.kind === 'text' || cellData.kind == null || cellData.kind === spec.kind);
        edits.push({
          taskId, colId,
          ...(mode !== 'format' && compat ? { field: spec.field, rawValue: cellData.value } : {}),
          ...(mode !== 'values' ? { fmt: cellData.fmt || null } : {}),
        });
      });
    } else {
      clip.grid.forEach((gr, dr) => {
        const taskId = rows[r0 + dr];
        if (!taskId) return;
        gr.forEach((cellData, dc) => {
          const colId = cols[c0 + dc];
          if (!colId) return;
          destKeys.add(`${taskId}|${colId}`);
          const spec = cellSpec(colId);
          const compat = spec && cellData.value != null && (spec.kind === 'text' || cellData.kind == null || cellData.kind === spec.kind);
          edits.push({
            taskId, colId,
            ...(mode !== 'format' && compat ? { field: spec.field, rawValue: cellData.value } : {}),
            ...(mode !== 'values' ? { fmt: cellData.fmt || null } : {}), // cola a formatação da origem (limpa se origem não tinha)
          });
        });
      });
    }
    // Recorte pendente (Ctrl+X): limpa as células de origem no MESMO commit, exceto as que
    // coincidem com o destino colado (evita apagar o que acabou de colar quando as duas áreas
    // se sobrepõem).
    if (cutPendingRef.current?.type === 'cell') {
      cutPendingRef.current.cellList.forEach(({ taskId, colId }) => {
        if (destKeys.has(`${taskId}|${colId}`)) return;
        const spec = cellSpec(colId);
        if (!spec) return;
        edits.push({ taskId, colId, field: spec.field, rawValue: '', fmt: null });
      });
      cutPendingRef.current = null;
    }
    applyBlockEdits(edits);
    encerrarCopiaDeLinha();
    if (!(destinoAmplo && destinoAmplo.length > 1)) {
      const nColunas = Math.max(...clip.grid.map(gr => gr.length));
      selecionarBlocoColado(
        { taskId: rows[r0], colId: cols[c0] },
        { taskId: rows[Math.min(r0 + clip.grid.length - 1, rows.length - 1)], colId: cols[Math.min(c0 + nColunas - 1, cols.length - 1)] },
      );
    }
  };
  // Fábrica de tarefa-folha com valores padrão — usada sempre que colar precisa CRIAR uma
  // tarefa nova (grade vazia, ou colar ultrapassando o fim da lista). `base` é o array de
  // tarefas já existente + as já criadas nesta mesma operação, pra id/displayId não colidirem.
  const newLeafTask = (base, etapa) => ({
    id: nextEtapaId(base), displayId: nextDisplayId(base), etapa,
    nivel: 0, parentId: null, isGroup: false, collapsed: false,
    inicio: projectStartOffset(etapas), dur: 1, avanco: 0, status: 'upcoming',
    dep: [], milestone: false, responsavel: '',
    customCols: emptyCustomCols(customCols), custo: 0,
    restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
  });
  // O Excel sempre termina o texto copiado com uma quebra de linha depois do último valor —
  // mesmo copiando 1 célula só. Sem descartar essa linha fantasma, colar "95048,29" virava
  // duas linhas coladas (["95048,29"], [""]) e a 2ª (vazia) sobrescrevia a tarefa de BAIXO na
  // mesma coluna, apagando o valor dela. Usado por pasteExternalText e pasteCreateTasks.
  const parseGridColado = (text) => {
    const linhas = text.replace(/\r/g, '').split('\n');
    if (linhas.length > 1 && linhas[linhas.length - 1] === '') linhas.pop();
    return linhas.map(line => line.split('\t'));
  };
  // Cola texto vindo de FORA do app (Excel, outro programa etc.) — sem formatação,
  // só valores. Mesma estrutura de pasteCell(), lendo de um texto TSV em vez de cellClipRef.
  // Linhas coladas que ultrapassam o fim da lista viram tarefas NOVAS (em vez de descartadas).
  const pasteExternalText = (text) => {
    if (readOnly || !selectedCell) return;
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    const r0 = rows.indexOf(selectedCell.taskId);
    const c0 = cols.indexOf(selectedCell.colId);
    if (r0 < 0 || c0 < 0) return;
    const grid = parseGridColado(text);
    const etapaDc = cols.indexOf('etapa') - c0; // posição de 'etapa' dentro da linha colada, se houver
    const edits = [];
    const novos = [];
    grid.forEach((gr, dr) => {
      const taskId = rows[r0 + dr];
      if (taskId) {
        gr.forEach((val, dc) => {
          const colId = cols[c0 + dc];
          if (!colId) return;
          const spec = cellSpec(colId);
          if (!spec) return;
          edits.push({ taskId, colId, field: spec.field, rawValue: val });
        });
        return;
      }
      // Ultrapassou as tarefas existentes: cria uma tarefa nova pra essa linha colada,
      // em vez de descartar a informação.
      const nome = (etapaDc >= 0 && etapaDc < gr.length ? gr[etapaDc] : '').trim();
      let novo = newLeafTask([...etapas, ...novos], nome);
      gr.forEach((val, dc) => {
        const colId = cols[c0 + dc];
        // etapa já tratado acima; sucessora é derivada e não existe ainda pra ligar (tarefa nova
        // nesta mesma leva) — ignora nas duas.
        if (!colId || colId === 'etapa' || colId === 'succ') return;
        const spec = cellSpec(colId);
        if (!spec || !spec.field) return;
        novo = applyFieldToEtapa(novo, spec.field, val, [...etapas, ...novos]);
      });
      novos.push(novo);
    });
    if (!edits.length && !novos.length) return;
    // Edições em tarefas existentes + tarefas novas, num único commit (dois onCommit
    // seguidos se sobrescreveriam, já que `etapas` só atualiza no próximo render).
    const byTask = new Map();
    edits.forEach(ed => { if (!byTask.has(ed.taskId)) byTask.set(ed.taskId, []); byTask.get(ed.taskId).push(ed); });
    let reschedule = false;
    // Sucessora é derivada (grava no `dep` de OUTRAS tarefas) — separada e aplicada à parte.
    const succEdits = [];
    const recusados = []; // vínculos que fechariam ciclo (a Predecessora/Sucessora colada os descarta)
    const editadas = etapas.map(e => {
      const list = byTask.get(e.id);
      if (!list) return e;
      let ne = e;
      list.forEach(ed => {
        if (ed.field === 'succ') { succEdits.push({ taskId: ed.taskId, rawValue: ed.rawValue }); return; }
        if (bloqueiaEdicaoEmMassa(ed.field, e)) return;
        if (ed.field === 'dep') recusados.push(...depsRecusadosPorCiclo(etapas, ed.taskId, ed.rawValue));
        const antes = ne;
        ne = applyFieldToEtapa(ne, ed.field, ed.rawValue, etapas, etapas);
        if (RESCHEDULE_FIELDS.includes(ed.field) && etapaMudouParaAgendamento(antes, ne)) reschedule = true;
      });
      return ne;
    });
    let novas = [...editadas, ...novos];
    if (succEdits.length) { novas = applySuccEdits(novas, succEdits, etapas, recusados); reschedule = true; }
    onCommit(reschedule ? autoScheduleFromDeps(novas) : novas, { silent: true });
    encerrarCopiaDeLinha(); // o que veio de fora da lista torna velha qualquer cópia de linha guardada
    avisarCiclos(recusados);
    // A última linha colada pode ser uma tarefa NOVA (passou do fim da lista).
    const nColunas = Math.max(...grid.map(gr => gr.length));
    selecionarBlocoColado(
      { taskId: rows[r0], colId: cols[c0] },
      {
        taskId: r0 + grid.length - 1 < rows.length ? rows[r0 + grid.length - 1] : novos[novos.length - 1].id,
        colId: cols[Math.min(c0 + nColunas - 1, cols.length - 1)],
      },
    );
  };
  // Cola criando tarefas NOVAS a partir do zero (grade sem nenhuma linha ainda, ou nenhuma
  // seleção) — uma tarefa por linha colada, mapeando as colunas na mesma ordem/campo que
  // pasteExternalText usa, só que a partir de 'etapa' (não há coluna selecionada como âncora).
  const pasteCreateTasks = (text) => {
    if (readOnly) return;
    const grid = parseGridColado(text);
    const cols = visibleColIds();
    const c0 = cols.indexOf('etapa');
    if (c0 < 0) return;
    const novos = [];
    grid.forEach((row) => {
      const nome = (row[0] ?? '').trim(); // primeira coluna colada cai em 'etapa' (cols[c0])
      if (!nome) return; // ignora linha totalmente em branco
      let novo = newLeafTask([...etapas, ...novos], nome);
      row.forEach((val, dc) => {
        if (dc === 0) return; // já usado como nome
        const colId = cols[c0 + dc];
        // sucessora é derivada e não há como ligar a tarefas que ainda não existem: ignora.
        if (!colId || colId === 'succ') return;
        const spec = cellSpec(colId);
        if (!spec || !spec.field) return;
        novo = applyFieldToEtapa(novo, spec.field, val, [...etapas, ...novos]);
      });
      novos.push(novo);
    });
    if (!novos.length) return;
    onCommit([...etapas, ...novos], { silent: true });
    setSelectedId(novos[0].id);
    const nColunas = Math.max(...grid.map(row => row.length));
    selecionarBlocoColado(
      { taskId: novos[0].id, colId: cols[c0] },
      { taskId: novos[novos.length - 1].id, colId: cols[Math.min(c0 + nColunas - 1, cols.length - 1)] },
    );
  };
  // Colar (Ctrl+V), via evento nativo `paste` — cobre tanto colar interno (Ctrl+C dentro
  // do app, preserva formatação) quanto externo (Excel/outro programa, só valores).
  const handlePasteEvent = (ev) => {
    if (readOnly) return;
    const tag = ev.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return; // deixa o navegador colar no input
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    // Sem NENHUMA tarefa ainda: nada a selecionar, cria tarefas novas a partir do texto colado.
    if (!etapas.length) { ev.preventDefault(); pasteCreateTasks(text); return; }
    if (!selectedCell && !selectedId) return;
    ev.preventDefault();
    const clip = cellClipRef.current;
    // O texto gravado no Ctrl+C (clip.texto) inclui as colunas calculadas, que a grade interna não leva.
    const internalText = clip?.grid ? (clip.texto ?? null) : null;
    // Limpa a moldura tracejada (marching ants) do recorte/cópia ao colar — senão ela
    // fica "presa" na posição antiga na tela mesmo depois do colar concluído, porque só
    // o atalho Ctrl++ limpava (ver handleListKeyDown).
    if (selectedCell && mesmoTextoCopiado(internalText, text)) { pasteCell(); setMarquee(null); return; } // veio de um Ctrl+C interno recente
    if (!selectedCell) { pasteRow(); setMarquee(null); return; }
    pasteExternalText(text);
    setMarquee(null);
  };
  // Fundo do cabeçalho FIXO. O <thead> em si rola junto com o conteúdo (só os <th> são sticky), então o rect
  // dele só vale com o scroll no topo; com a lista rolada ele sobe para fora da tela e a linha escondida
  // sob o cabeçalho nunca parecia "fora". O rect dos <th> fica preso logo abaixo do topo do container.
  const fundoCabecalho = (sc, scRect) => {
    const th = sc.querySelector('thead tr:last-child th');
    return th ? th.getBoundingClientRect().bottom : scRect.top;
  };
  // Rola a linha em foco para dentro da área visível, respeitando o cabeçalho fixo.
  // `centralizar`: o cursor tinha saído da tela (o usuário rolou com o mouse) — como no Excel, o destino
  // vai para o meio da área útil em vez de colar na borda (ver origemForaDaVista).
  const scrollRowIntoView = (taskId, centralizar = false) => {
    const sc = listaScrollRef.current;
    if (!sc) return;
    const tr = sc.querySelector(`tr[data-taskid="${CSS.escape(String(taskId))}"]`);
    if (!tr) {
      // Fora da janela virtual: a linha não está no DOM. Rola por índice.
      // 'center' garante que o alvo caia claramente abaixo do cabeçalho fixo
      // (evita parar parcialmente sob o thead sticky).
      const idx = filtrada.findIndex(x => x.id === taskId);
      if (idx >= 0) rowVirt.scrollToIndex(idx, { align: 'center' });
      return;
    }
    const scRect = sc.getBoundingClientRect();
    const trRect = tr.getBoundingClientRect();
    const headBottom = fundoCabecalho(sc, scRect);
    // Antes de o card "pinar" (ver listaPinned em Cronograma.jsx), sua altura já é
    // ~100vh mas ele começa mais abaixo na página — o fundo do container fica fora da
    // janela visível. Comparar contra esse fundo invisível nunca dispara o scroll a
    // tempo: a célula ativa "some" abaixo da dobra antes de o container perceber que
    // precisa rolar. Usa o menor entre o fundo do container e o fundo da JANELA.
    const bottomVisivel = Math.min(scRect.bottom, window.innerHeight);
    if (centralizar) {
      // O navegador limita o scrollTop nos extremos, então a 1ª e a última linha não rolam além do fim.
      sc.scrollTop += (trRect.top + trRect.height / 2) - (headBottom + bottomVisivel) / 2;
      return;
    }
    if (trRect.top < headBottom) sc.scrollTop -= (headBottom - trRect.top);
    else if (trRect.bottom > bottomVisivel) sc.scrollTop += (trRect.bottom - bottomVisivel);
  };
  // Largura da faixa congelada à esquerda (calha de número + colunas fixas): faz o papel do thead no eixo horizontal.
  const larguraCongelada = () => GUTTER_W + LISTA_FROZEN.filter(c => !hiddenCols.has(c)).reduce((a, c) => a + getColW(c), 0);
  // Rola a coluna em foco para dentro da área visível horizontalmente — irmã de
  // scrollRowIntoView, mesmo raciocínio no eixo horizontal: a faixa de colunas
  // congeladas (sticky, LISTA_FROZEN + calha de número) faz o papel do thead fixo.
  const scrollColIntoView = (taskId, colId, centralizar = false) => {
    const sc = listaScrollRef.current;
    if (!sc || LISTA_FROZEN.includes(colId)) return; // congelada: sempre visível, nunca precisa rolar
    const td = sc.querySelector(`td[data-ck="${taskId}|${colId}"]`);
    if (!td) return;
    const scRect = sc.getBoundingClientRect();
    const tdRect = td.getBoundingClientRect();
    const leftBound = scRect.left + larguraCongelada();
    if (centralizar) {
      sc.scrollLeft += (tdRect.left + tdRect.width / 2) - (leftBound + scRect.right) / 2;
      return;
    }
    if (tdRect.left < leftBound) sc.scrollLeft -= (leftBound - tdRect.left);
    else if (tdRect.right > scRect.right) sc.scrollLeft += (tdRect.right - scRect.right);
  };
  // Antes de mover a seleção pelo teclado: a célula ativa ainda aparece na janela? Se o usuário a perdeu de
  // vista (rolou com o mouse), o destino é centralizado como no Excel; se ainda aparece, segue a rolagem
  // mínima — andar linha a linha não pode dar pulo. Eixos separados: pode ter rolado só em um deles.
  // Sem a linha no DOM (janela virtual) não há como medir a coluna, então ela não é centralizada.
  const origemForaDaVista = (cell) => {
    const sc = listaScrollRef.current;
    if (!sc || !cell) return { linha: false, coluna: false };
    const scRect = sc.getBoundingClientRect();
    const tr = sc.querySelector(`tr[data-taskid="${CSS.escape(String(cell.taskId))}"]`);
    if (!tr) return { linha: true, coluna: false };
    const trRect = tr.getBoundingClientRect();
    const headBottom = fundoCabecalho(sc, scRect);
    const bottomVisivel = Math.min(scRect.bottom, window.innerHeight);
    const linha = trRect.bottom <= headBottom || trRect.top >= bottomVisivel;
    let coluna = false;
    const td = LISTA_FROZEN.includes(cell.colId) ? null : sc.querySelector(`td[data-ck="${cell.taskId}|${cell.colId}"]`);
    if (td) {
      const tdRect = td.getBoundingClientRect();
      coluna = tdRect.right <= scRect.left + larguraCongelada() || tdRect.left >= scRect.right;
    }
    return { linha, coluna };
  };
  // Rola até a última célula colada (ver selecionarBlocoColado). Roda depois do render do commit, com a
  // lista e as linhas novas já atualizadas; confere de novo se a linha ainda não estava na janela virtual.
  React.useEffect(() => {
    if (!rolarParaCelula) return;
    const { taskId, colId } = rolarParaCelula;
    const rolar = (restam) => {
      scrollRowIntoView(taskId);
      scrollColIntoView(taskId, colId);
      if (restam <= 0) return;
      setTimeout(() => {
        const sc = listaScrollRef.current;
        if (sc && !sc.querySelector(`tr[data-taskid="${CSS.escape(String(taskId))}"]`)) rolar(restam - 1);
      }, 150);
    };
    requestAnimationFrame(() => rolar(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rolarParaCelula]);
  // Mudou o filtro (aplicou ou removeu) ou a ordenação: a seleção fica onde estava e a tela rola até ela.
  // Sem isso, tirar o filtro devolvia as linhas escondidas e o scroll ficava no mesmo ponto: a célula
  // selecionada continuava selecionada, mas fora da tela (e fora da janela virtual, nem existia no DOM).
  // Se o filtro novo esconde a tarefa selecionada, a seleção só espera: volta a aparecer ao limpar o filtro.
  const assinaturaFiltro = JSON.stringify([columnFilters, filtroResp, filtroPreset, filtroPresetRange, filtroTaskIds, filtroTexto, filtroVinculo, sortSpec]);
  const assinaturaFiltroRef = React.useRef(assinaturaFiltro);
  React.useEffect(() => {
    if (assinaturaFiltroRef.current === assinaturaFiltro) return;   // 1ª montagem: nada mudou
    assinaturaFiltroRef.current = assinaturaFiltro;
    const alvo = selectedCell?.taskId ?? selectedId;
    if (alvo == null || !filtrada.some(e => e.id === alvo)) return;
    // Com a janela virtual (lista grande) a linha pode não existir no DOM no 1º quadro: rola por índice e
    // confere de novo logo depois, até 3 vezes, em vez de confiar num único scroll.
    const rolar = (restam) => {
      scrollRowIntoView(alvo);
      if (selectedCell) scrollColIntoView(selectedCell.taskId, selectedCell.colId);
      if (restam <= 0) return;
      setTimeout(() => {
        const sc = listaScrollRef.current;
        if (sc && !sc.querySelector(`tr[data-taskid="${CSS.escape(String(alvo))}"]`)) rolar(restam - 1);
      }, 150);
    };
    requestAnimationFrame(() => rolar(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinaturaFiltro]);
  // Publica a seleção atual para o Cronograma guardá-la junto de cada ação do histórico (o commit lê
  // selecaoRef.current); ao desmontar limpa, senão uma ação feita no Gantt herdaria seleção velha.
  React.useEffect(() => {
    if (selecaoRef) selecaoRef.current = { selectedCell, selAnchor, selectedId, multiSel, multiSelCells };
  });
  React.useEffect(() => () => { if (selecaoRef) selecaoRef.current = null; }, [selecaoRef]);
  // Tira os filtros da Lista (todos menos a ordenação, que não esconde linha). Usado ao mostrar uma tarefa
  // escondida (foco "revelar") e pelo "Limpar filtros" do ribbon, que acrescenta a ordenação.
  const limparFiltrosDaLista = () => {
    setFiltroResp('');
    setFiltroPreset?.(''); setFiltroPresetRange?.({ de: '', ate: '' }); setFiltroTaskIds?.([]);
    setFiltroTexto?.(''); setFiltroVinculo?.('');
    setColumnFilters({});
  };
  const filtrosDaListaAtivos = !!(filtroResp || filtroPreset || filtroTaskIds.length || filtroTexto || filtroVinculo || Object.keys(columnFilters).length);

  // Distância (px) entre o centro da linha e o centro da área útil da lista (entre o fundo do cabeçalho fixo e
  // o fundo visível, a mesma conta de scrollRowIntoView). null = a linha não está no DOM (janela virtual).
  const desvioDoCentro = (taskId) => {
    const sc = listaScrollRef.current;
    const tr = sc?.querySelector(`tr[data-taskid="${CSS.escape(String(taskId))}"]`);
    if (!sc || !tr) return null;
    const scRect = sc.getBoundingClientRect();
    const trRect = tr.getBoundingClientRect();
    return (trRect.top + trRect.height / 2) - (fundoCabecalho(sc, scRect) + Math.min(scRect.bottom, window.innerHeight)) / 2;
  };
  // Centraliza a linha no meio da área útil, não só "para dentro da tela". A lista é virtualizada: com a linha
  // fora do DOM a rolagem é por índice e usa a altura ESTIMADA, e as linhas acima, ao serem medidas, empurram o
  // destino. Por isso repete (poucas vezes) até a linha existir e o desvio ficar pequeno. Nas pontas da lista
  // o navegador limita a rolagem e o desvio não zera: o limite de tentativas encerra.
  const centralizarLinha = (taskId, restam = 5) => {
    scrollRowIntoView(taskId, true);
    // Ao rolar por índice o virtualizador segue "reconciliando" por até 5 s com a fórmula DELE de centro
    // (que ignora o cabeçalho fixo): se as linhas medidas deslocam o alvo, ele puxa a lista de volta depois
    // de já estarmos centralizados (medido: ~29px, 1 s depois, com o grupo recém-aberto). Rolar por offset
    // para a posição atual troca esse alvo e encerra o ajuste interno dele.
    const assentar = () => { const sc = listaScrollRef.current; if (sc) rowVirt.scrollToOffset(sc.scrollTop); };
    if (restam <= 0) { assentar(); return; }
    setTimeout(() => {
      const desvio = desvioDoCentro(taskId);
      if (desvio === null || Math.abs(desvio) > 3) centralizarLinha(taskId, restam - 1);
      else assentar();
    }, 120);
  };

  // Foco "revelar" (duplo clique numa tarefa da Medição ou numa predecessora/sucessora do painel de Detalhes,
  // ver irParaTarefa): a tarefa pode estar escondida por grupo recolhido ou
  // por filtro. Cada passo corrige uma causa (proximoPassoFoco, que não deixa repetir o mesmo passo) e o efeito
  // de `filtrada` volta aqui quando a lista muda, para o passo seguinte. Os grupos abrem como no "Localizar"
  // (silencioso e fora do histórico). Se o commit for barrado (cronograma do aparelho, conflito de versão) a
  // lista não muda e nada reavisa: o relógio chama de novo, com `abriu`/`limpou` já marcados, até desistir.
  const alvoFocoRef = React.useRef(null); // { id, abriu, limpou, timer }
  const avancarFocoRef = React.useRef(null);
  const encerrarFoco = () => {
    const a = alvoFocoRef.current;
    if (a?.timer) clearTimeout(a.timer);
    alvoFocoRef.current = null;
  };
  const aguardarListaMudar = (a) => {
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => avancarFocoRef.current?.(), 1200);
  };
  const avancarFoco = () => {
    const a = alvoFocoRef.current;
    if (!a) return;
    const existe = etapas.some(e => e.id === a.id);
    const passo = proximoPassoFoco({
      existe,
      visivel: filtrada.some(e => e.id === a.id),
      gruposRecolhidos: ancestraisRecolhidos(etapas, a.id).length,
      filtrosAtivos: filtrosDaListaAtivos,
      abriu: a.abriu,
      limpou: a.limpou,
    });
    if (passo === 'abrir') {
      a.abriu = true;
      const abrir = new Set(ancestraisRecolhidos(etapas, a.id));
      onCommit(etapas.map(e => (abrir.has(e.id) ? { ...e, collapsed: false } : e)), { silent: true, skipHistory: true });
      setNivelEstruturaValue('');
      aguardarListaMudar(a);
    } else if (passo === 'limpar') {
      a.limpou = true;
      limparFiltrosDaLista();
      toast('Filtros da Lista removidos para mostrar a tarefa', { tone: 'neutral', icon: 'alert' });
      aguardarListaMudar(a);
    } else if (passo === 'rolar') {
      encerrarFoco();
      // Linha INTEIRA selecionada, no mesmo formato do clique na calha (primeira à última coluna visível):
      // quem veio da Medição quer ver a tarefa inteira em destaque, não só a célula do nome. Sem
      // scrollColIntoView de propósito: a célula ativa fica na última coluna e rolar até ela jogaria a
      // tabela para a direita.
      const cols = visibleColIds();
      if (cols.length) {
        setSelAnchor({ taskId: a.id, colId: cols[0] });
        setSelectedCell({ taskId: a.id, colId: cols[cols.length - 1] });
      } else {
        const cell = { taskId: a.id, colId: 'etapa' };
        setSelectedCell(cell); setSelAnchor(cell);
      }
      setSelectedId(a.id);
      // Sem sobra de seleção anterior somando com a linha nova (selectedRowIds junta tudo).
      setMultiSel([]); setMultiSelCols([]); setMultiSelCells([]);
      // Foco na grade, como depois de clicar na calha: setas, Ctrl+C e Delete já valem para a linha.
      listaScrollRef.current?.focus?.({ preventScroll: true });
      // Depois do render da seleção, com a lista já no DOM.
      requestAnimationFrame(() => centralizarLinha(a.id));
    } else {
      encerrarFoco();
      if (existe) toast('A tarefa continua escondida na Lista. Abra o grupo ou limpe os filtros para vê-la.', { tone: 'warning', icon: 'alert-triangle' });
    }
  };
  avancarFocoRef.current = avancarFoco;
  // Vai até uma tarefa: mostra se estiver escondida, seleciona a linha inteira e centraliza. Serve ao foco
  // vindo de fora (duplo clique na Medição) e ao duplo clique numa predecessora/sucessora do painel de Detalhes,
  // que são o mesmo pedido, só que feito de dentro da Lista.
  const irParaTarefa = (id) => {
    if (!id) return;
    encerrarFoco();
    alvoFocoRef.current = { id, abriu: false, limpou: false, timer: null };
    avancarFoco();
  };
  // ANTES do efeito de foco (a ordem importa): na montagem este não faz nada, porque o pedido ainda não existe;
  // o efeito do foco o cria e dá o 1º passo sozinho. Invertida, o passo rodaria duas vezes na montagem.
  React.useEffect(() => { if (alvoFocoRef.current) avancarFoco(); }, [filtrada]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => () => encerrarFoco(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Foco externo (undo/redo, "Editar tarefa", duplo clique na Medição): seleciona a tarefa e rola até ela (a
  // Medição seleciona a LINHA inteira; os demais, só a célula do nome). Com
  // `selecao` (undo/redo de uma ação feita na Lista) devolve a seleção inteira daquela ação: as mesmas células,
  // soltas ou em intervalo, e rola até a célula ativa. Com `revelar` (Medição) a tarefa também é mostrada se
  // estiver escondida e fica no meio da tela (ver avancarFoco).
  React.useEffect(() => {
    if (!focusTaskId?.id) return;
    if (focusTaskId.revelar) {
      irParaTarefa(focusTaskId.id);
      return;
    }
    const alvo = etapas.find(e => e.id === focusTaskId.id);
    const sel = focusTaskId.selecao;
    const existe = (id) => etapas.some(e => e.id === id);
    const selValida = sel?.selectedCell && existe(sel.selectedCell.taskId);
    if (!alvo && !selValida) return;
    requestAnimationFrame(() => {
      if (selValida) {
        setMultiSelCols([]);
        setSelectedCell(sel.selectedCell);
        setSelAnchor(sel.selAnchor && existe(sel.selAnchor.taskId) ? sel.selAnchor : sel.selectedCell);
        setSelectedId(sel.selectedId != null && existe(sel.selectedId) ? sel.selectedId : null);
        setMultiSel((sel.multiSel || []).filter(existe));
        setMultiSelCells((sel.multiSelCells || []).filter(c => existe(c.taskId)));
        scrollRowIntoView(sel.selectedCell.taskId);
        scrollColIntoView(sel.selectedCell.taskId, sel.selectedCell.colId);
        return;
      }
      const cell = { taskId: alvo.id, colId: 'etapa' };
      setSelectedCell(cell); setSelAnchor(cell); setSelectedId(alvo.id);
      scrollRowIntoView(alvo.id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTaskId?.nonce]);
  const moveSelCell = (key, extend) => {
    const rows = filtrada.map(x => x.id);
    const cols = [
      ...colOrder.filter(c => !hiddenCols.has(c)),
      ...customCols.filter(c => !hiddenCols.has(c.id)).map(c => c.id),
    ];
    let r = rows.indexOf(selectedCell.taskId);
    let c = cols.indexOf(selectedCell.colId);
    if (r < 0 || c < 0) return;
    // Seta pra baixo na última tarefa real: desce para a 1ª linha em branco do rodapé
    // (fora do modelo de célula — segue seu próprio fluxo de foco via <input>).
    if (key === 'ArrowDown' && r === rows.length - 1 && !extend && blankFirstRef.current) {
      blankFirstRef.current.focus();
      return;
    }
    if (key === 'ArrowUp')    r = Math.max(0, r - 1);
    if (key === 'ArrowDown')  r = Math.min(rows.length - 1, r + 1);
    if (key === 'ArrowLeft')  c = Math.max(0, c - 1);
    if (key === 'ArrowRight') c = Math.min(cols.length - 1, c + 1);
    const next = { taskId: rows[r], colId: cols[c] };
    const fora = origemForaDaVista(selectedCell); // medir ANTES de mover: depois o DOM já é do destino
    setSelectedCell(next);
    scrollRowIntoView(next.taskId, fora.linha);
    scrollColIntoView(next.taskId, next.colId, fora.coluna);
    if (extend) return;                       // Shift+seta: estende o intervalo (âncora fica)
    setSelAnchor(next);                        // seta sem shift: colapsa o intervalo
    setSelectedId(rows[r]);                    // linha atual acompanha para as ações da barra
  };
  // Avança a seleção uma linha para baixo (mesma coluna), estilo Excel, SEM cair no
  // input de "Nova tarefa" (na última linha mantém a seleção) — evita travar a grade.
  const advanceCellDown = (fromCell) => {
    if (!fromCell) return;
    const rows = filtrada.map(x => x.id);
    const r = rows.indexOf(fromCell.taskId);
    if (r < 0 || r >= rows.length - 1) return; // última linha: não move, não foca o branco
    const next = { taskId: rows[r + 1], colId: fromCell.colId };
    const fora = origemForaDaVista(fromCell);
    setSelectedCell(next); setSelAnchor(next); setSelectedId(rows[r + 1]);
    scrollRowIntoView(next.taskId, fora.linha);
    // Só rola a coluna se ela também saiu de vista: com o cursor visível o Enter nunca mexeu na horizontal.
    if (fora.coluna) scrollColIntoView(next.taskId, next.colId, true);
  };
  // Ao sair da edição de uma célula (EditableCell): refoca a grade e, se confirmou com
  // Enter, desce a célula ativa uma linha (estilo Excel).
  const exitEdit = (via, valor) => {
    listaScrollRef.current?.focus?.({ preventScroll: true });
    if (via === 'enter') advanceCellDown(selectedCell);
    // Ctrl+Enter (estilo Excel): preenche o intervalo com o valor digitado e fica onde está, sem descer.
    // selectedCell é a célula que estava em edição (ver celulaDeEdicao).
    else if (via === 'ctrl-enter' && selectedCell) preencherSelecao(selectedCell.colId, valor);
  };
  // ── Copiar/inserir LINHA (quando uma linha está selecionada, sem célula) ─────
  const copyRow = (idOverride) => {
    const id = idOverride ?? selectedId;
    if (!id) return;
    cutPendingRef.current = null; // uma cópia nova cancela um recorte pendente (mesma regra do Excel)
    const e = etapas.find(x => x.id === id);
    if (!e) return;
    rowClipRef.current = [JSON.parse(JSON.stringify(e))]; // array (uma linha)
  };
  // position: 'above' (padrão, atalho Ctrl++ normal) ou 'below' (usado pelo Ctrl++ na linha
  // em branco do rodapé, pra colar/inserir depois da última tarefa real).
  const pasteRow = (idOverride, position = 'above') => {
    const id = idOverride ?? selectedId;
    if (readOnly || !id) return;
    const idx = etapas.findIndex(x => x.id === id);
    if (idx < 0) return;
    const ref = etapas[idx];
    const clips = rowClipRef.current;
    if (clips && clips.length) {
      if (cutPendingRef.current?.type === 'row') {
        // Recortar+colar MOVE a(s) linha(s) original(is) pra nova posição — mantém id,
        // displayId, dep (predecessora), pavimento, formatação, tudo. Clonar com id novo
        // (como no copiar/colar) quebraria a própria predecessora da linha movida E a
        // de qualquer outra tarefa que apontava pro id antigo dela como predecessora
        // (a sucessora ficaria "órfã", apontando pra um id que não existe mais).
        const cutIds = new Set(cutPendingRef.current.ids);
        if (cutIds.has(id)) { // colou em cima de uma das linhas recortadas: no-op
          cutPendingRef.current = null;
          rowClipRef.current = null;
          return;
        }
        // Destino dentro do que foi recortado (ex.: grupo recortado e colado sobre um filho
        // dele): a linha viraria descendente de si mesma e o cronograma ficaria com ciclo.
        if (destinoNaSubarvoreDoRecorte(etapas, cutIds, id)) {
          cutPendingRef.current = null;
          rowClipRef.current = null;
          toast('Não dá para colar um grupo dentro dele mesmo. Escolha uma linha fora dele e recorte de novo.', { tone: 'warning', icon: 'alert-triangle' });
          return;
        }
        const moving = etapas.filter(e => cutIds.has(e.id))
          .map(e => ({ ...e, nivel: ref.nivel, parentId: ref.parentId }));
        const rest = etapas.filter(e => !cutIds.has(e.id));
        const restIdx = rest.findIndex(e => e.id === id);
        const cutOff = position === 'below' ? restIdx + 1 : restIdx;
        const novas = [...rest.slice(0, cutOff), ...moving, ...rest.slice(cutOff)];
        onCommit(novas, { silent: true });
        // Limpa a seleção de célula/intervalo antiga (ver mesmo ajuste em insertBlankRows) —
        // senão ela soma com a linha nova em selectedRowIds() e o próximo Ctrl++ mexe em 2 linhas.
        setSelectedCell(null); setSelAnchor(null); setMultiSel([]);
        setSelectedId(moving[0]?.id ?? id);
        rowClipRef.current = null;
        cutPendingRef.current = null;
        return;
      }
      // Copiar+colar: insere N CÓPIAS (uma por linha copiada) acima (ou abaixo) da linha
      // selecionada, estilo Excel — id/displayId novos e dep zerado (a cópia não deve
      // arrastar sozinha a mesma predecessora do original sem o usuário decidir isso).
      let base = [...etapas];
      const clones = clips.map(src => {
        const clone = {
          ...JSON.parse(JSON.stringify(src)),
          id: nextEtapaId(base),
          displayId: nextDisplayId(base),
          dep: [],
          isGroup: false,
          collapsed: false,
          nivel: ref.nivel,
          parentId: ref.parentId,
          customCols: { ...emptyCustomCols(customCols), ...(src.customCols || {}) },
        };
        base = [...base, clone]; // garante ids/displayIds únicos incrementais
        return clone;
      });
      let novas = [...etapas];
      novas.splice(position === 'below' ? idx + 1 : idx, 0, ...clones);
      onCommit(novas, { silent: true });
      // Limpa a seleção de célula/intervalo antiga (ver mesmo ajuste em insertBlankRows) —
      // senão ela soma com a linha nova em selectedRowIds() e o próximo Ctrl++ mexe em 2 linhas.
      setSelectedCell(null); setSelAnchor(null); setMultiSel([]);
      setSelectedId(clones[0].id);
      rowClipRef.current = null; // cópia de uso único
    } else {
      // Nada copiado: insere N linhas em branco (N = nº de linhas do intervalo, ou 1)
      const n = Math.max(1, new Set(rangeCellList().map(x => x.taskId)).size);
      insertBlankRows(id, position, n);
    }
  };
  // Recortar (Ctrl+X): marca a origem para ser limpa/removida no PRÓXIMO colar bem-sucedido
  // (ver pasteCell/pasteRow). Uma nova cópia/recorte, ou Escape, cancela o recorte pendente
  // sem apagar nada — igual ao Excel.
  // rowIdOverride: usado pelo menu de contexto para recortar a linha CLICADA quando não há
  // seleção de célula ativa (o botão direito não altera a seleção corrente — mesmo motivo
  // pelo qual "Copiar"/"Colar" do menu de contexto recebem `ctxMenu.taskId`).
  //
  // ATENÇÃO: clicar na CALHA (o jeito normal de selecionar uma linha inteira) TAMBÉM seta
  // `selectedCell` (um intervalo cobrindo da 1ª à última coluna) — não dá pra usar
  // `!!selectedCell` sozinho pra decidir "célula" vs "linha inteira", senão recortar uma
  // linha selecionada pela calha cai no ramo de célula e o Ctrl++/Colar duplica a linha em
  // vez de mover (a limpeza da origem só existe no ramo de linha). Por isso o critério aqui
  // é `isWholeRowSelection()`, o mesmo já usado pelo Delete/Shift+Espaço.
  const cutSelection = (rowIdOverride) => {
    if (readOnly) return;
    if (rowIdOverride != null) {
      copyRow(rowIdOverride);
      cutPendingRef.current = { type: 'row', ids: [rowIdOverride] };
    } else if (selectedCell && isWholeRowSelection()) {
      copyCell(); // já clona a(s) linha(s) inteira(s) do intervalo em rowClipRef
      cutPendingRef.current = { type: 'row', ids: (rowClipRef.current || []).map(r => r.id) };
    } else if (selectedCell) {
      copyCell();
      cutPendingRef.current = { type: 'cell', cellList: rangeCellList() };
    } else {
      copyRow();
      cutPendingRef.current = { type: 'row', ids: selectedId != null ? [selectedId] : [] };
    }
    showMarquee();
  };
  // Decide entre colar célula-a-célula (paste-special) ou inserir/mover a linha inteira,
  // usado por todo botão/menu "Colar" (ribbon, menu de contexto e seu submenu). Um recorte
  // de LINHA pendente sempre vai para pasteRow — é o único caminho que sabe limpar a
  // origem —, mesmo que a seleção atual no momento de colar seja uma célula específica.
  const pasteSmart = (mode, rowIdOverride) => {
    const recorteDeLinha = cutPendingRef.current?.type === 'row';
    if (!recorteDeLinha && selectedCell && !isWholeRowSelection() && cellClipRef.current?.grid) {
      pasteCell(mode);
    } else {
      pasteRow(rowIdOverride);
    }
    // Limpa a moldura tracejada do recorte/cópia — botão/menu "Colar" é outro caminho
    // que não passava por aqui (só o atalho Ctrl++ limpava, ver handleListKeyDown).
    setMarquee(null);
  };

  // ── Formatação de célula/linha (compartilhada, salva no JSON do cronograma) ──
  // key = colId (formata a célula) ou '__row' (formata a linha inteira)
  const handleCellFormat = (taskId, key, patch) => {
    const novas = etapas.map(e => {
      if (e.id !== taskId) return e;
      const prevFmt = e.fmt || {};
      const prevKey = prevFmt[key] || {};
      const nextKey = { ...prevKey, ...patch };
      // remove chaves vazias/false para não inchar o JSON
      Object.keys(nextKey).forEach(k => {
        if (nextKey[k] === null || nextKey[k] === undefined || nextKey[k] === false || nextKey[k] === '') delete nextKey[k];
      });
      const nextFmt = { ...prevFmt, [key]: nextKey };
      if (Object.keys(nextKey).length === 0) delete nextFmt[key];
      return { ...e, fmt: nextFmt };
    });
    onCommit(novas, { silent: true });
  };
  // fmt efetivo de uma célula: linha (__row) sobrescrita pela célula (colId)
  const effFmt = (e, colId) => ({ ...(e?.fmt?.__row || {}), ...(e?.fmt?.[colId] || {}) });
  // Converte o alinhamento (fmt.align) em justifyContent, pras células com layout flex interno
  // (texto puro já usa fmtToCss/textAlign no <td> — essas precisam do próprio flex).
  const alignJC = (a) => a === 'center' ? 'center' : a === 'right' ? 'flex-end' : 'flex-start';
  // alvo atual: colunas multi-selecionadas (Ctrl+clique no cabeçalho) senão célula, senão a linha
  const fmtTarget = () => {
    if (multiSelCols.length) {
      const rows = filtrada.map(x => x.id);
      if (!rows.length) return null;
      return { taskId: rows[0], key: multiSelCols[0] };
    }
    if (selectedCell) return { taskId: selectedCell.taskId, key: selectedCell.colId };
    if (selectedId)   return { taskId: selectedId, key: '__row' };
    return null;
  };
  // Colunas visíveis na ordem atual (para calcular o retângulo de seleção)
  const visibleColIds = () => [
    ...colOrder.filter(c => !hiddenCols.has(c)),
    ...customCols.filter(c => !hiddenCols.has(c.id)).map(c => c.id),
  ];
  // Lista de células do intervalo (retângulo entre âncora e foco); ignora colunas-pegada
  // Seleciona a COLUNA inteira (todas as linhas visíveis) — reaproveita o range de seleção,
  // então a coluna fica selecionada/formatável/pintável como no Excel.
  const selectColumn = (colId, ev) => {
    const rows = filtrada.map(x => x.id);
    if (!rows.length) return;
    if (ev?.ctrlKey || ev?.metaKey) {
      setMultiSelCols(cols => cols.includes(colId) ? cols.filter(c => c !== colId) : [...cols, colId]);
      listaScrollRef.current?.focus?.({ preventScroll: true });
      return;
    }
    setMultiSelCols([colId]); // já conta como selecionada — um Ctrl+clique seguinte soma a partir dela
    if (multiSelCells.length) setMultiSelCells([]);
    setSelAnchor({ taskId: rows[0], colId });
    setSelectedCell({ taskId: rows[rows.length - 1], colId });
    setSelectedId(null);
    setMultiSel([]);
    listaScrollRef.current?.focus?.({ preventScroll: true });
  };

  // Seleciona a tabela inteira (clique na célula-canto da calha, estilo Excel).
  const selectAll = () => {
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    if (!rows.length || !cols.length) return;
    setSelAnchor({ taskId: rows[0], colId: cols[0] });
    setSelectedCell({ taskId: rows[rows.length - 1], colId: cols[cols.length - 1] });
    setSelectedId(rows[0]);
    setMultiSel([]);
    if (multiSelCells.length) setMultiSelCells([]);
    listaScrollRef.current?.focus?.({ preventScroll: true });
  };

  // Conjunto de linhas atualmente selecionadas (intervalo de células + multi-seleção + linha ativa).
  const selectedRowIds = () => {
    const ids = new Set();
    if (selectedCell) {
      const rows = filtrada.map(x => x.id);
      const a = selAnchor || selectedCell;
      let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
      if (r1 >= 0 && r2 >= 0) { if (r1 > r2) [r1, r2] = [r2, r1]; for (let r = r1; r <= r2; r++) ids.add(rows[r]); }
    }
    multiSel.forEach(id => ids.add(id));
    if (selectedId != null) ids.add(selectedId);
    return ids;
  };

  // Ctrl+clique numa linha: marca/desmarca na multiSel, que guarda a ordem do clique (ver
  // alternarLinhaMarcada). A seleção de antes entra como semente, na ordem da tela, quando a
  // multiSel ainda está vazia; o `semente` é lido agora porque o updater roda depois do render.
  const alternarLinhaNaMultiSel = (taskId) => {
    const sel = selectedRowIds();
    const semente = filtrada.filter(t => sel.has(t.id)).map(t => t.id);
    setMultiSel(ms => alternarLinhaMarcada(ms, semente, taskId));
  };

  // "Linha inteira selecionada": multiSel (Ctrl+clique em linhas) ou o intervalo de
  // células cobre da primeira à última coluna visível (mesmo critério de Shift+Espaço
  // e do arraste pela calha — ambos produzem esse formato de seleção de propósito).
  const isWholeRowSelection = () => {
    if (multiSel.length) return true;
    if (!selectedCell || !selAnchor) return false;
    const cols = visibleColIds();
    if (!cols.length) return false;
    const c1 = cols.indexOf(selAnchor.colId), c2 = cols.indexOf(selectedCell.colId);
    if (c1 < 0 || c2 < 0) return false;
    return (c1 === 0 && c2 === cols.length - 1) || (c2 === 0 && c1 === cols.length - 1);
  };

  // Cria uma tarefa raiz a partir de uma linha em branco (estilo Project: digitar o nome cria a tarefa).
  const createFromBlank = (nome, blankIndex = 0) => {
    const name = (nome || '').trim();
    if (!name || readOnly) return;
    // Fábrica de tarefa-folha; recebe `base` para gerar id/displayId únicos ao criar
    // várias de uma vez (evita colisão de id).
    const mk = (base, etapa) => ({
      id: nextEtapaId(base), displayId: nextDisplayId(base), etapa,
      nivel: 0, parentId: null, isGroup: false, collapsed: false,
      inicio: projectStartOffset(etapas), dur: 1, avanco: 0, status: 'upcoming',
      dep: [], milestone: false, responsavel: '',
      customCols: emptyCustomCols(customCols), custo: 0,
      restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
    });
    // Preserva a linha onde foi digitado: cria tarefas de nome vazio para as linhas
    // em branco puladas (blankIndex) ANTES da tarefa nomeada.
    let base = etapas;
    const novos = [];
    for (let i = 0; i < blankIndex; i++) { const t = mk(base, ''); novos.push(t); base = [...base, t]; }
    const novo = mk(base, name);
    // Texto novo herda o tamanho/tipo de fonte "armados" na barra (aplicado na célula do nome).
    const etapaFmt = {};
    if (pendingFontSize) etapaFmt.fontSize = pendingFontSize;
    if (pendingFontFamily) etapaFmt.fontFamily = pendingFontFamily;
    if (Object.keys(etapaFmt).length) novo.fmt = { etapa: etapaFmt };
    novos.push(novo);
    onCommit([...etapas, ...novos], { silent: true });
    setSelectedId(novo.id);
    // Cursor desce para a linha logo ABAIXO da tarefa criada (1ª linha em branco = blank-0),
    // em vez de ficar preso no input digitado (que salta k+1 linhas ao criar as vazias).
    blankFocusPending.current = true;
  };
  // Move o foco para o 1º input em branco após criar a partir de uma linha em branco.
  React.useEffect(() => {
    if (blankFocusPending.current) {
      blankFocusPending.current = false;
      blankFirstRef.current?.focus();
    }
  }, [etapas]);

  const rangeCellList = () => {
    if (!selectedCell) return [];
    const a = selAnchor || selectedCell;
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
    let c1 = cols.indexOf(a.colId), c2 = cols.indexOf(selectedCell.colId);
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return [{ taskId: selectedCell.taskId, colId: selectedCell.colId }];
    if (r1 > r2) [r1, r2] = [r2, r1];
    if (c1 > c2) [c1, c2] = [c2, c1];
    const list = [];
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      if (ROW_DRAG_COLS.has(cols[c])) continue;
      list.push({ taskId: rows[r], colId: cols[c] });
    }
    return list;
  };
  // Mapa "taskId|colId" -> arestas externas do retângulo {t,b,l,r} (borda só no contorno)
  const rangeEdgeMap = () => {
    const map = new Map();
    if (!selectedCell) return map;
    const a = selAnchor || selectedCell;
    const rows = filtrada.map(x => x.id);
    const cols = visibleColIds();
    let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
    let c1 = cols.indexOf(a.colId), c2 = cols.indexOf(selectedCell.colId);
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) {
      map.set(selectedCell.taskId + '|' + selectedCell.colId, { t: true, b: true, l: true, r: true });
      return map;
    }
    if (r1 > r2) [r1, r2] = [r2, r1];
    if (c1 > c2) [c1, c2] = [c2, c1];
    // Colunas de dados dentro do intervalo (ignora pegadas WBS/ID) para achar as bordas L/R reais
    const dataCols = [];
    for (let c = c1; c <= c2; c++) if (!ROW_DRAG_COLS.has(cols[c])) dataCols.push(c);
    const leftC = dataCols[0], rightC = dataCols[dataCols.length - 1];
    for (let r = r1; r <= r2; r++) for (const c of dataCols) {
      map.set(rows[r] + '|' + cols[c], { t: r === r1, b: r === r2, l: c === leftC, r: c === rightC });
    }
    return map;
  };
  // ── Barra de status estilo Excel (Contagem / Soma / Média da seleção) ───────
  // Colunas numéricas embutidas e o "tipo" de cada uma (define o formato do resultado).
  const NUM_COL_KIND = {
    duracao: 'number', fatorPeso: 'number',
    avanco: 'percent', peso: 'percent',
    custo: 'currency', custoReal: 'currency', saldo: 'currency', valorVinculado: 'currency',
    custoOrcado: 'currency',
  };
  const colNumericKind = (colId) => {
    if (NUM_COL_KIND[colId]) return NUM_COL_KIND[colId];
    const cc = customCols.find(c => c.id === colId);
    if (cc) {
      if (cc.type === 'currency') return 'currency';
      if (cc.type === 'percent')  return 'percent';
      if (cc.type === 'duration' || cc.type === 'number') return 'number';
    }
    return null;
  };
  // Valor numérico de uma célula, com a MESMA resolução do getCellVal (grupos e derivados).
  const cellNumericValue = (e, colId) => {
    const gv = e.isGroup ? groupVals[e.id] : null;
    const realCst = () => e.isGroup
      ? (custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0)
      : (e.custoRealizado || 0);
    switch (colId) {
      case 'duracao':  return gv ? gv.dur : e.dur;
      case 'avanco':   return (gv ? gv.avanco : e.avanco) / 100;
      case 'custo':    return custoEf(e, gv);
      case 'custoReal': return realCst();
      case 'saldo':    return custoEf(e, gv) - realCst();
      case 'custoOrcado': return custoOrcadoMap[e.id] || 0;
      case 'peso':
        if (e.isGroup) return null;
        return totalCustoOrcado > 0 ? (custoOrcadoMap[e.id] || 0) / totalCustoOrcado : 0;
      case 'fatorPeso':      return pesoVale(e.id) ? (e.fator_peso ?? 1) : null;
      case 'valorVinculado': { const v = valorVinculadoMap[e.id]; return Number.isFinite(v) ? v : null; }
      default: {
        if (colNumericKind(colId)) { const n = Number(e.customCols?.[colId]); return Number.isFinite(n) ? n : null; }
        return null;
      }
    }
  };
  // Agrega a seleção atual: Contagem/Soma/Média das células numéricas (>= 2 células).
  const selectionStats = () => {
    const cells = rangeCellList();
    if (cells.length < 2) return null;
    const kinds = new Set();
    let count = 0, sum = 0;
    for (const { taskId, colId } of cells) {
      if (!colNumericKind(colId)) continue;
      const e = etapas.find(x => x.id === taskId);
      if (!e) continue;
      const v = cellNumericValue(e, colId);
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      count++; sum += v; kinds.add(colNumericKind(colId));
    }
    if (!count) return null;
    const kind = kinds.size === 1 ? [...kinds][0] : 'number';
    const fmt = (v) => kind === 'currency' ? fmtBRL(v)
      : kind === 'percent' ? (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%'
      : v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    return { count, soma: fmt(sum), media: fmt(sum / count) };
  };
  // Células que recebem a formatação da faixa: colunas marcadas, células soltas (Ctrl+clique),
  // linhas soltas (Ctrl+clique na calha) ou o intervalo. Ver celulasAlvoFormatacao.
  const fmtCellList = () => celulasAlvoFormatacao({
    multiSelCols, multiSelCells, linhasSoltas: multiSel.length ? [...selectedRowIds()] : [],
    linhas: filtrada.map(x => x.id), colunas: visibleColIds(), intervalo: rangeCellList(), ignorarCols: ROW_DRAG_COLS,
  });
  const cleanFmtObj = (obj) => { Object.keys(obj).forEach(k => { if (obj[k] === null || obj[k] === undefined || obj[k] === false || obj[k] === '') delete obj[k]; }); return obj; };
  // Aplica um patch de formatação a várias células num ÚNICO commit
  const applyFmtToCells = (cellsList, patch) => {
    if (readOnly || !cellsList.length) return;
    const byTask = {};
    cellsList.forEach(({ taskId, colId }) => { (byTask[taskId] = byTask[taskId] || []).push(colId); });
    const novas = etapas.map(e => {
      const colIds = byTask[e.id];
      if (!colIds) return e;
      const nextFmt = { ...(e.fmt || {}) };
      colIds.forEach(colId => {
        const nk = cleanFmtObj({ ...(nextFmt[colId] || {}), ...patch });
        if (Object.keys(nk).length) nextFmt[colId] = nk; else delete nextFmt[colId];
      });
      return { ...e, fmt: nextFmt };
    });
    onCommit(novas, { silent: true });
  };
  // Pincel de formatação: SUBSTITUI a formatação da célula alvo pela capturada, em vez de
  // mesclar (applyFmtToCells) — senão copiar uma célula sem formatação (padrão) não
  // conseguia limpar negrito/cor/etc. já aplicados no destino (patch vazio não remove nada).
  const applyFmtReplace = (cellsList, fmt) => {
    if (readOnly || !cellsList.length) return;
    const byTask = {};
    cellsList.forEach(({ taskId, colId }) => { (byTask[taskId] = byTask[taskId] || []).push(colId); });
    const novas = etapas.map(e => {
      const colIds = byTask[e.id];
      if (!colIds) return e;
      const nextFmt = { ...(e.fmt || {}) };
      colIds.forEach(colId => {
        const nk = cleanFmtObj({ ...fmt });
        if (Object.keys(nk).length) nextFmt[colId] = nk; else delete nextFmt[colId];
      });
      return { ...e, fmt: nextFmt };
    });
    onCommit(novas, { silent: true });
  };
  const applyFmt = (patch) => {
    if (readOnly) return;
    ultimoFmtRef.current = { tipo: 'fmt', patch };
    if (multiSelCols.length || selectedCell) { applyFmtToCells(fmtCellList(), patch); return; }
    if (selectedId)   { handleCellFormat(selectedId, '__row', patch); }
  };
  // Tamanho da fonte: aplica SÓ nas células selecionadas (nunca em __row, que vazaria para a linha
  // toda) e "arma" o tamanho para valer no próximo texto novo (linhas em branco).
  const applyFontSize = (fs) => {
    if (!readOnly) {
      ultimoFmtRef.current = { tipo: 'tamanho', valor: fs };
      if (multiSelCols.length || selectedCell) applyFmtToCells(fmtCellList(), { fontSize: fs });
      else if (selectedId) applyFmtToCells(visibleColIds().map(colId => ({ taskId: selectedId, colId })), { fontSize: fs });
    }
    setPendingFontSize(fs);
  };
  // Tipo da fonte: mesma lógica do tamanho (só nas células selecionadas + arma p/ texto novo).
  // ff = string da família, ou false para voltar ao padrão.
  const applyFontFamily = (ff) => {
    if (!readOnly) {
      ultimoFmtRef.current = { tipo: 'familia', valor: ff };
      const patch = { fontFamily: ff || false };
      if (multiSelCols.length || selectedCell) applyFmtToCells(fmtCellList(), patch);
      else if (selectedId) applyFmtToCells(visibleColIds().map(colId => ({ taskId: selectedId, colId })), patch);
    }
    setPendingFontFamily(ff || null);
  };
  const clearFmt = () => {
    if (readOnly) return;
    ultimoFmtRef.current = { tipo: 'limpar' };
    if (multiSelCols.length || selectedCell) {
      const byTask = {};
      fmtCellList().forEach(({ taskId, colId }) => { (byTask[taskId] = byTask[taskId] || []).push(colId); });
      const novas = etapas.map(e => {
        const colIds = byTask[e.id];
        if (!colIds) return e;
        const nextFmt = { ...(e.fmt || {}) };
        colIds.forEach(colId => delete nextFmt[colId]);
        return { ...e, fmt: nextFmt };
      });
      onCommit(novas, { silent: true });
      return;
    }
    if (selectedId) {
      const novas = etapas.map(e => {
        if (e.id !== selectedId) return e;
        const nextFmt = { ...(e.fmt || {}) };
        delete nextFmt.__row;
        return { ...e, fmt: nextFmt };
      });
      onCommit(novas, { silent: true });
    }
  };
  // estado efetivo do alvo (para os botões B/I/S refletirem on/off)
  const activeFmt = (() => {
    const t = fmtTarget();
    if (!t) return {};
    const e = etapas.find(x => x.id === t.taskId);
    return t.key === '__row' ? (e?.fmt?.__row || {}) : effFmt(e, t.key);
  })();
  // Arestas externas do intervalo por célula (borda só no contorno, estilo Excel)
  const rangeEdges = rangeEdgeMap();
  // Chaves das células soltas marcadas (Ctrl+clique) — só usado pro destaque em decorateCell;
  // o destaque de retângulo (rangeEdges, acima) continua intocado.
  const multiSelCellKeys = React.useMemo(
    () => new Set(multiSelCells.map(c => c.taskId + '|' + c.colId)),
    [multiSelCells]
  );
  // Linhas cobertas por uma seleção de INTERVALO de células. Usado para não pintar a
  // linha-âncora com o realce de linha (que destoava do fundo do intervalo).
  const rangeRowIds = (() => {
    const s = new Set();
    if (!selectedCell) return s;
    const a = selAnchor || selectedCell;
    const rows = filtrada.map(x => x.id);
    let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
    if (r1 < 0 || r2 < 0) { s.add(selectedCell.taskId); return s; }
    if (r1 > r2) [r1, r2] = [r2, r1];
    for (let r = r1; r <= r2; r++) s.add(rows[r]);
    return s;
  })();

  // Abre a edição da célula selecionada, decidindo qual editor pelo colId (mesma
  // lógica usada por F2 e, agora, por "digitar direto" com a célula selecionada).
  // `seedChar`, quando presente, substitui o valor atual pelo caractere digitado —
  // estilo Excel/Project: F2 chama sem seedChar (abre só pra navegar/editar o que já
  // tinha); digitar direto chama com o caractere que acabou de ser pressionado.
  const abrirEdicaoCelula = (cell, seedChar, tentativas = 12) => {
    if (!cell || readOnly) return;
    const { taskId, colId } = cell;
    const task = filtrada.find(x => x.id === taskId);
    const leaf = task && !task.isGroup;
    if      (colId === 'custo'     && leaf) setEditingCusto(taskId + '_custo');
    else if (colId === 'custoReal' && leaf && !valorVinculadoMap[taskId]) setEditingCusto(taskId + '_real');
    else if (colId === 'fatorPeso' && leaf && effStatus(task) !== 'done' && pesoVale(taskId)) setEditingFatorPeso(taskId);
    else if (colId === 'dep'       && leaf) setEditingDep(taskId);
    else if (colId === 'succ'      && leaf) setEditingSucc(taskId);
    else {
      // Demais colunas (etapa, datas, duração, avanço, responsável, personalizadas)
      // usam EditableCell: dispara o mesmo caminho do duplo-clique.
      const sc = listaScrollRef.current;
      const td = sc?.querySelector(`td[data-ck="${taskId}|${colId}"]`);
      if (!td && tentativas > 0) {
        // Linha fora da janela virtual (ex.: âncora de um arraste longo): ainda não tem <td>. A rolagem
        // (evento de scroll + render do virtualizador) leva alguns quadros para montar a linha: tenta de novo
        // a cada quadro, por até ~12, levando o caractere digitado junto.
        requestAnimationFrame(() => abrirEdicaoCelula(cell, seedChar, tentativas - 1));
        return;
      }
      // Contém, não igual: o title real é "<valor>\nDuplo-clique para editar" quando a célula
      // tem conteúdo (cronogramaShared.jsx) — um seletor de igualdade exata só achava a célula
      // VAZIA, então digitar direto/F2 parou de abrir a edição em qualquer célula preenchida.
      td?.querySelector('[title*="Duplo-clique para editar"]')
        ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    }
    if (seedChar === undefined) return;
    // O input só existe no DOM depois do próximo render (o estado que abre a edição
    // acima ainda não foi aplicado nesta mesma execução síncrona).
    requestAnimationFrame(() => {
      const sc = listaScrollRef.current;
      const input = sc?.querySelector(`td[data-ck="${taskId}|${colId}"] input`);
      if (!input) return;
      input.focus();
      // Input CONTROLADO (dentro de EditableCell, value+onChange): setar .value direto
      // não dispara o onChange do React — usa o setter nativo + evento sintético
      // "input", truque padrão pra sincronizar o estado controlado por fora do React.
      // Inputs NÃO-controlados (Custo/Fator Peso/Predecessora/Sucessora, defaultValue)
      // já ficam com o valor certo só com o .value = seedChar.
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      // Digitar o MESMO valor que a célula já tem (1 numa duração de 1 dia): o navegador só leva o
      // cursor ao fim quando o valor muda, e o select() do EditableCell deixa o valor antigo todo
      // selecionado. O caractere ficava selecionado e a tecla seguinte o apagava (1 + 0 virava 0).
      // Em input number o setSelectionRange abaixo não existe, então passa por vazio antes: o valor
      // "muda", o cursor vai pro fim e nada fica selecionado.
      if (nativeSetter && input.value === seedChar) nativeSetter.call(input, '');
      nativeSetter ? nativeSetter.call(input, seedChar) : (input.value = seedChar);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      // type="number" e type="date" não têm seleção de texto: setSelectionRange lança
      // InvalidStateError e o main.jsx registrava cada ocorrência como erro global.
      try { input.setSelectionRange?.(seedChar.length, seedChar.length); } catch { /* sem seleção nesse tipo de input */ }
    });
  };
  // Digitar ou F2 com um intervalo selecionado edita a célula ATIVA — onde a seleção começou (âncora), como no
  // Excel — e não a ponta do arraste (selectedCell). Trocar as pontas mantém o MESMO retângulo (tudo que lê o
  // intervalo usa mínimo/máximo) e faz o resto (Enter, Ctrl+Enter, editores de Valor) tratar a célula em
  // edição como a ativa, sem estado novo. Células soltas (Ctrl+clique) não têm âncora própria: ficam como estão.
  // O Ctrl+Enter mantém o intervalo, então a próxima digitação cai de novo aqui com as pontas já trocadas:
  // celulaAtivaRef lembra qual ponta é a ativa (e qual é a outra) para não trocar de novo e abrir na última.
  const celulaDeEdicao = () => {
    const ancora = selAnchor;
    const mesma = (a, b) => a.taskId === b.taskId && a.colId === b.colId;
    if (!ancora || multiSelCells.length > 1 || mesma(ancora, selectedCell)) return selectedCell;
    const troca = celulaAtivaRef.current;
    if (troca && mesma(troca.ativa, selectedCell) && mesma(troca.outra, ancora)) return selectedCell;
    celulaAtivaRef.current = { ativa: ancora, outra: selectedCell };
    setSelAnchor(selectedCell);
    setSelectedCell(ancora);
    // O campo abre na âncora: se ela saiu da tela (arraste longo, rolagem), traz para a vista.
    const fora = origemForaDaVista(ancora);
    scrollRowIntoView(ancora.taskId, fora.linha);
    scrollColIntoView(ancora.taskId, ancora.colId, fora.coluna);
    return ancora;
  };

  // Teclado da lista: ligado ao container focável (onKeyDown), não ao document,
  // para as setas moverem a seleção de célula em vez de rolar a página.
  const handleListKeyDown = (ev) => {
    // Esc limpa marching ants, recorte pendente, células soltas e o realce de alterações (só chega aqui com a grade
    // em foco, nunca de dentro de um campo em edição: os editores têm o próprio Esc).
    // Sem a moldura a cópia de linha também acaba (como no Excel): o Ctrl++ seguinte insere linha em branco.
    if (ev.key === 'Escape') { setMarquee(null); cutPendingRef.current = null; rowClipRef.current = null; if (multiSelCells.length) setMultiSelCells([]); onLimparRealce?.(); return; }
    // Ctrl/Cmd + Shift + ←/→ : recuar/avançar a seleção. Vem ANTES da navegação por
    // seta (senão a seta moveria a célula) e ANTES do guard de seleção (funciona também
    // com multiSel puro). handleIndent/handleOutdent já usam selectedRowIds().
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      if (readOnly) return;
      ev.preventDefault();
      if (ev.key === 'ArrowRight') handleIndent(); else handleOutdent();
      return;
    }
    if (!selectedCell && !selectedId) return;
    const tag = ev.target?.tagName;
    const editingNow = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'c' || ev.key === 'C')) {
      if (editingNow) return; // deixa o navegador copiar o texto do input em edição
      // Células soltas (Ctrl+clique) primeiro — têm prioridade sobre o retângulo de sempre.
      // Sem moldura animada aqui: showMarquee só sabe desenhar UM retângulo; a borda azul
      // persistente de cada célula (decorateCell) já mostra o que está selecionado.
      if (multiSelCells.length > 1) { copyMultiSelCells(); return; }
      // copyCell já grava rowClipRef com as linhas da seleção (≥1), então Ctrl++ insere a cópia.
      if (selectedCell) copyCell(); else copyRow();
      showMarquee(); // borda tracejada animada na seleção copiada
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'x' || ev.key === 'X')) {
      if (editingNow || readOnly) return; // deixa o navegador recortar o texto do input em edição
      cutSelection();
      return;
    }
    // Colar (Ctrl+V) é tratado pelo evento nativo `onPaste` (handlePasteEvent) — cobre
    // tanto colar interno (Ctrl+C dentro do app) quanto externo (Excel etc.).
    // Ctrl + '+' (estilo Excel): insere item (cópia da linha se houver, senão linha em
    // branco). preventDefault impede o zoom do navegador. Cobre '+', '=' e o + do numpad.
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd')) {
      if (editingNow || readOnly) return;
      ev.preventDefault();
      const ids = [...selectedRowIds()];
      const idxs = ids.map(id => etapas.findIndex(x => x.id === id)).filter(i => i >= 0).sort((a, b) => a - b);
      if (idxs.length) {
        const pivotId = etapas[idxs[0]].id;
        if (rowClipRef.current && rowClipRef.current.length) {
          pasteRow(pivotId); // cola a cópia (Ctrl+C) ou move a linha (Ctrl+X) — uso único
        } else {
          insertBlankRows(pivotId, 'above', idxs.length); // nada copiado: linha(s) em branco
        }
      }
      setMarquee(null);
      return;
    }
    if (editingNow) return;
    // Ctrl/Cmd + Shift + baixo/cima (estilo Excel): estende a selecao ate a ultima (ou
    // primeira) celula COM informacao na coluna atual. Antes a seta com Ctrl caia na
    // navegacao comum e andava so uma linha. Percorre da ponta para tras, entao um
    // buraco no meio da coluna nao interrompe a selecao.
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      if (!selectedCell) return;
      ev.preventDefault();
      const rows = filtrada.map(x => x.id);
      const rAtual = rows.indexOf(selectedCell.taskId);
      if (rAtual < 0) return;
      const temInfo = (id) => {
        const e = etapas.find(x => x.id === id);
        if (!e) return false;
        const v = colFilterValue(e, selectedCell.colId);
        return v != null && v.label !== '' && v.label != null;
      };
      let alvo = rAtual;
      if (ev.key === 'ArrowDown') {
        for (let r = rows.length - 1; r > rAtual; r--) if (temInfo(rows[r])) { alvo = r; break; }
      } else {
        for (let r = 0; r < rAtual; r++) if (temInfo(rows[r])) { alvo = r; break; }
      }
      if (alvo === rAtual) return;
      setSelAnchor(selAnchor || selectedCell);   // a ancora fica onde estava
      setSelectedCell({ taskId: rows[alvo], colId: selectedCell.colId });
      scrollRowIntoView(rows[alvo]);
      return;
    }
    // F4 (estilo Excel): repete o último comando de formatação (negrito, cor, tamanho, limpar...)
    // na seleção atual. Guarda o EFEITO aplicado (bold: true), não o botão, então repetir não
    // alterna: Negrito numa célula e F4 em outra deixa as duas em negrito.
    if (ev.key === 'F4' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
      ev.preventDefault();
      if (readOnly) return;
      const u = ultimoFmtRef.current;
      if (!u) return;
      if (u.tipo === 'fmt') applyFmt(u.patch);
      else if (u.tipo === 'tamanho') applyFontSize(u.valor);
      else if (u.tipo === 'familia') applyFontFamily(u.valor);
      else if (u.tipo === 'limpar') clearFmt();
      return;
    }
    // Ctrl+B / Ctrl+I / Ctrl+U : negrito / italico / sublinhado na selecao (estilo editor).
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ['b', 'i', 'u'].includes(ev.key.toLowerCase())) {
      if (readOnly) return;
      ev.preventDefault();
      const k = ev.key.toLowerCase();
      if (k === 'b') applyFmt({ bold: !activeFmt.bold });
      else if (k === 'i') applyFmt({ italic: !activeFmt.italic });
      else applyFmt({ underline: !activeFmt.underline });
      return;
    }
    // Ctrl+D (estilo Excel): preenche pra baixo — repete o valor da linha do TOPO do
    // intervalo selecionado nas demais linhas, coluna a coluna.
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'd') {
      if (readOnly || !selectedCell) return;
      ev.preventDefault();
      const rows = filtrada.map(x => x.id);
      const cols = visibleColIds();
      const a = selAnchor || selectedCell;
      let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
      let c1 = cols.indexOf(a.colId), c2 = cols.indexOf(selectedCell.colId);
      if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return;
      if (r1 > r2) [r1, r2] = [r2, r1];
      if (c1 > c2) [c1, c2] = [c2, c1];
      if (r1 === r2) return; // só uma linha selecionada, nada pra replicar
      const topTask = etapas.find(x => x.id === rows[r1]);
      if (!topTask) return;
      const edits = [];
      for (let c = c1; c <= c2; c++) {
        const colId = cols[c];
        if (ROW_DRAG_COLS.has(colId)) continue;
        const spec = cellSpec(colId);
        if (!spec) continue;
        const topVal = spec.get(topTask);
        const topFmt = topTask.fmt?.[colId];
        for (let r = r1 + 1; r <= r2; r++) {
          edits.push({ taskId: rows[r], colId, field: spec.field, rawValue: topVal, fmt: topFmt });
        }
      }
      applyBlockEdits(edits);
      return;
    }
    // Delete (estilo Excel/MS Project): com a seleção cobrindo a LINHA INTEIRA (todas as
    // colunas visíveis — mesmo critério do Shift+Espaço/drag na calha, ou multiSel), exclui
    // a(s) tarefa(s) (com confirmação, só admin — igual antes). Numa seleção parcial (uma
    // célula ou um intervalo que não cobre todas as colunas), Delete e Backspace só apagam
    // o CONTEÚDO das células selecionadas, estilo Excel — sem confirmação, sem exigir admin
    // (é uma edição comum, mesmo nível de permissão de digitar na célula).
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && !readOnly) {
      if (editingNow) return; // deixa o navegador apagar o caractere dentro do campo em edição
      if (ev.key === 'Delete' && isAdmin && isWholeRowSelection()) {
        ev.preventDefault();
        const ids = [...selectedRowIds()];
        if (!ids.length) return;
        setDeleteConfirm(ids);
        return;
      }
      // Células soltas primeiro — mesma prioridade do Ctrl+C, acima.
      if (multiSelCells.length > 1) {
        ev.preventDefault();
        const edits = [];
        multiSelCells.forEach(({ taskId, colId }) => {
          const spec = cellSpec(colId);
          if (spec) edits.push({ taskId, colId, field: spec.field, rawValue: '' });
        });
        if (edits.length) applyBlockEdits(edits);
        return;
      }
      if (selectedCell) {
        ev.preventDefault();
        const edits = [];
        rangeCellList().forEach(({ taskId, colId }) => {
          const spec = cellSpec(colId);
          if (spec) edits.push({ taskId, colId, field: spec.field, rawValue: '' });
        });
        if (edits.length) applyBlockEdits(edits);
        return;
      }
    }
    // Ctrl/Cmd + '-' (estilo Excel): exclui a(s) linha(s) selecionada(s) — espelha o
    // Ctrl++ que insere. Mesmo critério e mesma confirmação do Delete acima.
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === '-' || ev.code === 'NumpadSubtract') && !readOnly && isAdmin) {
      if (!isWholeRowSelection()) return;
      ev.preventDefault();
      const ids = [...selectedRowIds()];
      if (!ids.length) return;
      setDeleteConfirm(ids);
      return;
    }
    // Shift+Espaço: seleciona as LINHAS inteiras (estilo Excel) — cobre todas as colunas do
    // intervalo atual, então funciona tanto com uma célula quanto com várias selecionadas.
    if (ev.shiftKey && (ev.key === ' ' || ev.key === 'Spacebar') && selectedCell) {
      ev.preventDefault();
      const rows = filtrada.map(x => x.id);
      const a = selAnchor || selectedCell;
      let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
      if (r1 < 0 || r2 < 0) return;
      if (r1 > r2) [r1, r2] = [r2, r1];
      const cols = visibleColIds();
      const firstCol = cols[0], lastCol = cols[cols.length - 1];
      setSelAnchor({ taskId: rows[r1], colId: firstCol });
      setSelectedCell({ taskId: rows[r2], colId: lastCol });
      setSelectedId(rows[r1]);
      return;
    }
    if (selectedCell && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(ev.key)) {
      ev.preventDefault();
      moveSelCell(ev.key, ev.shiftKey);
    }
    if (ev.key === 'Enter' || ev.key === 'F2') {
      ev.preventDefault(); // evita a rolagem
      // F2 (estilo Excel): abre a célula selecionada para digitação.
      // Só F2 puro — com Ctrl/Alt/Meta não abre (Ctrl+F2 é o atalho de vincular em cadeia).
      if (ev.key === 'F2' && selectedCell && !readOnly && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        abrirEdicaoCelula(celulaDeEdicao());
      } else if (ev.key === 'Enter' && selectedCell) {
        // Enter (estilo Excel): desce a célula ativa uma linha.
        moveSelCell('ArrowDown', false);
      }
    }
    // Digitar direto com a célula selecionada, sem precisar de duplo clique nem F2 —
    // estilo Excel/Project: um clique já seleciona, e começar a digitar substitui o
    // valor antigo e abre a edição na hora. Só uma tecla imprimível de um caractere só
    // (letra/número/símbolo), sem Ctrl/Alt/Meta — as teclas especiais (setas, Delete,
    // Tab etc.) têm nomes com mais de um caractere e já ficam de fora sozinhas.
    if (selectedCell && !readOnly && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (teclaNativaNoCampo(resolveColType(selectedCell.colId, customCols), ev.key)) {
        // Dígito em célula de DATA: o input de data nativo não aceita o caractere "semeado"
        // por script (ver teclaNativaNoCampo), então aqui a tecla NÃO é cancelada nem
        // semeada. flushSync monta e foca o input agora, ainda dentro do keydown: o navegador
        // entrega o keypress ao campo já focado, que trata o dígito sozinho e pula
        // dia > mês > ano. (Confirmado em Chromium com teclado real: 01022027 vira 01/02/2027;
        // com o preventDefault + semear de antes virava 10/02/2027.)
        flushSync(() => abrirEdicaoCelula(celulaDeEdicao()));
      } else {
        ev.preventDefault();
        abrirEdicaoCelula(celulaDeEdicao(), ev.key);
      }
    }
  };

  // Limpa a célula selecionada se a tarefa deixar de existir
  React.useEffect(() => {
    if (selectedCell && !etapas.find(e => e.id === selectedCell.taskId)) setSelectedCell(null);
  }, [etapas, selectedCell]);

  // Contexto vivo do arraste. O efeito de mouseup abaixo roda uma vez só (listener de
  // documento), então precisa ler estado/funções por ref, não pela closure do primeiro
  // render — este objeto é sobrescrito a cada render com os valores mais recentes.
  const dragCtxRef = React.useRef({ cols: [], filtrada: [], selectedCell: null });
  dragCtxRef.current = {
    cols: visibleColIds(), filtrada, selectedCell,
    rangeCellList, applyFmtReplace,
  };

  // Fim do arraste de seleção de intervalo em qualquer soltar de botão. Se o arraste tinha
  // começado com o pincel de formatação ligado (painterDragRef, setado no onMouseDown da
  // célula), aplica a formatação capturada em TODO o intervalo resultante do arraste (não só
  // na célula inicial) e desliga o pincel.
  React.useEffect(() => {
    const up = () => {
      isSelectingRef.current = false; rowSelectingRef.current = false;
      if (painterDragRef.current) {
        painterDragRef.current = false;
        if (painterRef.current) dragCtxRef.current.applyFmtReplace(dragCtxRef.current.rangeCellList(), painterRef.current);
        setPainterOn(false);
        setMarquee(null); // aplicou: a moldura da célula de origem sai (como no Excel)
      }
    };
    document.addEventListener('mouseup', up);
    return () => document.removeEventListener('mouseup', up);
  }, []);

  // Esc cancela o pincel. Tem de ser no document: depois de clicar no botão do ribbon o foco fica nele,
  // fora da grade, e o onKeyDown da grade (que já trata o Esc da cópia) não recebe a tecla.
  React.useEffect(() => {
    if (!painterOn) return undefined;
    const esc = (ev) => { if (ev.key === 'Escape') { setPainterOn(false); setMarquee(null); } };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [painterOn]);

  // Arraste de seleção: extensão por coordenada + rolagem automática na borda.
  //
  // O onMouseEnter das células/calha sozinho não dava conta: ele só dispara em linha que
  // existe no DOM e sob o ponteiro. Sair da coluna, passar pelas linhas em branco do fim
  // da tabela ou cruzar a fronteira da virtualização (linha fora da janela não tem nó)
  // congelava a seleção. E não havia rolagem nenhuma ao chegar na borda.
  //
  // Aqui o alvo é resolvido por elementFromPoint a cada movimento e a cada quadro da
  // rolagem, então as linhas que entram na tela são incorporadas mesmo com o mouse parado.
  React.useEffect(() => {
    let rafId = null;
    let ptr = null; // última posição conhecida do ponteiro

    const arrastando = () => isSelectingRef.current || rowSelectingRef.current;

    // Estende a seleção até a linha sob o ponteiro. Fora das linhas (ex.: ponteiro além do
    // fim da tabela) fixa no extremo mais próximo em vez de largar a seleção.
    const estender = () => {
      const sc = listaScrollRef.current;
      const ctx = dragCtxRef.current;
      if (!sc || !ptr || !ctx) return;
      const cols = ctx.cols;
      if (!cols.length) return;

      const linhas = sc.querySelectorAll('tr[data-taskid]');
      if (!linhas.length) return;

      const elAlvo = document.elementFromPoint(ptr.x, ptr.y);
      let alvo = elAlvo?.closest?.('tr[data-taskid]');
      if (!alvo || !sc.contains(alvo)) {
        // Ponteiro fora de qualquer linha (ao lado da tabela, além do fim, acima do
        // cabeçalho): fixa no extremo do lado em que saiu, em vez de largar a seleção.
        const rect = sc.getBoundingClientRect();
        alvo = ptr.y < rect.top + rect.height / 2 ? linhas[0] : linhas[linhas.length - 1];
      }
      const attr = alvo.getAttribute('data-taskid');
      if (attr == null) return;
      // O atributo vem sempre como string; o id real da etapa é quem vale para o estado.
      const linha = ctx.filtrada.find(x => String(x.id) === attr);
      if (!linha) return;

      // Arraste pela calha cobre a linha inteira (última coluna). Arraste a partir de uma
      // célula segue a coluna sob o ponteiro DE VERDADE (lida do data-ck da célula, igual à
      // linha acima) — antes reusava ctx.selectedCell?.colId, uma referência que só atualiza
      // depois do próximo render. Este mousemove no document dispara bem mais rápido que um
      // render completo da grade, então ele "vencia a corrida" e reescrevia de volta pra
      // coluna inicial a cada quadro — a seleção parecia grudada, nunca acompanhava o mouse
      // indo pro lado (só o onMouseEnter da célula, mais raro, chegava a marcar a coluna
      // nova, e este efeito desfazia no quadro seguinte).
      const colId = rowSelectingRef.current
        ? cols[cols.length - 1]
        : (elAlvo?.closest?.('td[data-ck]')?.getAttribute('data-ck')?.split('|')[1]
           ?? ctx.selectedCell?.colId ?? cols[cols.length - 1]);
      setSelectedCell(prev => (prev && prev.taskId === linha.id && prev.colId === colId ? prev : { taskId: linha.id, colId }));
    };

    const quadro = () => {
      rafId = null;
      if (!arrastando()) return;
      const sc = listaScrollRef.current;
      if (sc && ptr) {
        // Card ainda não pinado (ver listaPinned em Cronograma.jsx): o fundo do
        // container pode estar fora da janela visível — o mouse nunca chega lá, então
        // grampeia o limite ao fundo da JANELA (no-op quando já está pinado).
        const rect = sc.getBoundingClientRect();
        // DOMRect não tem propriedades próprias enumeráveis (top/bottom são getters do
        // protótipo) — espalhar com {...rect} viraria {} vazio. Constrói explícito.
        const rectVisivel = { top: rect.top, bottom: Math.min(rect.bottom, window.innerHeight) };
        const passo = passoDeRolagem(ptr.y, rectVisivel, sc.scrollTop, sc.scrollHeight - sc.clientHeight);
        if (passo) {
          sc.scrollTop += passo;
          // Reagenda o próximo quadro ANTES de estender(): se estender() lançar por
          // qualquer motivo (referência obsoleta, linha que já não existe mais no meio
          // do arraste), o laço de rolagem não pode morrer silenciosamente depois de um
          // único incremento (~18px, quase imperceptível — parecia "não rola nada").
          rafId = requestAnimationFrame(quadro); // só continua enquanto estiver rolando
        }
        try { estender(); } catch (e) { logger.warn('falha ao estender selecao durante auto-scroll', { module: 'cronograma', action: 'autoScrollLista', err: e }); }
      }
    };

    const onMove = (ev) => {
      if (!arrastando()) return;
      ptr = { x: ev.clientX, y: ev.clientY };
      estender();
      if (rafId == null) rafId = requestAnimationFrame(quadro);
    };

    document.addEventListener('mousemove', onMove);
    return () => {
      document.removeEventListener('mousemove', onMove);
      if (rafId != null) cancelAnimationFrame(rafId);
    };
  }, []);

  // Envolve cada <td> com seleção de célula (clique único) + destaque, preservando
  // a classe de drag de coluna e qualquer onMouseDown já existente.
  // Converte o objeto fmt em { style, classes }. Cor/tamanho/negrito/itálico/sublinhado
  // usam classes com !important (via variáveis CSS) para vencer estilos internos das células
  // (ex.: a coluna Etapa define o próprio font-weight/size no span).
  const fmtToCss = (f) => {
    if (!f) return { style: null, classes: [] };
    const style = {}; const classes = [];
    if (f.bg)       style.background = f.bg;
    if (f.color)    { style['--fmt-color'] = f.color; classes.push('fmt-color'); }
    if (f.fontSize) { style['--fmt-size'] = f.fontSize + 'px'; classes.push('fmt-size'); }
    if (f.fontFamily) { style['--fmt-family'] = f.fontFamily; classes.push('fmt-family'); }
    if (f.bold)     classes.push('fmt-b');
    if (f.italic)   classes.push('fmt-i');
    if (f.underline) classes.push('fmt-u');
    if (f.align)    style.textAlign = f.align;
    return { style: Object.keys(style).length ? style : null, classes };
  };
  // Borda externa do intervalo (só nas arestas do retângulo, estilo Excel) via box-shadow —
  // sem preencher o fundo das células (senão cada linha vira uma "caixa" contra a borda
  // padrão da tabela, em vez de um único retângulo de seleção). Colunas congeladas mantêm
  // o próprio fundo opaco de sempre (definido em stickyStyle/frozenBg) — não ganham tom
  // extra, senão a seleção de intervalo fica com preenchimento em vez de só a borda.
  const rangeSelStyle = (edges) => {
    if (!edges) return null;
    const sh = [];
    if (edges.t) sh.push('inset 0 1px 0 0 var(--brand)');
    if (edges.b) sh.push('inset 0 -1px 0 0 var(--brand)');
    if (edges.l) sh.push('inset 1px 0 0 0 var(--brand)');
    if (edges.r) sh.push('inset -1px 0 0 0 var(--brand)');
    return { boxShadow: sh.join(', ') };
  };
  const decorateCell = (cell, colId, taskId, fmt, edges, rowIdx = 0, isLastRow = true) => {
    if (!cell) return null;
    const eff = { ...(fmt?.__row || {}), ...(fmt?.[colId] || {}) };
    const dragCls = dragOverCol?.id === colId ? `drag-over-col-${dragOverCol.side}` : '';
    const { style: fmtStyle, classes: fmtClasses } = fmtToCss(eff);
    // Célula que a última edição mudou (Início/Duração/Término): fundo azul-claro por camada, que não
    // apaga o tom de grupo, a zebra nem a cor que a pessoa escolheu para a célula (ver .lista-cel-realce).
    const emRealce = !!realce?.get(taskId)?.has(colId);
    const cls     = [cell.props.className, dragCls, ...fmtClasses, emRealce && 'lista-cel-realce'].filter(Boolean).join(' ');
    const selStyle = rangeSelStyle(edges);
    // Célula solta marcada com Ctrl+clique: mesma borda azul do retângulo, nas 4 arestas
    // (cada uma é sua própria "ilha", sem vizinho pra compartilhar aresta) — só quando há
    // mais de uma marcada (com só uma, já é a seleção única de sempre, via `edges`).
    const multiCellStyle = (multiSelCells.length > 1 && multiSelCellKeys.has(taskId + '|' + colId))
      ? rangeSelStyle({ t: true, b: true, l: true, r: true }) : null;
    // Coluna inteira marcada via Ctrl+clique no cabeçalho: só a borda externa do retângulo
    // (topo da 1ª linha, base da última, laterais em toda a coluna) — sem preencher o fundo
    // das células, estilo Excel — recua se a célula já tem cor própria.
    const colMultiSelStyle = (multiSelCols.includes(colId) && !eff.bg)
      ? { boxShadow: [
          rowIdx === 0 && 'inset 0 1px 0 0 var(--brand)',
          isLastRow    && 'inset 0 -1px 0 0 var(--brand)',
          'inset 1px 0 0 0 var(--brand)',
          'inset -1px 0 0 0 var(--brand)',
        ].filter(Boolean).join(', ') } : null;
    // Alcinha de preenchimento: só na ponta inferior-direita de uma seleção de UMA coluna
    // só (rangeEdgeMap só marca `edges.b` na última linha), e só em coluna preenchível.
    const singleColSel = selectedCell && (!selAnchor || selAnchor.colId === selectedCell.colId);
    const fillSpec = cellSpec(colId);
    const showFillHandle = !readOnly && singleColSel && edges?.b
      && fillSpec && (fillSpec.kind === 'text' || fillSpec.kind === 'number') && !FILL_EXCLUDED_COLS.has(colId);
    const inFillPreview = fillPreview?.colId === colId && fillPreview.ids.has(taskId);
    const fillPreviewStyle = inFillPreview ? { outline: '1px dashed var(--brand)', outlineOffset: '-1px' } : null;
    const styled = {
      ...(cell.props.style || {}), ...(fmtStyle || {}), ...(colMultiSelStyle || {}), ...(selStyle || {}), ...(multiCellStyle || {}),
      ...(fillPreviewStyle || {}),
      ...(showFillHandle ? { position: (cell.props.style || {}).position || 'relative' } : {}),
    };
    // Colunas-pegada (se houver) não participam da seleção de célula
    if (ROW_DRAG_COLS.has(colId)) {
      return React.cloneElement(cell, { className: cls || undefined, style: styled });
    }
    const fillHandleEl = showFillHandle ? (
      <span
        key="fill-handle"
        onMouseDown={(ev) => startFillDrag(ev, colId)}
        title="Arraste para preencher em sequência"
        style={{
          position: 'absolute', right: -1, bottom: -1, width: 7, height: 7,
          background: 'var(--brand)', border: '1px solid var(--surface)',
          cursor: 'crosshair', zIndex: 5,
        }}
      />
    ) : null;
    const prevMd = cell.props.onMouseDown;
    return React.cloneElement(cell, {
      className: cls || undefined,
      style: styled,
      'data-ck': taskId + '|' + colId,
      'data-realce': emRealce ? '1' : undefined,
      onMouseDown: (ev) => {
        if (ev.button !== 0) return; // só o clique esquerdo mexe na seleção; o direito abre o menu
        // Clique dentro de um campo já aberto para edição é do campo, não da grade: sem esta
        // guarda o focus() lá embaixo tira o foco do input, o onBlur salva e o editor desmonta
        // antes de o cursor ir para onde foi clicado. Mesma guarda da linha em branco (~3613).
        if (ehCampoDeEdicao(ev.target)) return;
        // Clicar em qualquer célula sai do modo "coluna selecionada" (Ctrl+clique no cabeçalho) —
        // a partir daqui a seleção passa a ser de célula/linha, não mais de coluna inteira.
        if (multiSelCols.length) setMultiSelCols([]);
        // Pincel de formatação ativo: inicia uma seleção normal (célula + possível arraste,
        // igual ao clique comum abaixo) em vez de aplicar de cara — assim arrastar sobre
        // várias células estende o intervalo do MESMO jeito que a seleção normal já faz
        // (via onMouseEnter/isSelectingRef), e a formatação só é aplicada no soltar do botão
        // (mouseup, mais abaixo), no intervalo inteiro resultante. Um clique sem arraste
        // continua se comportando como antes: o intervalo vira só essa célula.
        if (painterOn && painterRef.current) {
          ev.preventDefault();
          if (multiSelCells.length) setMultiSelCells([]);
          setSelectedCell({ taskId, colId }); setSelAnchor({ taskId, colId });
          isSelectingRef.current = true;
          painterDragRef.current = true;
          if (!ev.ctrlKey && !ev.metaKey) setSelectedId(taskId);
          rowClickHandledRef.current = true;
          listaScrollRef.current?.focus?.({ preventScroll: true });
          return;
        }
        // Shift+clique: seleciona o retângulo entre a âncora atual e esta célula, sem trocar
        // a âncora — mesmo resultado de segurar Shift+seta várias vezes, só que num clique só
        // (estilo Excel: Shift+clique estende o intervalo a partir da última célula ativa).
        if (ev.shiftKey && selAnchor) {
          ev.preventDefault();
          if (multiSelCells.length) setMultiSelCells([]);
          setSelectedCell({ taskId, colId });
          rowClickHandledRef.current = true;
          listaScrollRef.current?.focus?.({ preventScroll: true });
          return;
        }
        // Ctrl+clique numa célula: alterna ela dentro de multiSelCells — células SOLTAS,
        // podem ser de linhas/colunas diferentes, sem formar retângulo (estilo Excel).
        // Continua movendo selectedCell/selAnchor pra cá: ela vira a "ativa" (F2/digitar
        // direto/setas seguem funcionando nela, igual sempre funcionou). Marcar a LINHA
        // inteira com Ctrl continua existindo, só que exclusivamente pela calha (número da
        // linha) — Ctrl+clique NA CÉLULA fazia a mesma coisa hoje (redundante com a calha),
        // e não sobrava nenhum jeito de marcar só células específicas.
        setSelectedCell({ taskId, colId });
        setSelAnchor({ taskId, colId });
        isSelectingRef.current = true; // inicia possível arraste de intervalo
        if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          // A seleção de antes (célula ou intervalo) entra na lista no primeiro Ctrl+clique.
          const anterior = rangeCellList();
          if (multiSel.length) setMultiSel([]);
          setMultiSelCells(cs => alternarCelulaMarcada(cs, anterior, { taskId, colId }));
        } else {
          if (multiSelCells.length) setMultiSelCells([]);
          setSelectedId(taskId);
          setMultiSel([]);
        }
        rowClickHandledRef.current = true;
        listaScrollRef.current?.focus?.({ preventScroll: true });
        if (prevMd) prevMd(ev);
      },
      onMouseEnter: () => {
        // Estende o intervalo enquanto arrasta com o botão pressionado
        if (isSelectingRef.current) setSelectedCell({ taskId, colId });
      },
    }, cell.props.children, fillHandleEl);
  };

  // Limpa seleção se o item selecionado for excluído
  React.useEffect(() => {
    if (selectedId && !etapas.find(e => e.id === selectedId)) setSelectedId(null);
    setMultiSel(ms => ms.filter(id => etapas.find(e => e.id === id)));
  }, [etapas, selectedId]);

  // Insere `count` tarefas em branco acima ou abaixo da tarefa de referência, todas
  // de uma vez (um único onCommit) — necessário para count > 1, já que onCommit
  // sucessivos a partir do mesmo `etapas` (closure) se sobrescreveriam.
  const insertBlankRows = (referenceId, position, count = 1, milestone = false) => {
    const refIdx = etapas.findIndex(e => e.id === referenceId);
    if (refIdx < 0) return;
    const ref = etapas[refIdx];
    let base = [...etapas];
    const blanks = Array.from({ length: count }, () => {
      const blank = {
        id:            nextEtapaId(base),
        displayId:     nextDisplayId(base),
        etapa:         milestone ? 'Novo Marco' : 'Nova Tarefa',
        inicio:        projectStartOffset(etapas),
        dur:           milestone ? 0 : 1,
        avanco:        0,
        status:        'upcoming',
        dep:           [],
        milestone,
        nivel:         ref.nivel,
        parentId:      ref.parentId,
        isGroup:       false,
        collapsed:     false,
        responsavel:   '',
        custo:         0,
        custoRealizado: 0,
        showInDist:    false,
        restricaoTipo: 'asap',
        restricaoData: '',
        modo:          'auto',
        customCols:    emptyCustomCols(customCols),
      };
      base = [...base, blank];
      return blank;
    });
    const novas = [...etapas];
    novas.splice(position === 'above' ? refIdx : refIdx + 1, 0, ...blanks);
    onCommit(novas, { silent: true });
    // Limpa a seleção de célula/intervalo antes de marcar a linha nova: sem isso,
    // selectedRowIds() somava a linha antiga (via selectedCell, que ficava intacta)
    // com a linha nova (via selectedId) — o próximo Ctrl++ via 2 linhas "selecionadas"
    // e inseria 2 de uma vez em vez de 1.
    setSelectedCell(null); setSelAnchor(null); setMultiSel([]);
    setSelectedId(blanks[0].id);
  };
  // Insere uma nova tarefa (ou marco, se milestone=true) acima ou abaixo da tarefa de referência
  const insertTask = (referenceId, position, milestone = false) => insertBlankRows(referenceId, position, 1, milestone);

  // Fecha menu de contexto ao clicar fora ou pressionar Escape
  React.useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (ev) => { if (!ev.target.closest('.ctx-menu')) setCtxMenu(null); };
    const onKey  = (ev) => { if (ev.key === 'Escape') setCtxMenu(null); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [ctxMenu]);

  // Devolve o foco pro grid sempre que o menu de contexto fecha (clique num item,
  // Escape ou clique fora) — clicar num <button> do menu (ex.: "Reprogramar restante")
  // dá foco a ele (padrão do Chromium) e o item some do DOM logo em seguida
  // (setCtxMenu(null)), deixando o navegador decidir pra onde o foco vai; se cair num
  // lugar que o atalho global de desfazer não reconheça como INPUT/SELECT/TEXTAREA
  // (Cronograma.jsx), o Ctrl+Z seguinte deveria funcionar mesmo assim — mas sem foco
  // nenhum garantido, não dá pra confirmar sem inspecionar ao vivo. Aqui fecha essa
  // lacuna de vez: o grid (mesmo elemento que já recebe onKeyDown) sempre reganha foco.
  const ctxMenuAbertoRef = React.useRef(false);
  React.useEffect(() => {
    if (ctxMenu) {
      ctxMenuAbertoRef.current = true;
    } else if (ctxMenuAbertoRef.current) {
      ctxMenuAbertoRef.current = false;
      listaScrollRef.current?.focus?.({ preventScroll: true });
    }
  }, [ctxMenu]);

  // Clique fora do card da Lista inteira (ribbon + tabela + popovers/modais internos, todos
  // dentro de listaRef) limpa a seleção de célula/linha — sem isso, criar uma tarefa e clicar
  // em qualquer outro lugar da tela deixava a seleção "presa" visualmente na grade.
  React.useEffect(() => {
    const onDown = (ev) => {
      if (listaRef.current && !listaRef.current.contains(ev.target)) {
        setSelectedCell(null);
        setSelAnchor(null);
        setSelectedId(null);
        setMultiSel([]);
        setMultiSelCols([]);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Atalho Ctrl+L — abre o "Localizar" (estilo Excel/Project) e, apertando de novo, fecha.
  // preventDefault: o navegador usaria Ctrl+L para a barra de endereços. e.repeat: segurar
  // as teclas não pode ficar abrindo e fechando.
  React.useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        if (e.repeat) return;
        setShowLocalizar(v => !v);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  // Atalho F7 — abre "Verificar ortografia" (estilo Word/Project). preventDefault:
  // Chrome/Edge/Firefox usam F7 nativamente para "navegação por cursor" (caret browsing)
  // e abririam um pop-up do navegador por cima da caixa.
  React.useEffect(() => {
    if (readOnly) return;
    const handler = (e) => {
      if (e.key === 'F7' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        setShowOrtografia(v => !v);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [readOnly]);

  // O popover de conflitos da faixa abre a sucessora de um par em conflito por irParaTarefa (a mesma ação
  // do duplo clique da Medição): abre o grupo recolhido e limpa o filtro que escondam a tarefa, seleciona a
  // linha inteira e centraliza. Antes só procurava entre as linhas visíveis (`filtrada`) e desistia em
  // silêncio: com a sucessora dentro de um grupo recolhido, o clique no conflito não fazia nada.

  // ── Localizar (Ctrl+L) ───────────────────────────────────────────────────────
  // Procura em TODAS as colunas visíveis, pelo texto que aparece na célula (colFilterValue), sem
  // diferenciar acento nem caixa (localizarPure.js). Inclui as tarefas de grupos recolhidos: ao ir
  // até uma delas, o grupo abre. Só ficam de fora as escondidas por filtro ativo.
  const rotuloColuna = (colId) => LISTA_COL_DEFS[colId]?.label ?? customCols.find(c => c.id === colId)?.label ?? colId;
  const buscarOcorrencias = ({ contarOcultos = false } = {}) => buscarNaLista({
    todas: etapas,
    candidatas: filtrarLinhas(etapas),
    visiveis: new Set(filtrada.map(e => e.id)),
    colunas: visibleColIds().map(id => ({ id, label: rotuloColuna(id) })),
    termo: localizarTermo,
    // O ID é a posição na grade (rowNumberMap); tarefa em grupo recolhido não tem número, então
    // não casa por ele (colFilterValue cairia no id interno TSK-xxx, que o usuário nunca vê).
    textoDaCelula: (e, colId) => (colId === 'id' ? String(rowNumberMap[e.id] ?? '') : colFilterValue(e, colId).label),
    contarOcultos,
  });
  const selecionarCelula = (taskId, colId) => {
    const cell = { taskId, colId };
    setSelectedCell(cell); setSelAnchor(cell); setSelectedId(taskId);
    // Centraliza a ocorrência no meio da área útil (como o "Ir para tarefa" da Medição). Só "levar para
    // dentro da tela" deixava o resultado colado na borda de baixo, meio escondido atrás do Localizar.
    // centralizarLinha cuida da janela virtual (linha ainda fora do DOM) repetindo até assentar.
    requestAnimationFrame(() => centralizarLinha(taskId));
    // A linha pode ainda não estar renderizada (janela virtual): a coluna rola dois quadros depois.
    requestAnimationFrame(() => requestAnimationFrame(() => scrollColIntoView(taskId, colId)));
  };
  const irParaOcorrencia = (r) => {
    const abrir = new Set(ancestraisRecolhidos(etapas, r.taskId));
    if (!abrir.size) { selecionarCelula(r.taskId, r.colId); return; }
    // Abre os grupos (silencioso e fora do histórico, como o botão de recolher/expandir da linha) e
    // deixa a seleção para o efeito abaixo: só dá para rolar quando a linha entrar em `filtrada`.
    alvoLocalizarRef.current = { taskId: r.taskId, colId: r.colId };
    onCommit(etapas.map(e => (abrir.has(e.id) ? { ...e, collapsed: false } : e)), { silent: true, skipHistory: true });
    setNivelEstruturaValue('');
  };
  React.useEffect(() => {
    const alvo = alvoLocalizarRef.current;
    if (!alvo || !filtrada.some(e => e.id === alvo.taskId)) return;
    alvoLocalizarRef.current = null;
    selecionarCelula(alvo.taskId, alvo.colId);
  }, [filtrada]); // eslint-disable-line react-hooks/exhaustive-deps
  // Resultado escolhido na lista de "Localizar tudo" acompanha a rolagem da própria lista (setas).
  React.useEffect(() => {
    if (localizarSel >= 0) document.querySelector(`[data-resultado="${localizarSel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [localizarSel]);
  const etapaPorId = React.useMemo(() => (localizarResultados ? new Map(etapas.map(e => [e.id, e])) : null), [localizarResultados, etapas]);

  // Vai para a próxima ocorrência, em ciclo.
  const localizarProximo = () => {
    if (!localizarTermo.trim()) return;
    const { itens } = buscarOcorrencias();
    if (!itens.length) { toast('Nenhum resultado encontrado', { tone: 'neutral', icon: 'search' }); return; }
    localizarIdxRef.current = (localizarIdxRef.current + 1) % itens.length;
    if (localizarResultados) setLocalizarSel(localizarIdxRef.current);
    irParaOcorrencia(itens[localizarIdxRef.current]);
  };
  // "Localizar tudo": lista todas as ocorrências (como o Excel); clicar numa leva até a célula.
  const localizarTudo = () => {
    if (!localizarTermo.trim()) return;
    setLocalizarResultados(buscarOcorrencias({ contarOcultos: true }));
    setLocalizarSel(-1);
    localizarIdxRef.current = -1;
  };
  const abrirResultado = (i) => {
    const r = localizarResultados?.itens[i];
    if (!r) return;
    setLocalizarSel(i);
    localizarIdxRef.current = i; // "Localizar próxima" continua a partir daqui
    irParaOcorrencia(r);
  };
  const teclasDaListaDeResultados = (e) => {
    const n = localizarResultados?.itens.length ?? 0;
    if (!n) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); abrirResultado(Math.min(n - 1, localizarSel + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); abrirResultado(Math.max(0, localizarSel - 1)); }
    else if (e.key === 'Enter' && localizarSel >= 0) { e.preventDefault(); abrirResultado(localizarSel); }
  };

  // ── Substituir (Localizar e substituir, estilo Excel) ────────────────────────
  // Só age sobre o NOME da tarefa: WBS e ID (que "Localizar" também casa) são campos
  // derivados, não dá pra "substituir" texto neles.
  const substituirAtual = () => {
    if (readOnly) return;
    const busca = localizarTermo.trim();
    if (!busca) return;
    const buscaLower = busca.toLowerCase();
    const alvo = filtrada.find(e => (e.etapa || '').toLowerCase().includes(buscaLower));
    if (!alvo) { toast('Nenhuma ocorrência encontrada no nome das tarefas', { tone: 'neutral', icon: 'search' }); return; }
    const regex = new RegExp(busca.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    handleCellSave(alvo.id, 'etapa', alvo.etapa.replace(regex, substituirTermo));
    const cell = { taskId: alvo.id, colId: 'etapa' };
    setSelectedCell(cell); setSelAnchor(cell); setSelectedId(alvo.id);
    scrollRowIntoView(alvo.id);
  };
  const substituirTodos = () => {
    if (readOnly) return;
    const busca = localizarTermo.trim();
    if (!busca) return;
    const buscaLower = busca.toLowerCase();
    // Com células/linhas selecionadas na grade, restringe a troca só a elas (estilo Excel
    // "substituir na seleção") — sem seleção, continua valendo pra todas as tarefas visíveis.
    const selecao = selectedRowIds();
    const escopo = selecao.size ? filtrada.filter(e => selecao.has(e.id)) : filtrada;
    const alvoIds = new Set(escopo.filter(e => (e.etapa || '').toLowerCase().includes(buscaLower)).map(e => e.id));
    if (!alvoIds.size) { toast('Nenhuma ocorrência encontrada no nome das tarefas', { tone: 'neutral', icon: 'search' }); return; }
    const regex = new RegExp(busca.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let count = 0;
    const novas = etapas.map(e => {
      if (!alvoIds.has(e.id)) return e;
      const novoNome = (e.etapa || '').replace(regex, substituirTermo);
      if (novoNome === e.etapa) return e;
      count++;
      return { ...e, etapa: novoNome };
    });
    if (!count) { toast('Nenhuma ocorrência encontrada no nome das tarefas', { tone: 'neutral', icon: 'search' }); return; }
    onCommit(novas); // um único passo de undo pro lote inteiro, como o resto do app
    toast(`${count} tarefa${count === 1 ? '' : 's'} atualizada${count === 1 ? '' : 's'}`, { tone: 'success', icon: 'check' });
  };

  // ── Verificador ortográfico (F7) ─────────────────────────────────────────────
  const focarTarefaOrtografia = (taskId) => {
    const alvo = filtrada.find(e => e.id === taskId);
    if (!alvo) return;
    const cell = { taskId: alvo.id, colId: 'etapa' };
    setSelectedCell(cell); setSelAnchor(cell); setSelectedId(alvo.id);
    scrollRowIntoView(alvo.id);
  };
  // "Alterar" (uma ocorrência): reusa handleCellSave, que já tem o guard de no-op e vira
  // 1 passo de undo.
  const alterarPalavraOrtografia = (taskId, inicio, fim, nova) => {
    const alvo = etapas.find(e => e.id === taskId);
    if (!alvo) return;
    const texto = alvo.etapa || '';
    handleCellSave(taskId, 'etapa', texto.slice(0, inicio) + nova + texto.slice(fim));
  };
  // "Alterar todas": troca o token em todos os nomes de tarefa de uma vez, num único
  // commit (não usa handleCellSave tarefa por tarefa, que geraria N passos de undo).
  const alterarPalavraOrtografiaEmTodas = (palavra, nova) => {
    const novas = etapas.map(e => {
      const t = substituirTokens(e.etapa || '', palavra, nova);
      return t === e.etapa ? e : { ...e, etapa: t };
    });
    if (novas.every((e, i) => e === etapas[i])) return;
    onCommit(novas, { silent: true });
  };

  // Atalho Ctrl+F2 — cria vínculos em cadeia entre tarefas de multiSel (na ordem de clique)
  // Ctrl+1 abre/fecha o painel Detalhes e Ctrl+2 abre/fecha o modal Vincular tarefas. Sem Shift nem Alt
  // (AltGr+1 digita "¹" no teclado ABNT2) e sem repetir enquanto a tecla fica pressionada.
  React.useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === '1' || e.key === '2')) {
        e.preventDefault();
        if (e.repeat) return;
        if (e.key === '1') setShowTaskForm(v => !v);
        else if (!readOnly) setShowVincularTarefas(v => !v);
        return;
      }
      if (readOnly) return;
      if (e.ctrlKey && e.key === 'F2') {
        e.preventDefault();
        // O Ctrl+clique na calha define a ordem da cadeia (a linha clicada antes, sem Ctrl, entra
        // na frente: ver alternarLinhaMarcada); senão usa a seleção (calha/célula-range) na
        // ordem visual (de cima para baixo).
        const sel = selectedRowIds();
        const cadeia = multiSel.length >= 2 ? multiSel : filtrada.filter(t => sel.has(t.id)).map(t => t.id);
        if (cadeia.length < 2) { toast('Selecione ao menos 2 tarefas (Ctrl+clique ou pela calha)', { tone: 'warning', icon: 'alert-triangle' }); return; }
        const novas = etapas.map(et => ({ ...et }));
        const recusados = [];
        for (let i = 1; i < cadeia.length; i++) {
          const succ = novas.find(et => et.id === cadeia[i]);
          const predId = cadeia[i - 1];
          if (succ && !(succ.dep || []).some(d => (typeof d === 'string' ? d : d.id) === predId)) {
            // Elo que fecha ciclo (ex.: a cadeia pede 1→2 mas a 1 já depende da 2) é pulado, os outros entram.
            const ciclo = criaCiclo(novas, succ.id, predId);
            if (ciclo) { recusados.push({ succId: succ.id, predId, ciclo }); continue; }
            succ.dep = [...(succ.dep || []), { id: predId, tipo: 'TI', lag: 0 }];
          }
        }
        avisarCiclos(recusados);
        const criados = cadeia.length - 1 - recusados.length;
        if (criados <= 0) return;
        onCommit(autoScheduleFromDeps(novas));
        setMultiSel([]);
        toast(`${criados} vínculo(s) criado(s)`, { tone: 'success', icon: 'check' });
      }
      // Insert — insere linha abaixo da tarefa selecionada
      if (e.key === 'Insert' && selectedId) {
        e.preventDefault();
        insertTask(selectedId, 'below');
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [multiSel, etapas, selectedId, selectedCell, selAnchor, filtrada]);

  // ── Atualização de campo ────────────────────────────────────────────────────
  // Mesmas guardas que a edição de célula única (abrirEdicaoCelula, coluna custoReal)
  // e o drag-fill (GROUP_BLOCKED_FIELDS) já aplicam — colar em bloco (pasteCell/
  // pasteExternalText) ficava de fora e podia gravar Valor Real numa tarefa-resumo
  // (rollup automático a partir dos filhos) ou numa tarefa já vinculada a um item de
  // orçamento (o valor vem do vínculo, não é digitável), descasando o Valor Total
  // (computeCustoOrcadoMap soma Vinculado + Real de cada folha).
  // Fator peso: as mesmas condições da edição de uma célula só (abrirEdicaoCelula): folha, não concluída e dentro de
  // um rateio (a tela mostra "—" fora dele). O cadeado do Distribuir pesos é barrado em applyFieldToEtapa.
  const bloqueiaEdicaoEmMassa = (field, task) =>
    (GROUP_BLOCKED_FIELDS.has(field) && task.isGroup) ||
    (field === 'custoRealizado' && !!valorVinculadoMap[task.id]) ||
    (field === 'fator_peso' && (task.isGroup || !pesoVale(task.id) || effStatus(task) === 'done'));

  // RESCHEDULE_FIELDS/applyFieldToEtapa vêm de scheduleEngine.js — compartilhados com o
  // Formulário de Tarefa do Gantt, que precisa da mesma conversão de valor por campo.
  // Aplica um lote de edições (valor e/ou fmt por célula) num ÚNICO commit — usado no colar
  // de bloco (estilo Excel). Cada edição: { taskId, colId, field?, rawValue?, fmt? }.
  // fmt (quando presente) SUBSTITUI a formatação da coluna alvo (cola formatação da origem).
  const applyBlockEdits = (edits) => {
    if (readOnly || !edits.length) return;
    const byTask = new Map();
    edits.forEach(ed => { if (!byTask.has(ed.taskId)) byTask.set(ed.taskId, []); byTask.get(ed.taskId).push(ed); });
    let reschedule = false;
    // Sucessora é derivada (grava no `dep` de OUTRAS tarefas) — não passa por applyFieldToEtapa
    // como as demais colunas; separada aqui e aplicada depois via applySuccEdits.
    const succEdits = [];
    const recusados = []; // vínculos que fechariam ciclo (descartados; a pessoa é avisada no fim)
    let novas = etapas.map(e => {
      const list = byTask.get(e.id);
      if (!list) return e;
      let ne = e;
      let fmt = { ...(e.fmt || {}) };
      let fmtChanged = false;
      list.forEach(ed => {
        if (ed.field !== undefined) {
          if (ed.field === 'succ') succEdits.push({ taskId: ed.taskId, rawValue: ed.rawValue });
          else if (!bloqueiaEdicaoEmMassa(ed.field, e)) {
            if (ed.field === 'dep') recusados.push(...depsRecusadosPorCiclo(etapas, ed.taskId, ed.rawValue));
            const antes = ne;
            ne = applyFieldToEtapa(ne, ed.field, ed.rawValue, etapas, etapas);
            if (RESCHEDULE_FIELDS.includes(ed.field) && etapaMudouParaAgendamento(antes, ne)) reschedule = true;
          }
        }
        if ('fmt' in ed) {
          const nk = cleanFmtObj({ ...(ed.fmt || {}) });
          if (Object.keys(nk).length) fmt[ed.colId] = nk; else delete fmt[ed.colId];
          fmtChanged = true;
        }
      });
      if (fmtChanged) ne = { ...ne, fmt };
      return ne;
    });
    if (succEdits.length) { novas = applySuccEdits(novas, succEdits, etapas, recusados); reschedule = true; }
    onCommit(reschedule ? autoScheduleFromDeps(novas) : novas, { silent: true });
    avisarCiclos(recusados);
  };
  // Ctrl+Enter durante a edição (estilo Excel): grava o valor digitado em todas as células do intervalo
  // selecionado — e nas células soltas do Ctrl+clique — que sejam da MESMA coluna da célula editada, num
  // commit só (um Ctrl+Z desfaz tudo). Só a mesma coluna: num intervalo de várias colunas, "7" não pode virar
  // nome de tarefa nem data. Sem intervalo, grava só a célula editada (e a seleção não desce).
  const preencherSelecao = (colId, rawValue) => {
    const spec = cellSpec(colId);
    if (readOnly || !spec || !selectedCell) return;
    const vistas = new Set();
    const alvos = [...(multiSelCells.length > 1 ? multiSelCells : rangeCellList()), selectedCell]
      .filter(({ taskId, colId: c }) => {
        const chave = `${taskId}|${c}`;
        if (c !== colId || vistas.has(chave)) return false;
        vistas.add(chave);
        return true;
      });
    applyBlockEdits(alvos.map(({ taskId }) => ({ taskId, colId, field: spec.field, rawValue })));
  };

  // Arraste da alcinha de preenchimento (estilo Excel): a partir da célula (ou intervalo
  // de célula, mesma coluna) selecionada, estende os valores para baixo continuando a série
  // detectada (ver autofillSeries.js). Aplica tudo via applyBlockEdits — mesmo commit único
  // que o colar em bloco usa, então Ctrl+Z desfaz o preenchimento inteiro de uma vez.
  const startFillDrag = (ev, colId) => {
    if (ev.button !== 0 || readOnly || !selectedCell) return;
    const spec = cellSpec(colId);
    if (!spec) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rows = filtrada.map(x => x.id);
    const a = selAnchor || selectedCell;
    let r1 = rows.indexOf(a.taskId), r2 = rows.indexOf(selectedCell.taskId);
    if (r1 < 0 || r2 < 0) return;
    if (r1 > r2) [r1, r2] = [r2, r1];
    const sourceValues = rows.slice(r1, r2 + 1).map(id => {
      const e = filtrada.find(x => x.id === id);
      return e ? spec.get(e) : '';
    });
    const drag = { colId, field: spec.field, sourceValues, endRowIdx: r2, rows };
    fillDragRef.current = drag;
    document.body.style.cursor = 'crosshair';
    let ptr = { x: ev.clientX, y: ev.clientY };
    let rafId = null;

    // Alvo sob o ponteiro por coordenada (elementFromPoint), não por onMouseEnter: linha
    // fora da janela virtualizada não tem nó no DOM pra disparar mouseenter — mesma razão do
    // arraste de seleção de intervalo (ver useEffect "Arraste de seleção" logo acima).
    const targetRange = () => {
      const sc = listaScrollRef.current;
      if (!sc) return null;
      const tr = document.elementFromPoint(ptr.x, ptr.y)?.closest?.('tr[data-taskid]');
      const hoverId = (tr && sc.contains(tr)) ? tr.getAttribute('data-taskid') : null;
      const hoverIdx = hoverId != null ? drag.rows.indexOf(hoverId) : -1;
      if (hoverIdx <= drag.endRowIdx) return null; // só estende pra baixo
      return drag.rows.slice(drag.endRowIdx + 1, hoverIdx + 1);
    };
    const atualizarPreview = () => {
      const targets = targetRange();
      setFillPreview(targets ? { colId: drag.colId, ids: new Set(targets) } : null);
    };
    const quadro = () => {
      rafId = null;
      if (fillDragRef.current !== drag) return;
      const sc = listaScrollRef.current;
      if (!sc) return;
      // Mesmo grampo de listaCardH/scrollRowIntoView: antes de o card pinar, o fundo do
      // container fica fora da janela (o mouse nunca alcança lá). DOMRect não tem
      // propriedades próprias enumeráveis — constrói o objeto explícito, não espalha.
      const rect = sc.getBoundingClientRect();
      const rectVisivel = { top: rect.top, bottom: Math.min(rect.bottom, window.innerHeight) };
      const passo = passoDeRolagem(ptr.y, rectVisivel, sc.scrollTop, sc.scrollHeight - sc.clientHeight);
      if (passo) {
        sc.scrollTop += passo;
        // Reagenda antes de atualizarPreview(): mesma razão do arraste de seleção (ver
        // useEffect acima) — um erro ali não pode matar o laço de rolagem em silêncio.
        rafId = requestAnimationFrame(quadro);
      }
      try { atualizarPreview(); } catch (e) { logger.warn('falha ao atualizar preview durante auto-scroll', { module: 'cronograma', action: 'autoScrollFillHandle', err: e }); }
    };
    const onMove = (moveEv) => {
      ptr = { x: moveEv.clientX, y: moveEv.clientY };
      atualizarPreview();
      if (rafId == null) rafId = requestAnimationFrame(quadro);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (rafId != null) cancelAnimationFrame(rafId);
      document.body.style.cursor = '';
      fillDragRef.current = null;
      setFillPreview(null);
      const targetIds = targetRange();
      if (!targetIds || !targetIds.length) return;
      const values = computeAutofillSeries(drag.sourceValues, targetIds.length);
      const groupBlocked = GROUP_BLOCKED_FIELDS.has(drag.field);
      const edits = [];
      targetIds.forEach((id, i) => {
        const e = filtrada.find(x => x.id === id);
        if (groupBlocked && e?.isGroup) return; // preserva o rollup do grupo
        edits.push({ taskId: id, colId: drag.colId, field: drag.field, rawValue: values[i] });
      });
      if (edits.length) applyBlockEdits(edits);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Avisa quando algum número digitado em Predecessora/Sucessora não corresponde a
  // nenhuma tarefa real — parseDep descarta esses tokens em silêncio, o que sem aviso
  // parece "a célula não salvou nada" (ver comentário em handleCellSave/handleSuccSave).
  const avisarTokensNaoResolvidos = (rawValue) => {
    const tokens = String(rawValue ?? '').split(/[;,]/).map(s => s.trim()).filter(Boolean);
    if (!tokens.length) return;
    // Resolve contra a lista COMPLETA, a mesma que numera a calha: "3" é a 3ª linha da calha,
    // com filtro ou grupo recolhido ativo.
    const resolvidos = parseDep(rawValue, etapas).length;
    if (resolvidos < tokens.length) {
      const naoResolvidos = tokens.length - resolvidos;
      toast(
        naoResolvidos === 1
          ? 'Não encontrei uma tarefa nessa linha — confira o número da linha digitado.'
          : `Não encontrei ${naoResolvidos} dos números digitados — confira os números das linhas.`,
        { tone: 'warning', icon: 'alert-triangle' }
      );
    }
  };

  // Vínculo cruzado (A depende de B e B de A, ou por cadeia) é recusado como no Project: o vínculo não é
  // gravado e a pessoa é avisada. `recusados` = [{ succId, predId, ciclo }] (ver criaCiclo).
  const avisarCiclos = (recusados) => {
    if (!recusados.length) return;
    toast(resumoDeCiclos(etapas, recusados), { tone: 'warning', icon: 'alert-triangle' });
  };

  const handleCellSave = (id, field, rawValue) => {
    // Tratamento especial para mudança de ID (propaga referências)
    if (field === 'id') {
      const newId = String(rawValue).trim();
      if (!newId || newId === id) return;
      if (etapas.some(x => x.id !== id && x.id === newId)) {
        toast('ID já existe — escolha outro', { tone: 'warning', icon: 'alert-triangle' }); return;
      }
      const novas = etapas.map(e => ({
        ...e,
        id:       e.id === id ? newId : e.id,
        parentId: e.parentId === id ? newId : e.parentId,
        dep:      (e.dep || []).map(d =>
          typeof d === 'string'
            ? (d === id ? newId : d)
            : (d.id === id ? { ...d, id: newId } : d)
        ),
      }));
      if (selectedId === id) setSelectedId(newId);
      onCommit(novas, { silent: true });
      toast('ID atualizado', { tone: 'success', icon: 'check' });
      return;
    }

    // Predecessora digitada sem corresponder a nenhuma tarefa real (ID errado, tarefa
    // ainda sem displayId etc.): parseDep descarta o token em silêncio — sem isso o
    // usuário só vê a célula "não salvar", sem entender por quê.
    if (field === 'dep') { avisarTokensNaoResolvidos(rawValue); avisarCiclos(depsRecusadosPorCiclo(etapas, id, rawValue)); }

    // No-op guard: se o valor não mudou de verdade (ex.: abrir/fechar a célula sem editar,
    // ou digitar o mesmo número), não commita — senão empilha uma entrada idêntica no undo
    // e o Ctrl+Z "desfaz" para um estado igual (parece que não faz nada).
    const cur = etapas.find(e => e.id === id);
    if (cur) {
      const next = applyFieldToEtapa(cur, field, rawValue, etapas, etapas);
      if (JSON.stringify(cur) === JSON.stringify(next)) return;
    }
    onCommit(commitFieldChange(etapas, id, field, rawValue), { silent: true });
    // Devolve o foco pra grade depois de salvar (inclui REMOVER, ao esvaziar a célula) — o
    // caminho de colar/Enter/Ctrl+Z/Esc de cada editor próprio (Predecessora, Custo, Custo
    // Real, Fator Peso) já refocava a grade antes de chegar aqui, mas o de "clicar fora"
    // (onBlur puro) não, e o campo que tinha acabado de fechar (ou o que herdou o foco em
    // seguida) podia continuar sendo um INPUT — o Ctrl+Z global (Cronograma.jsx) ignora a
    // tecla nesse caso, e Desfazer parecia não funcionar depois de editar um desses campos.
    // Sucessora tem o mesmo ajuste em handleSuccSave, abaixo (função própria, não passa por
    // handleCellSave). Os demais campos usam EditableCell, que já refoca sempre (exitEdit).
    if (['dep', 'custo', 'custoRealizado', 'fator_peso'].includes(field)) listaScrollRef.current?.focus?.({ preventScroll: true });
  };

  // Sucessora exibida como texto (estilo Project): displayId + tipo(≠TI) + lag,
  // lidos do link reverso (a predecessora que a etapa sucessora tem apontando para taskId).
  const formatSucc = (taskId) => (succMap[taskId] || []).map(sid => {
    const s = etapaById.get(sid);
    const link = (s?.dep || []).find(d => (typeof d === 'string' ? d : d.id) === taskId);
    const disp = numeroDaLinha(sid);
    const tipo = link && typeof link !== 'string' && link.tipo && link.tipo !== 'TI' ? link.tipo : '';
    const lag  = link && typeof link !== 'string' && link.lag ? ((link.lag > 0 ? '+' : '') + link.lag + 'd') : '';
    return disp + tipo + lag;
  }).join('; ');

  // Exibição das colunas Pred./Suces. com o NOME da tarefa (a edição continua por código).
  const depTipoLag = (d) => {
    if (!d || typeof d === 'string') return '';
    const t = d.tipo && d.tipo !== 'TI' ? d.tipo : '';
    const l = d.lag ? ((d.lag > 0 ? '+' : '') + d.lag + 'd') : '';
    return [t, l].filter(Boolean).join(' ');
  };
  const nomeDaTarefa = (id) => etapaById.get(id)?.etapa || numeroDaLinha(id);
  const formatDepNames = (dep) => (dep || []).map(d => {
    const id = typeof d === 'string' ? d : d.id;
    const tl = depTipoLag(d);
    return nomeDaTarefa(id) + (tl ? ` (${tl})` : '');
  }).join('; ');
  const formatSuccNames = (taskId) => (succMap[taskId] || []).map(sid => {
    const s = etapaById.get(sid);
    const link = (s?.dep || []).find(d => (typeof d === 'string' ? d : d.id) === taskId);
    const tl = depTipoLag(link);
    return nomeDaTarefa(sid) + (tl ? ` (${tl})` : '');
  }).join('; ');

  // Aplica um lote de edições da coluna Sucessora de uma vez (colar em bloco: Ctrl+V numa
  // seleção com várias linhas) — escreve o vínculo reverso (predecessora) nas tarefas-alvo de
  // cada edição, em sequência, recalculando o mapa de sucessoras a cada passo (uma edição pode
  // afetar o que a próxima considera "antiga"). Mesma regra usada por handleSuccSave (uma linha
  // só) — aqui generalizada para N linhas no mesmo commit.
  // `recusados` (opcional): recebe as sucessoras novas descartadas por fecharem ciclo.
  const applySuccEdits = (base, succEdits, resolveList, recusados) => succEdits.reduce((acc, { taskId, rawValue }) => {
    // Sucessora de uma tarefa-resumo não existe pra edição (a coluna já vem em branco pra
    // grupo em toda a Lista). Sem esta guarda, "nenhuma sucessora digitada" (ex.: Delete na
    // célula em branco) era interpretado como "remover todas as sucessoras atuais" — e
    // apagava, na tarefa de OUTRA pessoa, um vínculo real e válido (leaf que aguarda o fim
    // da fase inteira, apontando pro grupo como predecessora).
    const alvoTask = acc.find(e => e.id === taskId);
    if (alvoTask?.isGroup) return acc;
    const alvos   = parseDep(rawValue, resolveList || acc);
    const novoSet = new Map(alvos.filter(a => a.id !== taskId).map(a => [a.id, a]));
    const antigos = new Set(computeSuccessors(acc)[taskId] || []);
    // Sucessora NOVA que fecha ciclo (a própria tarefa já depende dela, direto ou por cadeia) é recusada;
    // as que já eram sucessoras ficam como estão. Os vínculos novos desta mesma edição não se afetam entre
    // si (todos apontam para taskId), então um grafo só serve para conferir todos.
    const grafo = grafoDeAntecessoras(acc);
    Array.from(novoSet.keys()).forEach(id => {
      if (antigos.has(id)) return;
      const ciclo = criaCiclo(acc, id, taskId, grafo);
      if (!ciclo) return;
      novoSet.delete(id);
      if (recusados) recusados.push({ succId: id, predId: taskId, ciclo });
    });
    return acc.map(e => {
      if (e.id === taskId) return e;
      const alvo = novoSet.get(e.id);
      const era  = antigos.has(e.id);
      if (!alvo && !era) return e;
      let dep = (e.dep || []).filter(d => (typeof d === 'string' ? d : d.id) !== taskId);
      if (alvo) dep = [...dep, { id: taskId, tipo: alvo.tipo, lag: alvo.lag }];
      return { ...e, dep };
    });
  }, base);

  // Edita a Sucessora escrevendo o vínculo reverso (predecessora) nas outras tarefas.
  const handleSuccSave = (taskId, raw) => {
    avisarTokensNaoResolvidos(raw);
    const recusados = [];
    const reprog = autoScheduleFromDeps(applySuccEdits(etapas, [{ taskId, rawValue: raw }], etapas, recusados));
    avisarCiclos(recusados);
    if (JSON.stringify(reprog) === JSON.stringify(etapas)) return; // sem mudança real
    onCommit(reprog);
    // Mesmo motivo do campo Predecessora (handleCellSave, acima): sem devolver o foco pra
    // grade, o Ctrl+Z seguinte podia cair com o foco ainda num INPUT/SELECT e o atalho global
    // de Desfazer (Cronograma.jsx) ignora a tecla nesse caso.
    listaScrollRef.current?.focus?.({ preventScroll: true });
  };

  const handleToggleCollapse = (id) => {
    const novas = etapas.map(e => e.id === id ? { ...e, collapsed: !e.collapsed } : e);
    onCommit(novas, { silent: true, skipHistory: true });
    setNivelEstruturaValue(''); // toggle manual de uma linha só: o nível aplicado no combo não reflete mais o estado atual
  };

  // ── Ações (usadas pelo ribbon, menu de contexto e atalhos) ───────────────────
  const handleAddGroup   = () => onCommit(createGroup(selectedId, etapas, customCols), { silent: true });

  const handleDelete = () => {
    if (!selectedId) return;
    setDeleteConfirm([selectedId]);
  };

  // Se a ação fez alguma linha virar tarefa-resumo (isGroup passou a true) e o checkbox
  // "Mostrar tarefas resumo" está desligado, liga ele — senão a linha some da lista bem na
  // hora em que o usuário acabou de criá-la, dando a falsa impressão de que foi excluída.
  const avisarSeVirouGrupo = (novas) => {
    if (showSummaryTasks) return;
    const antes = new Map(etapas.map(e => [e.id, e.isGroup]));
    if (novas.some(e => e.isGroup && !antes.get(e.id))) onToggleSummaryTasks?.();
  };

  // Recuar/Avançar operam sobre TODA a seleção (calha/célula-range, multiSel ou linha única).
  const handleIndent = () => {
    const ids = [...selectedRowIds()];
    if (!ids.length) return;
    const novas = indentTasks(etapas, ids);
    onCommit(novas);
    avisarSeVirouGrupo(novas);
  };

  const handleOutdent = () => {
    const ids = [...selectedRowIds()];
    if (!ids.length) return;
    const novas = outdentTasks(etapas, ids);
    onCommit(novas);
    avisarSeVirouGrupo(novas);
  };

  // Define o modo (auto/manual) de toda a seleção; reagenda em seguida (auto recalcula na hora).
  const setModoSelecao = (modo) => {
    const ids = new Set([...selectedRowIds()]);
    if (!ids.size) return;
    const novas = etapas.map(t => (ids.has(t.id) && !t.isGroup ? { ...t, modo } : t));
    onCommit(autoScheduleFromDeps(novas));
  };
  // Modo comum da seleção (para realçar o botão ativo); null quando misto/sem seleção.
  const modoSelecao = (() => {
    const ids = [...selectedRowIds()].filter(id => !etapas.find(e => e.id === id)?.isGroup);
    if (!ids.length) return null;
    const modos = new Set(ids.map(id => etapas.find(e => e.id === id)?.modo || 'auto'));
    return modos.size === 1 ? [...modos][0] : null;
  })();

  const selForIndent = selectedRowIds();
  const canIndent  = [...selForIndent].some(id => etapas.findIndex(e => e.id === id) > 0);
  const canOutdent = [...selForIndent].some(id => (etapas.find(e => e.id === id)?.nivel || 0) > 0);

  // Atalho Ctrl+Shift+←/→ (recuar/avançar) é tratado dentro do handleListKeyDown,
  // antes da navegação por seta — senão a seta move a célula e "rouba" o atalho.

  // `novas` e a escolha sobre os itens do orçamento vinculados vêm do ExcluirTarefasModal; o
  // commit só mexe nos vínculos depois que a exclusão for gravada.
  const confirmDelete = (novas, acaoVinculos) => {
    if (!deleteConfirm?.length) return;
    const count = etapas.length - novas.length;
    onCommit(novas, { silent: true, ...(acaoVinculos ? { vinculos: acaoVinculos } : {}) });
    setSelectedId(null);
    setSelectedCell(null);
    setDeleteConfirm(null);
    toast(`${count} tarefa${count > 1 ? 's removidas' : ' removida'}`, { tone: 'neutral', icon: 'check' });
  };

  const handleAddCol = (colDef) => {
    const newCols = [...customCols, colDef];
    const novas = etapas.map(e => ({ ...e, customCols: { ...(e.customCols || {}), [colDef.id]: '' } }));
    // Coluna + dados num único ponto de histórico (Ctrl+Z desfaz os dois juntos).
    onCommit(novas, { silent: true, customCols: newCols });
    toast(`Coluna "${colDef.label}" adicionada`, { tone: 'success', icon: 'check' });
  };

  // Exclui uma coluna PERSONALIZADA (não as padrão): remove a definição e o dado em todas as etapas.
  const handleDeleteCol = (colId) => {
    const col = customCols.find(c => c.id === colId);
    if (!col) return;
    const newCols = customCols.filter(c => c.id !== colId);
    const novas = etapas.map(e => {
      const cc = { ...(e.customCols || {}) };
      delete cc[colId];
      return { ...e, customCols: cc };
    });
    // Coluna + dados + visibilidade num único ponto de histórico (Ctrl+Z recria a coluna com os dados).
    const newHidden = new Set(hiddenCols); newHidden.delete(colId);
    onCommit(novas, { silent: true, customCols: newCols, hiddenCols: [...newHidden] });
    setMultiSelCols(prev => prev.filter(c => c !== colId));
    toast(`Coluna "${col.label}" excluída`, { tone: 'neutral', icon: 'check' });
  };

  const exportExcelLista = () => {
    import('xlsx-js-style').then(async mod => {
      const XLSX = mod.utils ? mod : mod.default; // interop: xlsx-js-style não expõe named exports estáticos como o `xlsx`
      const wb      = XLSX.utils.book_new();
      // Colunas visíveis na ordem atual: padrão (colOrder) + personalizadas (customCols não
      // entram em colOrder — mesma composição usada na grade em tela, ex. linha 1008).
      const visCols = [
        ...colOrder.filter(c => !hiddenCols.has(c)),
        ...customCols.filter(c => !hiddenCols.has(c.id)).map(c => c.id),
      ];
      const getLabel = (cid) => {
        if (LISTA_COL_DEFS[cid]) return LISTA_COL_DEFS[cid].label;
        const cc = customCols.find(c => c.id === cid);
        return cc ? cc.label : cid;
      };
      // Formatos por índice de coluna
      const colFmts = {};
      visCols.forEach((cid, i) => {
        if (['custo', 'custoReal', 'saldo', 'custoOrcado', 'valorVinculado'].includes(cid)) { colFmts[i] = '#,##0.00'; return; }
        if (cid === 'avanco' || cid === 'peso') { colFmts[i] = '0.00%'; return; }
        if (cid === 'inicio' || cid === 'fim' || cid === 'restricao') { colFmts[i] = 'DD/MM/YYYY'; return; }
        const cc = customCols.find(c => c.id === cid);
        if (cc) {
          if (cc.type === 'currency') colFmts[i] = '#,##0.00';
          if (cc.type === 'percent')  colFmts[i] = '0.00%';
          if (cc.type === 'date')     colFmts[i] = 'DD/MM/YYYY';
        }
      });
      const getCellVal = (e, cid) => {
        const gv      = e.isGroup ? groupVals[e.id] : null;
        const ini     = gv ? gv.inicio : e.inicio;
        const dur     = gv ? gv.dur    : e.dur;
        const av      = gv ? gv.avanco : e.avanco;
        const cst     = custoEf(e, gv);
        const realCst = e.isGroup
          ? (custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0)
          : (e.custoRealizado || 0);
        if (cid === 'wbs')      return wbsMap[e.id] || '';
        if (cid === 'id')       return rowNumberMap[e.id] ?? e.id;
        if (cid === 'etapa')    return '  '.repeat(e.nivel || 0) + e.etapa;
        if (cid === 'inicio')   return dateToExcelSerial(offsetToDate(ini));
        if (cid === 'fim')      return dateToExcelSerial(offsetToDate(taskEndDisplay({ isGroup: e.isGroup, inicio: ini, dur })));
        if (cid === 'duracao')  return dur;
        if (cid === 'avanco')   return av / 100;
        if (cid === 'custo')    return cst;
        if (cid === 'peso') {
          if (e.isGroup) return '';
          return totalCustoOrcado > 0 ? (custoOrcadoMap[e.id] || 0) / totalCustoOrcado : 0;
        }
        if (cid === 'fatorPeso')      return pesoVale(e.id) ? (e.fator_peso ?? 1) : '';
        if (cid === 'valorVinculado') return valorVinculadoMap[e.id] || '';
        if (cid === 'custoReal') return realCst;
        if (cid === 'custoOrcado') return custoOrcadoMap[e.id] || 0;
        if (cid === 'saldo')    return cst - realCst;
        if (cid === 'resp')     return e.responsavel || '';
        if (cid === 'dep')      return e.isGroup ? '' : formatDepList(e.dep, etapas, linhaMapFull);
        if (cid === 'succ')     return (succMap[e.id] || []).map(numeroDaLinha).join('; ');
        if (cid === 'status')   return e.isGroup ? '' : (effStatus(e) === 'done' ? 'Concluída' : effStatus(e) === 'late' ? 'Atrasada' : 'Futura');
        if (cid === 'restricao') return e.restricaoData ? dateToExcelSerial(offsetToDate(dateToOffset(e.restricaoData))) : '';
        if (cid === 'participa') return e.showInDist ? 'Sim' : 'Não';
        return e.customCols?.[cid] ?? '';
      };
      // Título + subtítulo (obra/data), iguais ao cabeçalho do PDF — depois uma linha em
      // branco de respiro, e só então a tabela (HEADER_ROW é a linha do cabeçalho).
      const HEADER_ROW  = 3;
      const groupRowIdx = []; // índices (0-based, na planilha) das linhas de grupo, pra estilizar
      const dataRows = filtrada.map((e, i) => {
        if (e.isGroup) groupRowIdx.push(HEADER_ROW + 1 + i);
        return visCols.map(cid => getCellVal(e, cid));
      });
      const totalRowIdx = HEADER_ROW + 1 + dataRows.length;
      const rows = [
        [`Lista de Tarefas · ${obraNome}`],
        [`Gerado em ${new Date().toLocaleDateString('pt-BR')}`],
        [],
        visCols.map(getLabel),
        ...dataRows,
        visCols.map(cid => {
          if (cid === 'etapa')    return 'Total';
          if (cid === 'custo')    return totalCustoEf;
          if (cid === 'custoReal') return totalReal;
          if (cid === 'custoOrcado') return totalCustoOrcado;
          if (cid === 'saldo')    return totalCustoEf - totalReal;
          return '';
        }),
      ];
      const ws  = XLSX.utils.aoa_to_sheet(rows, { dateNF: 'DD/MM/YYYY' });
      // Grupos e Total das colunas de valor saem como fórmula de soma dos filhos (regra em excelSomaGrupos.js), para
      // acompanharem quem edita um valor na planilha. A célula guarda também o valor calculado pela tela. Isso vem
      // ANTES do formato numérico e do estilo de grupo abaixo, que só mexem em `.z` e `.s` e preservam a fórmula.
      const COLS_SOMA = ['custoOrcado', 'valorVinculado', 'custoReal'];
      const somas = montarSomasDosGrupos({
        exportadas: filtrada,
        todas: etapas,
        colunas: visCols.flatMap((cid, i) => (COLS_SOMA.includes(cid) ? [i] : [])),
        primeiraLinhaExcel: HEADER_ROW + 2,
      });
      const comFormula = (r, c, f, valor) => {
        const addr = XLSX.utils.encode_cell({ r, c });
        ws[addr] = { t: 'n', v: valor ?? (Number(ws[addr]?.v) || 0), f };
      };
      somas.porLinha.forEach((fs, i) => Object.entries(fs).forEach(([c, f]) => comFormula(HEADER_ROW + 1 + i, Number(c), f)));
      if (somas.total) {
        // O Total não tem valor próprio em toda coluna (Valor Vinculado saía em branco): o valor guardado é a soma das
        // linhas de topo, lida das células já montadas.
        const somaTopo = (c) => somas.linhasDoTotal.reduce((s, linha) => s + (Number(ws[XLSX.utils.encode_cell({ r: linha - 1, c })]?.v) || 0), 0);
        Object.entries(somas.total).forEach(([c, f]) => comFormula(totalRowIdx, Number(c), f, somaTopo(Number(c))));
      }
      const rng = XLSX.utils.decode_range(ws['!ref']);
      for (let R = HEADER_ROW + 1; R <= rng.e.r; R++) {
        Object.entries(colFmts).forEach(([C, z]) => {
          const addr = XLSX.utils.encode_cell({ r: R, c: Number(C) });
          if (ws[addr]) ws[addr].z = z;
        });
      }
      ws['!cols']   = visCols.map(c => ({ wch: Math.max(8, Math.round(getColW(c) / 7)) }));
      ws['!freeze'] = { xSplit: 0, ySplit: HEADER_ROW + 1 };
      ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: visCols.length - 1 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: visCols.length - 1 } },
      ];
      ws['A1'].s = { ...XLSX_TITLE_STYLE };
      ws['A2'].s = { ...XLSX_SUBTITLE_STYLE };
      aplicarEstiloLinha(XLSX, ws, HEADER_ROW, visCols.length, XLSX_HEADER_STYLE);
      groupRowIdx.forEach(r => aplicarEstiloLinha(XLSX, ws, r, visCols.length, XLSX_GROUP_ROW_STYLE));
      aplicarEstiloLinha(XLSX, ws, totalRowIdx, visCols.length, XLSX_TOTAL_ROW_STYLE);
      // Agrupamento do Excel (botões +/- na margem e números 1, 2, 3 no canto): cada linha leva o nível dela na EAP, contado
      // só entre as linhas que saem (grupo recolhido na Lista sai sem as filhas). O pai fica acima das filhas, como na Lista.
      // Título, cabeçalho e Total não entram, e nada é escondido: a planilha abre expandida.
      const maiorNivel = aplicarAgrupamentoNaPlanilha(ws, HEADER_ROW + 1, niveisDeAgrupamento(filtrada));
      XLSX.utils.book_append_sheet(wb, ws, 'Tarefas');
      const nomeArquivo = `lista-tarefas-${new Date().toISOString().slice(0, 10)}.xlsx`;
      if (maiorNivel > 0) {
        // A biblioteca não grava o outlineLevelRow (maior nível de linha), que o Excel usa para desenhar a margem do
        // agrupamento: ele entra por dentro do zip, como a anotação formatada da Medição.
        try {
          const bytes  = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          const fflate = await import('fflate');
          const novo   = aplicarNivelDeLinhaNoXlsx(bytes, maiorNivel, fflate);
          const url = URL.createObjectURL(new Blob([novo], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
          const a = document.createElement('a');
          a.href = url; a.download = nomeArquivo;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          return;
        } catch { /* não deu para remendar o zip: sai o arquivo da biblioteca logo abaixo, que já traz o agrupamento */ }
      }
      XLSX.writeFile(wb, nomeArquivo);
    });
  };

  const exportPDFLista = async () => {
    setExportingPDF(true);
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc   = new jsPDF({ orientation: 'landscape', unit: 'mm', format: pdfFormat });
      const BRAND = [1, 67, 134];
      const W = doc.internal.pageSize.getWidth();
      const H = doc.internal.pageSize.getHeight();
      doc.setFontSize(13); doc.text(`Lista de Tarefas · ${obraNome}`, 14, 14);
      doc.setFontSize(8);  doc.setTextColor(130);
      doc.text(`Gerado em ${new Date().toLocaleDateString('pt-BR')}`, 14, 20);
      doc.setTextColor(0);
      const visCols    = [
        ...colOrder.filter(c => !hiddenCols.has(c)),
        ...customCols.filter(c => !hiddenCols.has(c.id)).map(c => c.id),
      ];
      const getLabel   = (cid) => LISTA_COL_DEFS[cid]?.label ?? (customCols.find(c => c.id === cid)?.label ?? cid);
      const RIGHT_C    = new Set(['custo', 'custoReal', 'saldo', 'peso', 'avanco', 'duracao', 'id', 'fatorPeso', 'valorVinculado', 'custoOrcado']);
      const CENTER_C   = new Set(['status', 'inicio', 'fim', 'restricao', 'participa']);
      const getPDFVal  = (e, cid) => {
        const gv      = e.isGroup ? groupVals[e.id] : null;
        const ini     = gv ? gv.inicio : e.inicio;
        const dur     = gv ? gv.dur    : e.dur;
        const av      = gv ? gv.avanco : e.avanco;
        const cst     = custoEf(e, gv);
        const realCst = e.isGroup
          ? (custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0)
          : (e.custoRealizado || 0);
        if (cid === 'wbs')       return wbsMap[e.id] || '';
        if (cid === 'id')        return String(rowNumberMap[e.id] ?? e.id);
        if (cid === 'etapa')     return '  '.repeat(e.nivel || 0) + e.etapa;
        if (cid === 'inicio')    return isoToBR(offsetToISO(ini));
        if (cid === 'fim')       return isoToBR(offsetToISO(taskEndDisplay({ isGroup: e.isGroup, inicio: ini, dur })));
        if (cid === 'duracao')   return dur + 'd';
        if (cid === 'avanco')    return av + '%';
        if (cid === 'custo')     return fmtBRL(cst);
        if (cid === 'peso') {
          if (e.isGroup) return '—';
          return totalCustoOrcado > 0 ? ((custoOrcadoMap[e.id] || 0) / totalCustoOrcado * 100).toFixed(1) + '%' : '0.0%';
        }
        if (cid === 'fatorPeso')      return pesoVale(e.id) ? (e.fator_peso ?? 1).toLocaleString('pt-BR') : '—';
        if (cid === 'valorVinculado') return valorVinculadoMap[e.id] ? fmtBRL(valorVinculadoMap[e.id]) : '—';
        if (cid === 'custoReal') return fmtBRL(realCst);
        if (cid === 'custoOrcado') return fmtBRL(custoOrcadoMap[e.id] || 0);
        if (cid === 'saldo')     return fmtBRL(cst - realCst);
        if (cid === 'resp')      return e.responsavel || '';
        if (cid === 'dep')       return e.isGroup ? '' : formatDepList(e.dep, etapas, linhaMapFull);
        if (cid === 'succ')      return (succMap[e.id] || []).map(numeroDaLinha).join('; ');
        if (cid === 'status')    return e.isGroup ? '' : (effStatus(e) === 'done' ? 'Concluída' : effStatus(e) === 'late' ? 'Atrasada' : 'Futura');
        if (cid === 'restricao') return e.restricaoData ? isoToBR(e.restricaoData) : '';
        if (cid === 'participa') return e.showInDist ? 'Sim' : 'Não';
        return String(e.customCols?.[cid] ?? '');
      };
      const body = filtrada.map(e => ({
        _isGroup: e.isGroup,
        vals: visCols.map(cid => getPDFVal(e, cid)),
      }));
      const totRow = visCols.map(cid => {
        if (cid === 'etapa')     return 'Total';
        if (cid === 'custo')     return fmtBRL(totalCustoEf);
        if (cid === 'custoReal') return fmtBRL(totalReal);
        if (cid === 'custoOrcado') return fmtBRL(totalCustoOrcado);
        if (cid === 'saldo')     return fmtBRL(totalCustoEf - totalReal);
        return '';
      });
      // Larguras proporcionais à largura de coluna configurada (getColW), escaladas pra
      // caber exatamente no espaço disponível da página (W menos as margens laterais) —
      // antes era um /4 fixo desatrelado da página/formato/quantidade de colunas, e com
      // muitas colunas visíveis a soma estourava a margem direita.
      // Piso por coluna: valor em R$, WBS, data etc. nunca quebram de linha (a fatia
      // proporcional ficava menor que "R$ 44.771.288,90" e o número partia na casa decimal),
      // então cada uma ganha no mínimo a largura do seu texto mais largo; se nem assim
      // couber na página, a fonte da tabela diminui até caber (ver larguraColunasPdfPure.js).
      const PDF_MARGIN     = { top: 25, right: 14, bottom: 14, left: 14 };
      const larguraDisp    = W - PDF_MARGIN.left - PDF_MARGIN.right;
      const pesos          = visCols.map(cid => getColW(cid));
      const SEM_QUEBRA     = new Set([...RIGHT_C, ...CENTER_C, 'wbs']);
      const PDF_PAD        = 5 / doc.internal.scaleFactor; // mesmo padding padrão do autotable
      const FONTE_BASE     = 10; // a largura do texto é linear no tamanho da fonte: mede uma vez e escala
      doc.setFont('helvetica', 'bold'); // negrito (grupo, cabeçalho, total) é o pior caso
      doc.setFontSize(FONTE_BASE);
      const textoMax = visCols.map((cid, i) => {
        const palavraLonga = Math.max(0, ...getLabel(cid).split(/\s+/).map(p => doc.getTextWidth(p)));
        if (!SEM_QUEBRA.has(cid)) return palavraLonga;
        return Math.max(palavraLonga, doc.getTextWidth(totRow[i]), ...body.map(r => doc.getTextWidth(r.vals[i])));
      });
      doc.setFont('helvetica', 'normal');
      const minimasPara = (fs) => textoMax.map(t => Math.max(10, t * fs / FONTE_BASE + 2 * PDF_PAD + 0.5));
      const FONTES_PDF = [7, 6.5, 6, 5.5, 5];
      const fonteTab   = FONTES_PDF.find(fs => minimosCabem(minimasPara(fs), larguraDisp)) ?? FONTES_PDF[FONTES_PDF.length - 1];
      const larguras   = repartirLarguras(pesos, minimasPara(fonteTab), larguraDisp);
      const colStyles = Object.fromEntries(visCols.map((cid, i) => [i, {
        halign: RIGHT_C.has(cid) ? 'right' : CENTER_C.has(cid) ? 'center' : 'left',
        cellWidth: larguras[i],
      }]));
      autoTable(doc, {
        startY: 25,
        head: [visCols.map(getLabel)],
        body: body.map(r => r.vals),
        foot: [totRow],
        theme: 'grid',
        styles: { cellPadding: PDF_PAD },
        headStyles: { fillColor: BRAND, textColor: 255, fontSize: fonteTab, fontStyle: 'bold' },
        bodyStyles: { fontSize: fonteTab, textColor: 40 },
        alternateRowStyles: { fillColor: [248, 249, 250] },
        footStyles: { fillColor: [225, 232, 242], fontStyle: 'bold', fontSize: fonteTab },
        columnStyles: colStyles,
        margin: PDF_MARGIN,
        didParseCell: (data) => {
          if (data.section === 'body' && body[data.row.index]?._isGroup) {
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
      doc.save(`lista-tarefas-${new Date().toISOString().slice(0, 10)}.pdf`);
    } finally { setExportingPDF(false); }
  };

  const btnStyle = { fontSize: 12, padding: '4px 10px', height: 30, gap: 5, display: 'flex', alignItems: 'center' };
  // Altura única do card (não depende de `listaDocTop`) — assim o documento sempre tem
  // espaço de rolagem suficiente pra levar o topo do card até o gatilho de congelamento,
  // não importa quão alta seja a seção de cards de indicador acima (se dependesse de
  // docTop, a altura pré-scroll encolheria conforme os cards ficassem mais altos, quase
  // zerando a rolagem disponível).
  const listaCardH = `calc(100vh - ${topbarH + 10}px)`;

  // Linha clicada com botão direito — controla se "Reprogramar restante" aparece no menu
  // de contexto (só para folha com avanço parcial, 1–99%).
  const ctxMenuTask     = ctxMenu ? etapas.find(e => e.id === ctxMenu.taskId) : null;
  const podeReprogramar = !!ctxMenuTask && !ctxMenuTask.isGroup && ctxMenuTask.avanco >= 1 && ctxMenuTask.avanco <= 99;
  // Grupo cuja distribuição de pesos o menu abre: o grupo mais próximo, da linha para cima, que recebe itens do
  // orçamento direto (é o que o modal reparte). Sem ele, o item não aparece.
  const grupoPesosId = onIrParaDistribuicao && ctxMenu?.kind === 'row'
    ? alvoDistribuicao({ etapas, id: ctxMenu.taskId, comVinculo: (id) => !!vinculadoIds?.has(id) })
    : null;
  const grupoPesos = grupoPesosId != null ? etapas.find(e => e.id === grupoPesosId) : null;
  // Grupo sem nenhuma subtarefa (ficou vazio ou é um "Novo grupo" que não foi preenchido): o menu oferece
  // "Converter em tarefa". Com filhos o grupo é de verdade, e Recuar/Avançar cuidam dele.
  const ehGrupoVazio = !!ctxMenuTask?.isGroup && !etapas.some(e => e.parentId === ctxMenuTask.id);

  return (
    <>
    {/* Sentinela: marca onde o card fixo começa (para detectar quando prender) */}
    <div ref={listaSentinelRef} aria-hidden="true" style={{ height: 0 }} />
    {/* Espaçador: preserva a altura do fluxo quando o card fixo sai do fluxo (position:fixed) */}
    {listaPinned && <div aria-hidden="true" style={{ marginTop: 8, height: listaCardH }} />}

    {/* Card FIXO: menu em abas (ribbon) + banda + cabeçalho + tabela; congela sob a topbar */}
    <div ref={listaRef} className="card"
      style={listaPinned
        ? { position: 'fixed', top: topbarH + 10, left: listaPinned.left, width: listaPinned.width, height: listaCardH, zIndex: 5, margin: 0, display: 'flex', flexDirection: 'column' }
        : { marginTop: 8, height: listaCardH, display: 'flex', flexDirection: 'column' }
      }>

      {/* ── Menu em abas (ribbon estilo MS Project): Tarefa | Inserir | Exibir ─── */}
      {(() => {
        const hasTarget = !!(selectedCell || selectedId);
        const temFiltro = !!(filtroResp || filtroPreset || filtroTaskIds.length || filtroTexto || filtroVinculo || Object.keys(columnFilters).length || sortSpec);
        const limparFiltros = () => { limparFiltrosDaLista(); setSortSpec(null); };
        const tglStyle = (on) => ({
          ...btnStyle, height: 28, padding: '2px 9px', fontWeight: 700,
          background: on ? 'var(--brand)' : 'var(--surface)', color: on ? '#fff' : 'var(--text)',
          border: '1px solid var(--border)', borderRadius: 6,
        });
        const size = activeFmt.fontSize || pendingFontSize || 11;
        const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
        const sizeOpts = FONT_SIZES.includes(size) ? FONT_SIZES : [...FONT_SIZES, size].sort((a, b) => a - b);
        const div = () => <span style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 2px' }} />;
        const iconBtn = { ...btnStyle, height: 28, width: 30, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6 };
        // Botão de comando com rótulo (estilo ribbon)
        const cmdBtn = { ...btnStyle, height: 28, fontSize: 12, padding: '2px 10px', display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' };
        // Estilos dos grupos estilo ribbon (Excel)
        const groupBox = { display: 'inline-flex', flexDirection: 'column', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)', padding: '4px 6px 2px', flexShrink: 0 };
        // minHeight >= altura real de 2 linhas (selects podem passar de 26px em alguns
        // navegadores, ~60px no total). Com margem, TODO grupo (1 ou 2 linhas) fica com a
        // mesma altura, então a faixa não varia entre as abas.
        const groupContent = { display: 'flex', flexDirection: 'column', gap: 4, flex: 1, justifyContent: 'center', minHeight: 64 };
        const rowStyle = { display: 'flex', alignItems: 'center', gap: 4 };
        const caption = { textAlign: 'center', fontSize: 9.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginTop: 3 };
        const tabBtn = (on) => ({ padding: '6px 15px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', border: 'none', background: on ? 'var(--surface)' : 'transparent', color: on ? 'var(--brand)' : 'var(--text-muted)', borderBottom: on ? '2px solid var(--brand)' : '2px solid transparent' });

        // Abas: Tarefa/Inserir só quando editável; Exibir, Filtro e Cadastro sempre.
        const tabs = readOnly
          ? [{ id: 'exibir', label: 'Exibir' }, { id: 'filtro', label: 'Filtro' }, { id: 'cadastro', label: 'Cadastro' }, { id: 'exportar', label: 'Exportar' }]
          : [{ id: 'tarefa', label: 'Tarefa' }, { id: 'inserir', label: 'Inserir' }, { id: 'exibir', label: 'Exibir' }, { id: 'filtro', label: 'Filtro' }, { id: 'cadastro', label: 'Cadastro' }, { id: 'exportar', label: 'Exportar' }];
        const curTab = tabs.some(t => t.id === activeTab) ? activeTab : tabs[0].id;

        return (
          <>
            {/* Tira de abas + status + recolher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'var(--surface-muted)', borderBottom: '1px solid var(--border)', padding: '0 6px' }}>
              {tabs.map(t => (
                <button key={t.id} style={tabBtn(t.id === curTab)} onClick={() => setActiveTab(t.id)}>{t.label}</button>
              ))}
              <div style={{ flex: 1 }} />
              {multiSel.length > 0 && (
                <span title="Vincula na ordem em que as linhas foram clicadas: a primeira vira predecessora da segunda, a segunda da terceira..."
                  style={{ fontSize: 11.5, color: 'var(--brand)', fontWeight: 600, padding: '3px 10px', background: 'var(--brand-tint)', borderRadius: 20 }}>
                  {multiSel.length} selecionadas · Ctrl+F2 para vincular
                </span>
              )}
              {selectedId && !multiSel.length && (
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{selectedId} selecionado</span>
              )}
              {!readOnly && tarefasLivresFora.length > 0 && (
                <button type="button" onClick={() => setShowTarefasLivres(true)}
                  title="Tarefas sem predecessora e sem restrição que não estão no início do projeto. Clique para levar ao início ou manter a data."
                  style={{ fontSize: 11.5, color: 'var(--warning)', fontWeight: 600, padding: '3px 10px', background: 'var(--warning-bg)', border: 'none', borderRadius: 20, cursor: 'pointer', marginRight: 8 }}>
                  {tarefasLivresFora.length} sem predecessora fora do início
                </button>
              )}
              <ConflitosPopover ativos={conflitosAtivos} confirmados={conflitosConfirmados} etapas={etapas}
                numeroDaLinha={numeroDaLinha} onAbrir={irParaTarefa}
                onOk={onConflitoOk} onDesfazer={onConflitoOkDesfazer} podeEditar={!readOnly && !!onConflitoOk} />
              <span style={{ fontSize: 11.5, color: 'var(--text-faint)', marginLeft: 8 }}>{visible.length} de {etapas.length} tarefas</span>
              <button
                onClick={() => setRibbonCollapsed(v => !v)}
                title={ribbonCollapsed ? 'Mostrar menu' : 'Ocultar menu'}
                style={{ marginLeft: 8, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ transform: ribbonCollapsed ? 'rotate(-90deg)' : 'none', transition: 'transform .12s' }}><polyline points="6 9 12 15 18 9"/></svg>
              </button>
            </div>

            {/* Corpo do ribbon (aba ativa). flexWrap sem overflow: os grupos quebram em telas
               estreitas em vez de gerar um container de scroll (que recortaria o popover de Colunas). */}
            {!ribbonCollapsed && (
              <div style={{ display: 'flex', alignItems: 'stretch', gap: 8, flexWrap: 'wrap', padding: '6px 8px', minHeight: 62 }}>

                {/* ══ Aba TAREFA ══ */}
                {curTab === 'tarefa' && !readOnly && (
                  <>
                    {/* Grupos de formatação — atenuados quando não há alvo (exceto pincel) */}
                    <div style={{ display: 'inline-flex', alignItems: 'stretch', gap: 8, opacity: hasTarget ? 1 : 0.5, pointerEvents: hasTarget || painterOn ? 'auto' : 'none' }}>
                      {/* Fonte */}
                      <div style={groupBox}>
                        <div style={groupContent}>
                          <div style={rowStyle}>
                            <select
                              value={activeFmt.fontFamily || pendingFontFamily || ''}
                              onChange={(ev) => applyFontFamily(ev.target.value || false)}
                              title="Tipo da fonte"
                              style={{ height: 26, fontSize: 12, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text)', padding: '0 4px', width: 118, flexShrink: 0, cursor: 'pointer' }}
                            >
                              <option value="">Padrão</option>
                              <option value="Arial, sans-serif">Arial</option>
                              <option value="Calibri, 'Segoe UI', sans-serif">Calibri</option>
                              <option value="Verdana, sans-serif">Verdana</option>
                              <option value="Tahoma, sans-serif">Tahoma</option>
                              <option value="Georgia, serif">Georgia</option>
                              <option value="'Times New Roman', serif">Times New Roman</option>
                              <option value="'Courier New', monospace">Courier New</option>
                            </select>
                            <select
                              value={size}
                              onChange={(ev) => applyFontSize(Number(ev.target.value))}
                              title="Tamanho da fonte"
                              style={{ height: 26, width: 56, fontSize: 12, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text)', padding: '0 4px', flexShrink: 0, cursor: 'pointer' }}
                            >
                              {sizeOpts.map(s => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </div>
                          <div style={rowStyle}>
                            <button style={tglStyle(activeFmt.bold)} onClick={() => applyFmt({ bold: !activeFmt.bold })} title="Negrito (Ctrl+B)">N</button>
                            <button style={{ ...tglStyle(activeFmt.italic), fontStyle: 'italic' }} onClick={() => applyFmt({ italic: !activeFmt.italic })} title="Itálico (Ctrl+I)">I</button>
                            <button style={{ ...tglStyle(activeFmt.underline), textDecoration: 'underline' }} onClick={() => applyFmt({ underline: !activeFmt.underline })} title="Sublinhado (Ctrl+U)">S</button>
                            {div()}
                            <button style={tglStyle(activeFmt.align === 'left')} onClick={() => applyFmt({ align: activeFmt.align === 'left' ? false : 'left' })} title="Alinhar à esquerda">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="15" y2="12" /><line x1="3" y1="18" x2="18" y2="18" /></svg>
                            </button>
                            <button style={tglStyle(activeFmt.align === 'center')} onClick={() => applyFmt({ align: activeFmt.align === 'center' ? false : 'center' })} title="Centralizar">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6" x2="21" y2="6" /><line x1="6" y1="12" x2="18" y2="12" /><line x1="5" y1="18" x2="19" y2="18" /></svg>
                            </button>
                            <button style={tglStyle(activeFmt.align === 'right')} onClick={() => applyFmt({ align: activeFmt.align === 'right' ? false : 'right' })} title="Alinhar à direita">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6" x2="21" y2="6" /><line x1="9" y1="12" x2="21" y2="12" /><line x1="6" y1="18" x2="21" y2="18" /></svg>
                            </button>
                            {div()}
                            <ColorMenu label="Fundo" title="Cor de preenchimento" value={activeFmt.bg}
                              onPick={(c) => applyFmt({ bg: c })} onClear={() => applyFmt({ bg: false })} clearLabel="Sem preenchimento"
                              icon={<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m19 11-8-8-8.5 8.5a2 2 0 0 0 0 3L8 20a2 2 0 0 0 3 0l8-8Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/></svg>} />
                            <ColorMenu label="Texto" title="Cor da fonte" value={activeFmt.color}
                              onPick={(c) => applyFmt({ color: c })} onClear={() => applyFmt({ color: false })} clearLabel="Cor automática"
                              icon={<span style={{ fontWeight: 800, fontSize: 13, lineHeight: 1 }}>A</span>} />
                          </div>
                        </div>
                        <div style={caption}>Fonte</div>
                      </div>

                      {/* Recuo */}
                      <div style={groupBox}>
                        <div style={{ ...groupContent, justifyContent: 'center' }}>
                          <div style={rowStyle}>
                            <button style={{ ...iconBtn, opacity: canOutdent ? 1 : 0.4 }} onClick={handleOutdent} disabled={!canOutdent}
                              title="Promover — subir um nível hierárquico (Ctrl+Shift+←)">
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="7 8 3 12 7 16"/><line x1="21" y1="6" x2="11" y2="6"/><line x1="21" y1="12" x2="11" y2="12"/><line x1="21" y1="18" x2="11" y2="18"/></svg>
                            </button>
                            <button style={{ ...iconBtn, opacity: canIndent ? 1 : 0.4 }} onClick={handleIndent} disabled={!canIndent}
                              title="Recuar — tornar subtarefa da linha acima (Ctrl+Shift+→)">
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 8 7 12 3 16"/><line x1="21" y1="6" x2="11" y2="6"/><line x1="21" y1="12" x2="11" y2="12"/><line x1="21" y1="18" x2="11" y2="18"/></svg>
                            </button>
                          </div>
                        </div>
                        <div style={caption}>Recuo</div>
                      </div>

                      {/* Formatação */}
                      <div style={groupBox}>
                        <div style={{ ...groupContent, justifyContent: 'center' }}>
                          <div style={rowStyle}>
                            <button style={{ ...tglStyle(painterOn), width: 30, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                              onClick={() => {
                                if (painterOn) { setPainterOn(false); setMarquee(null); return; }
                                painterRef.current = { ...activeFmt };
                                setPainterOn(true);
                                // Moldura tracejada na célula de origem. Com coluna ou linha inteira como origem
                                // não há uma célula para contornar: fica só o cursor de pincel.
                                if (selectedCell && !multiSelCols.length) showMarquee(true); else setMarquee(null);
                              }}
                              title="Pincel: copia a formatação da seleção; clique numa célula para aplicar">
                              <Icon name="edit" size={14} />
                            </button>
                            <button style={iconBtn} onClick={clearFmt} title="Limpar formatação da seleção">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7V4h16v3"/><path d="M5 20h6"/><path d="M13 4 8 20"/><line x1="15" y1="15" x2="20" y2="20"/><line x1="20" y1="15" x2="15" y2="20"/></svg>
                            </button>
                          </div>
                        </div>
                        <div style={caption}>Formatação</div>
                      </div>
                    </div>

                    {/* Modo da tarefa (auto/manual) — aplica à seleção */}
                    <div style={{ ...groupBox, opacity: hasTarget ? 1 : 0.5, pointerEvents: hasTarget ? 'auto' : 'none' }}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={{ ...cmdBtn, width: '100%', color: modoSelecao === 'auto' ? 'var(--brand)' : undefined, background: modoSelecao === 'auto' ? 'var(--brand-tint)' : undefined }}
                            onClick={() => setModoSelecao('auto')} title="Agendamento automático: datas calculadas pelas dependências">
                            <Icon name="clock" size={13} /> Automático
                          </button>
                        </div>
                        <div style={rowStyle}>
                          <button style={{ ...cmdBtn, width: '100%', color: modoSelecao === 'manual' ? 'var(--brand)' : undefined, background: modoSelecao === 'manual' ? 'var(--brand-tint)' : undefined }}
                            onClick={() => setModoSelecao('manual')} title="Agendamento manual: datas fixas, não reagenda por dependências nem arraste">
                            <Icon name="pin" size={13} /> Manual
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Modo</div>
                    </div>

                    {/* Área de transferência (Recortar/Copiar/Colar) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={() => cutSelection()} title="Recortar (Ctrl+X)">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>
                            Recortar
                          </button>
                          <button style={cmdBtn} onClick={() => (selectedCell ? copyCell() : copyRow())} title="Copiar (Ctrl+C)">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                            Copiar
                          </button>
                          <button style={cmdBtn} onClick={() => pasteSmart('all')} title="Colar (Ctrl+V)">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>
                            Colar
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Área de transferência</div>
                    </div>

                    {/* Edição (sempre ativa; Excluir depende de seleção) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={{ ...rowStyle, justifyContent: 'space-between' }}>
                          <button style={{ ...iconBtn, opacity: canUndo ? 1 : 0.5 }} onClick={undo} disabled={!canUndo} title="Desfazer (Ctrl+Z)">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7v6h6"/><path d="M3 13C5.5 8 10 5 15 5c4 0 7 2.5 7 6s-3 6-7 6H12"/></svg>
                          </button>
                          <button style={{ ...iconBtn, opacity: canRedo ? 1 : 0.5 }} onClick={redo} disabled={!canRedo} title="Refazer (Ctrl+Y)">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 7v6h-6"/><path d="M21 13C18.5 8 14 5 9 5c-4 0-7 2.5-7 6s3 6 7 6H12"/></svg>
                          </button>
                        </div>
                        {isAdmin && (
                          <div style={rowStyle}>
                            <button style={{ ...cmdBtn, width: '100%', color: selectedId ? 'var(--danger)' : undefined, opacity: selectedId ? 1 : 0.5 }} onClick={handleDelete} disabled={!selectedId} title="Excluir a tarefa selecionada (Delete ou Ctrl+-)">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                              Excluir
                            </button>
                          </div>
                        )}
                      </div>
                      <div style={caption}>Edição</div>
                    </div>

                    {/* Revisão (verificador ortográfico, estilo Word/Project) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={() => setShowOrtografia(true)} title="Verificar ortografia dos nomes das tarefas (F7)">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20 9 4h2l5 16"/><path d="M6 14h8"/><circle cx="19" cy="18" r="2.5"/><path d="M19 12v3.5"/></svg>
                            Ortografia
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Revisão</div>
                    </div>
                  </>
                )}

                {/* ══ Aba INSERIR ══ */}
                {curTab === 'inserir' && !readOnly && (
                  <>
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={{ ...cmdBtn, opacity: selectedId ? 1 : 0.5 }} onClick={() => insertTask(selectedId, 'above')} disabled={!selectedId} title="Inserir linha acima da selecionada (Ctrl++)">↑ Acima</button>
                          <button style={{ ...cmdBtn, opacity: selectedId ? 1 : 0.5 }} onClick={() => insertTask(selectedId, 'below')} disabled={!selectedId} title="Inserir linha abaixo da selecionada (Insert)">↓ Abaixo</button>
                          <button style={{ ...cmdBtn, opacity: selectedId ? 1 : 0.5 }} onClick={() => insertTask(selectedId, 'below', true)} disabled={!selectedId} title="Inserir um marco (evento de duração zero) abaixo da tarefa selecionada">◆ Marco</button>
                        </div>
                      </div>
                      <div style={caption}>Tarefas</div>
                    </div>

                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={{ ...rowStyle, justifyContent: 'center' }}>
                          <button style={iconBtn} onClick={() => setShowPavimentos(true)} title="Inserir pavimentos automaticamente como subtarefas">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="4" rx="1"/><rect x="3" y="17" width="18" height="4" rx="1"/></svg>
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Estrutura</div>
                    </div>

                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={{ ...rowStyle, justifyContent: 'center' }}>
                          <button style={iconBtn}
                            onClick={() => setShowVincularTarefas(true)}
                            title="Vincular predecessoras e sucessoras em lote (Ctrl+2). Com 2 ou mais linhas selecionadas, Ctrl+F2 vincula na ordem do clique.">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.5 7.5 15.5 16.5"/></svg>
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Dependências</div>
                    </div>

                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={() => setShowImportEAP(true)} title="Importar uma EAP pronta de planilha Excel/CSV">
                            <Icon name="upload" size={13} /> Importar EAP
                          </button>
                        </div>
                      </div>
                      <div style={caption}>EAP</div>
                    </div>

                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={() => setShowAddCol(true)} title="Adicionar coluna personalizada">
                            <Icon name="plus" size={13} /> Nova coluna
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Colunas</div>
                    </div>
                  </>
                )}

                {/* ══ Aba EXIBIR ══ (conjunto inicial; refinar depois) */}
                {curTab === 'exibir' && (
                  <>
                    {/* Colunas (mostrar/ocultar) com popover ancorado */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <div ref={colPanelRef} style={{ position: 'relative' }}>
                            <button style={{ ...cmdBtn, position: 'relative' }} onClick={() => setShowColPanel(v => !v)} title="Mostrar/ocultar colunas">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
                              Colunas{hiddenCols.size > 0 && <span style={{ marginLeft: 4, background: 'var(--brand)', color: 'white', borderRadius: 10, fontSize: 10, padding: '0 5px' }}>{hiddenCols.size}</span>}
                            </button>
                            {showColPanel && (
                              <div style={{
                                position: 'absolute', left: 0, top: '100%', marginTop: 4,
                                background: 'var(--surface)', border: '1px solid var(--border)',
                                borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.13)',
                                padding: '8px 0', zIndex: 9999, minWidth: 200,
                                maxHeight: 340, overflowY: 'auto',
                              }}>
                                <div style={{ padding: '4px 14px 8px', fontSize: 11, fontWeight: 600, color: 'var(--text-soft)', textTransform: 'uppercase', letterSpacing: '0.07em', borderBottom: '1px solid var(--border-subtle)' }}>
                                  Visibilidade das colunas
                                </div>
                                {colOrder.filter(c => !LISTA_FROZEN.includes(c)).map(colId => {
                                  const col = LISTA_COL_DEFS[colId];
                                  if (!col) return null;
                                  const colVis = !hiddenCols.has(colId);
                                  return (
                                    <label key={colId} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', cursor: 'pointer', fontSize: 13, color: colVis ? 'var(--text)' : 'var(--text-faint)' }}
                                      onMouseEnter={e => e.currentTarget.style.background = 'var(--surface-hover, rgba(0,0,0,0.04))'}
                                      onMouseLeave={e => e.currentTarget.style.background = ''}>
                                      <input type="checkbox" checked={colVis} onChange={() => toggleColVisibility(colId)}
                                        style={{ accentColor: 'var(--brand)', width: 14, height: 14, cursor: 'pointer' }} />
                                      {col.label}
                                    </label>
                                  );
                                })}
                                {customCols.length > 0 && customCols.map(col => {
                                  const colVis = !hiddenCols.has(col.id);
                                  return (
                                    <label key={col.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', cursor: 'pointer', fontSize: 13, color: colVis ? 'var(--text)' : 'var(--text-faint)' }}
                                      onMouseEnter={e => e.currentTarget.style.background = 'var(--surface-hover, rgba(0,0,0,0.04))'}
                                      onMouseLeave={e => e.currentTarget.style.background = ''}>
                                      <input type="checkbox" checked={colVis} onChange={() => toggleColVisibility(col.id)}
                                        style={{ accentColor: 'var(--brand)', width: 14, height: 14, cursor: 'pointer' }} />
                                      {col.label}
                                    </label>
                                  );
                                })}
                                {hiddenCols.size > 0 && (
                                  <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '6px 14px 2px' }}>
                                    <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 0', color: 'var(--brand)' }}
                                      onClick={() => onHiddenColsChange(new Set())}>
                                      Mostrar todas
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                      <div style={caption}>Colunas</div>
                    </div>

                    {/* Exibição (altura da linha) */}
                    {!readOnly && (
                      <div style={groupBox}>
                        <div style={{ ...groupContent, justifyContent: 'center' }}>
                          <div style={rowStyle}>
                            <button style={cmdBtn} title="Altura da(s) linha(s) selecionada(s), ou de todas se nada estiver selecionado"
                              onClick={() => { const ids = [...selectedRowIds()]; setRowHDialogTargets(ids.length ? ids : filtrada.map(t => t.id)); setShowRowHDialog(true); }}>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="12" x2="3" y2="12"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
                              Altura da linha
                            </button>
                          </div>
                        </div>
                        <div style={caption}>Exibição</div>
                      </div>
                    )}

                    {/* Estrutura de tópicos (expandir/recolher por nível) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <select value={nivelEstruturaValue} title="Expandir/recolher a estrutura por nível (Alt+Shift+* expande tudo, Alt+Shift+- recolhe tudo)"
                            onChange={e => {
                              const v = e.target.value;
                              if (v === '') return;
                              onOutlineLevel?.(Number(v));
                              setNivelEstruturaValue(v);
                              setNivelEstruturaLabel(v === '0' ? 'Tudo expandido' : v === '1' ? 'Tudo recolhido' : `Nível ${v}`);
                            }}
                            style={{ height: 28, fontSize: 12, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text)', padding: '0 6px', cursor: 'pointer' }}>
                            <option value="" disabled>Estrutura…</option>
                            <option value="0">Expandir tudo</option>
                            <option value="1">Recolher tudo</option>
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => <option key={n} value={n}>Nível {n}</option>)}
                          </select>
                        </div>
                      </div>
                      <div style={caption}>{nivelEstruturaLabel ? `Estrutura · ${nivelEstruturaLabel}` : 'Estrutura'}</div>
                    </div>

                    {/* Mostrar/Ocultar (estilo MS Project) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center', alignItems: 'flex-start', gap: 7 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          <input type="checkbox" checked={showProjSummary} onChange={() => onToggleProjSummary?.()} style={{ accentColor: 'var(--brand)' }} />
                          Tarefa Resumo do Projeto
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          <input type="checkbox" checked={showSummaryTasks} onChange={() => onToggleSummaryTasks?.()} style={{ accentColor: 'var(--brand)' }} />
                          Tarefas Resumo
                        </label>
                        <label title="Mostrar/ocultar o painel Detalhes (Ctrl+1)" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          <input type="checkbox" checked={showTaskForm} onChange={() => setShowTaskForm(v => !v)} style={{ accentColor: 'var(--brand)' }} />
                          Detalhes
                        </label>
                      </div>
                      <div style={caption}>Mostrar/Ocultar</div>
                    </div>
                  </>
                )}

                {/* ══ Aba FILTRO ══ */}
                {curTab === 'filtro' && (
                  <>
                    {/* Filtros rápidos: responsável, tarefa pai (mostra pai + toda a descendência) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <input className="input" style={{ height: 26, fontSize: 12, minWidth: 130 }}
                            placeholder="Responsável..." value={filtroResp} onChange={e => setFiltroResp(e.target.value)} />
                          <select className="input" style={{ height: 26, fontSize: 12, width: 140 }}
                            value={filtroVinculo} onChange={e => setFiltroVinculo?.(e.target.value)}>
                            <option value="">Todas (vínculo)</option>
                            <option value="vinculado">Vinculadas</option>
                            <option value="nao_vinculado">Não vinculadas</option>
                          </select>
                        </div>
                        <div style={rowStyle}>
                          <input className="input" style={{ height: 26, fontSize: 12, minWidth: 150 }}
                            placeholder="Buscar tarefa..." value={filtroTexto} onChange={e => setFiltroTexto?.(e.target.value)} />
                          <TaskMultiSelectFilter
                            etapas={etapas} wbsMap={wbsMap}
                            selectedIds={filtroTaskIds} onApply={ids => setFiltroTaskIds?.(ids)}
                            // Largura mínima que comporta o maior texto ("Tarefa: 1408 selecionadas", ~178 px
                            // medidos) e nowrap: com 140 px o texto quebrava em duas linhas dentro dos 26 px do
                            // botão. Fixa para todos os textos, senão a faixa de filtros "pula" ao marcar tarefas.
                            buttonStyle={{ minWidth: 184, whiteSpace: 'nowrap' }}
                          />
                        </div>
                        {temFiltro && (
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{filtrada.length} de {visible.length} exibidas</span>
                        )}
                      </div>
                      <div style={caption}>Filtros rápidos</div>
                    </div>

                    {/* Filtros predefinidos, estilo MS Project */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <select className="input" style={{ height: 26, fontSize: 12, minWidth: 170 }}
                            value={filtroPreset} onChange={e => setFiltroPreset?.(e.target.value)}>
                            {FILTRO_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                          </select>
                        </div>
                        {filtroPreset === 'intervalo' && (
                          <div style={rowStyle}>
                            <input type="date" className="input" style={{ height: 26, fontSize: 12 }}
                              value={filtroPresetRange?.de || ''}
                              onChange={e => setFiltroPresetRange?.(r => ({ ...(r || {}), de: e.target.value }))} />
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>até</span>
                            <input type="date" className="input" style={{ height: 26, fontSize: 12 }}
                              value={filtroPresetRange?.ate || ''}
                              onChange={e => setFiltroPresetRange?.(r => ({ ...(r || {}), ate: e.target.value }))} />
                          </div>
                        )}
                      </div>
                      <div style={caption}>Filtros predefinidos</div>
                    </div>

                    {/* Dados (limpar filtros) */}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={{ ...cmdBtn, opacity: temFiltro ? 1 : 0.5 }} disabled={!temFiltro} onClick={limparFiltros} title="Limpar todos os filtros">
                            <Icon name="filter" size={13} /> Limpar filtros
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Dados</div>
                    </div>
                  </>
                )}

                {/* ══ Aba EXPORTAR ══ */}
                {curTab === 'exportar' && (
                  <div style={groupBox}>
                    <div style={{ ...groupContent, justifyContent: 'center' }}>
                      <div style={rowStyle}>
                        <button style={cmdBtn} onClick={exportExcelLista} title="Exportar para Excel (.xlsx)">
                          <Icon name="download" size={13} /> Excel
                        </button>
                        <select value={pdfFormat} onChange={e => setPdfFormat(e.target.value)} title="Tamanho da folha do PDF"
                          style={{ fontSize: 12, height: 28, padding: '0 4px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}>
                          <option value="a4">A4</option>
                          <option value="a3">A3</option>
                          <option value="a2">A2</option>
                          <option value="a1">A1</option>
                          <option value="a0">A0</option>
                        </select>
                        <button style={{ ...cmdBtn, minWidth: 70 }} onClick={exportPDFLista} disabled={exportingPDF} title="Exportar para PDF">
                          <Icon name="download" size={13} /> {exportingPDF ? 'Gerando…' : 'PDF'}
                        </button>
                      </div>
                    </div>
                    <div style={caption}>Exportar</div>
                  </div>
                )}

                {/* ══ Aba CADASTRO ══ */}
                {curTab === 'cadastro' && (
                  <>
                    {!readOnly && (
                      <div style={groupBox}>
                        <div style={groupContent}>
                          <div style={rowStyle}>
                            <button style={cmdBtn} onClick={onCriarBaseline} title="Salvar o estado atual como linha de base">
                              <Icon name="flag" size={13} /> Criar linha de base
                            </button>
                          </div>
                          <div style={rowStyle}>
                            <button style={{ ...cmdBtn, opacity: baselines.length ? 1 : 0.5 }} disabled={!baselines.length} onClick={onGerenciarBaselines} title="Gerenciar linhas de base">
                              <Icon name="layers" size={13} /> Gerenciar
                            </button>
                          </div>
                        </div>
                        <div style={caption}>Linha de base</div>
                      </div>
                    )}
                    {!readOnly && (
                      <div style={groupBox}>
                        <div style={groupContent}>
                          <div style={rowStyle}>
                            <button style={cmdBtn} onClick={onSalvarRep} title="Salvar o estado atual como reprogramação">
                              <Icon name="clock" size={13} /> Salvar reprogramação
                            </button>
                          </div>
                          <div style={rowStyle}>
                            <button style={{ ...cmdBtn, opacity: reprogramacoes.length ? 1 : 0.5 }} disabled={!reprogramacoes.length} onClick={onGerenciarReps} title="Gerenciar reprogramações">
                              <Icon name="layers" size={13} /> Gerenciar
                            </button>
                          </div>
                        </div>
                        <div style={caption}>Reprogramação</div>
                      </div>
                    )}
                    <div style={groupBox}>
                      <div style={{ ...groupContent, justifyContent: 'center' }}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={onFeriados} title="Cadastrar feriados / dias não trabalhados">
                            <Icon name="calendar" size={13} /> Feriados
                          </button>
                        </div>
                      </div>
                      <div style={caption}>Calendário</div>
                    </div>
                    <div style={groupBox}>
                      <div style={groupContent}>
                        <div style={rowStyle}>
                          <button style={cmdBtn} onClick={onProjectInfo} title="Ver o resumo do projeto (somente leitura)">
                            <Icon name="file" size={13} /> Informações do projeto
                          </button>
                        </div>
                        {!readOnly && (
                          <div style={rowStyle}>
                            <button style={cmdBtn} onClick={onDataInicioProjeto} title="Definir a data de início do projeto (desloca todo o cronograma)">
                              <Icon name="calendar" size={13} /> Data de início
                            </button>
                          </div>
                        )}
                      </div>
                      <div style={caption}>Projeto</div>
                    </div>
                  </>
                )}

              </div>
            )}
          </>
        );
      })()}

      {/* ── Tabela ───────────────────────────────────────────────────────── */}
      <div ref={listaScrollRef} className={painterOn ? 'lista-pincel-ativo' : undefined} tabIndex={-1} onKeyDown={handleListKeyDown} onPaste={handlePasteEvent} onScroll={(ev) => {
        if (!marquee) return;
        // Moldura em coluna congelada não acompanha as células fixas ao rolar para o lado: apaga.
        // Rolar na vertical mantém tudo (a moldura rola junto, por baixo do cabeçalho).
        if (marquee.tocaCongelado) { if (ev.currentTarget.scrollLeft !== marquee.sl0) setMarquee(null); return; }
        recortarMarquee();
      }} style={{ overflow: 'auto', flex: 1, minHeight: 0, outline: 'none', userSelect: 'none', WebkitUserSelect: 'none', position: 'relative' }}>
        <table className="tbl tbl-lista tbl-lista-grid" style={{ minWidth: 1780 + GUTTER_W, tableLayout: 'fixed', '--lista-row-h': rowH + 'px' }}>
          {/* Larguras autoritativas por coluna. Com table-layout: fixed as larguras vêm do
              colgroup (não do conteúdo montado), então as colunas param de "dançar" ao rolar
              com a virtualização. Mesma ordem e contagem que o corpo emite. */}
          <colgroup>
            <col style={{ width: GUTTER_W }} />
            {colOrder.filter(c => !hiddenCols.has(c)).map(colId => (
              <col key={colId} style={{ width: getColW(colId) }} />
            ))}
            {customCols.filter(col => !hiddenCols.has(col.id)).map(col => (
              <col key={col.id} style={{ width: getColW(col.id) || 110 }} />
            ))}
            <col style={{ width: 36 }} />
          </colgroup>
          <thead>
            {(() => {
              // Linha de bandas (Etapa/Tarefa · Prazo · Avanço · Financeiro · Sequenciamento).
              // Dinâmica: agrupa colunas visíveis contíguas por banda, respeitando reordenação.
              const frozenVis = LISTA_FROZEN.filter(c => !hiddenCols.has(c));
              const frozenW = frozenVis.reduce((a, c) => a + getColW(c), 0);
              const rest = colOrder.filter(c => !hiddenCols.has(c) && !LISTA_FROZEN.includes(c));
              const runs = [];
              rest.forEach(c => {
                const b = LISTA_COL_DEFS[c]?.band || 'seq';
                const last = runs[runs.length - 1];
                if (last && last.band === b) last.cols.push(c); else runs.push({ band: b, cols: [c] });
              });
              const custVis = customCols.filter(col => !hiddenCols.has(col.id));
              return (
                <tr className="band-row" ref={bandRowRef}>
                  <th className="band-th" onClick={selectAll} title="Selecionar tudo" style={{ position: 'sticky', top: 0, left: 0, zIndex: 7, width: GUTTER_W, minWidth: GUTTER_W, cursor: 'pointer' }} />
                  {frozenVis.length > 0 && (
                    <th colSpan={frozenVis.length} className="band-th" title={LISTA_BAND_LABELS.etapa} style={{ position: 'sticky', top: 0, left: GUTTER_W, zIndex: 6, width: frozenW, minWidth: frozenW }}>
                      {LISTA_BAND_LABELS.etapa}
                    </th>
                  )}
                  {runs.map((r, i) => (
                    <th key={'band-' + i} colSpan={r.cols.length} className="band-th" title={LISTA_BAND_LABELS[r.band] || ''}>{LISTA_BAND_LABELS[r.band] || ''}</th>
                  ))}
                  {custVis.length > 0 && <th colSpan={custVis.length} className="band-th" title={LISTA_BAND_LABELS.custom}>{LISTA_BAND_LABELS.custom}</th>}
                  <th className="band-th" />
                </tr>
              );
            })()}
            <tr>
              <th onClick={selectAll} title="Selecionar tudo" style={{ width: GUTTER_W, minWidth: GUTTER_W, position: 'sticky', top: bandTop, left: 0, zIndex: 7, userSelect: 'none', cursor: 'pointer', boxShadow: '0 1px 0 0 var(--brand)' }} />
              {colOrder.filter(c => !hiddenCols.has(c)).map(colId => renderTh(colId))}
              {customCols.filter(col => !hiddenCols.has(col.id)).map(col => (
                <th key={col.id} style={{ minWidth: getColW(col.id) || 110, position: 'sticky', top: bandTop, zIndex: 3, userSelect: 'none', cursor: 'pointer', textAlign: 'left', boxShadow: '0 1px 0 0 var(--brand)',
                    ...(multiSelCols.includes(col.id) ? { background: 'color-mix(in srgb, white 22%, var(--brand))' } : {}) }}
                  onClick={(ev) => { if (ev.target.closest('[data-colmenu]')) return; selectColumn(col.id, ev); }}
                  onContextMenu={(ev) => { if (ev.target.closest('[data-colmenu]')) return; ev.preventDefault(); setCtxMenu({ x: ev.clientX, y: ev.clientY, kind: 'col', colId: col.id }); }}>
                  <span style={{ display: 'block', paddingRight: 24, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{col.label}</span>
                  <span data-colmenu
                    style={{ position: 'absolute', right: 4, top: 0, bottom: 0, zIndex: 4, display: 'flex', alignItems: 'center', paddingLeft: 2 }}>
                    <ColumnHeaderFilterMenu
                      label={col.label}
                      type={resolveColType(col.id, customCols)}
                      activeFilter={columnFilters[col.id] || null}
                      sortDir={sortSpec?.colId === col.id ? sortSpec.dir : null}
                      onSort={(dir) => setSortSpec({ colId: col.id, dir })}
                      onApplyFilter={(excluded, included) => setColumnFilters(prev => {
                        if (!excluded.length) { const n = { ...prev }; delete n[col.id]; return n; }
                        return { ...prev, [col.id]: { excluded, included } };
                      })}
                      onApplyCondicoes={(condicoes, juncao) => setColumnFilters(prev => ({ ...prev, [col.id]: { condicoes, juncao } }))}
                      getDomainCores={() => buildDomainCores(col.id)}
                      onApplyCor={(tipo, valor) => setColumnFilters(prev => ({ ...prev, [col.id]: { cor: { tipo, valor } } }))}
                      onClearFilter={() => setColumnFilters(prev => { const n = { ...prev }; delete n[col.id]; return n; })}
                      getDomainEntries={() => buildDomainEntries(col.id)}
                    />
                  </span>
                  <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 5, cursor: 'col-resize', zIndex: 5 }}
                    onClick={(ev) => ev.stopPropagation()} onMouseDown={(ev) => { ev.stopPropagation(); startColResize(ev, col.id); }}
                    onDoubleClick={(ev) => { ev.stopPropagation(); autoFitColumn(col.id); }} />
                </th>
              ))}
              <th style={{ width: 36, padding: '0 8px', textAlign: 'center', position: 'sticky', top: bandTop, zIndex: 3 }}>
                <button
                  onClick={() => setShowAddCol(true)}
                  title="Adicionar coluna personalizada"
                  style={{ color: 'var(--text-faint)', fontSize: 18, lineHeight: 1, background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', fontWeight: 300 }}
                >+</button>
              </th>
            </tr>
          </thead>
          <tbody>
            {/* Tarefa Resumo do Projeto: linha 0 sintética que agrega a obra inteira (só leitura) */}
            {showProjSummary && (() => {
              const leaves = etapas.filter(x => !x.isGroup);
              const projInicio = leaves.length ? Math.min(...leaves.map(x => x.inicio)) : 0;
              const projFim    = leaves.length ? Math.max(...leaves.map(x => taskEnd(x))) : 0;
              const projDur    = Math.max(0, projFim - projInicio);
              const w  = (x) => custoOrcadoMap[x.id] || 0;
              const tp = leaves.reduce((s, x) => s + w(x), 0);
              const projAvanco = !tp
                ? (leaves.length ? leaves.reduce((s, x) => s + (x.avanco || 0), 0) / leaves.length : 0)
                : leaves.reduce((s, x) => s + (x.avanco || 0) * w(x), 0) / tp;
              const bg   = 'color-mix(in srgb, var(--brand) 14%, var(--surface))';
              const num  = { textAlign: 'right', fontWeight: 700, fontSize: 12 };
              const stick = (cid, extra) => ({ position: 'sticky', left: frozenLeft[cid], background: bg, zIndex: 1, isolation: 'isolate', ...extra });
              const fmtDt = (o) => offsetToDate(o).toLocaleDateString('pt-BR');
              const cellFor = {
                wbs:   <td key="wbs" style={stick('wbs')} />,
                id:    <td key="id" style={stick('id')} />,
                etapa: <td key="etapa" style={stick('etapa', { fontWeight: 700, fontSize: 12.5, color: 'var(--brand)', boxShadow: '1px 0 0 var(--border)' })}><span style={{ paddingLeft: 10 }}>{obraNome}</span></td>,
                inicio: <td key="inicio" className="mono text-sm">{leaves.length ? fmtDt(projInicio) : ''}</td>,
                // -1 só aqui na exibição: projFim continua exclusivo pro cálculo de projDur acima.
                fim:    <td key="fim" className="mono text-sm">{leaves.length ? fmtDt(projFim - 1) : ''}</td>,
                duracao: <td key="duracao" className="mono num" style={{ textAlign: 'center' }}><span className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{projDur}d</span></td>,
                avanco: <td key="avanco"><div style={{ display: 'flex', alignItems: 'center', gap: 6 }}><div style={{ flex: 1, minWidth: 50 }}><div className="progress groupbar"><span style={{ width: projAvanco + '%' }} /></div></div><span className="num" style={{ fontWeight: 700, fontSize: 12.5, minWidth: 56, textAlign: 'right' }}>{fmtPct2(projAvanco)}</span></div></td>,
                peso:   <td key="peso" className="num mono" style={num}>{fmtPct2(100)}</td>,
                valorVinculado: <td key="valorVinculado" className="num mono" style={num}>{totalValorVinculado ? fmtBRL(totalValorVinculado) : '—'}</td>,
                custo:  <td key="custo" className="num mono" style={num}>{fmtBRL(totalCustoEf)}</td>,
                custoReal: <td key="custoReal" className="num mono" style={num}>{fmtBRL(totalReal)}</td>,
                custoOrcado: <td key="custoOrcado" className="num mono" style={num}>{fmtBRL(totalCustoOrcado)}</td>,
                saldo:  <td key="saldo" className="num mono" style={{ ...num, color: totalSaldo < 0 ? 'var(--danger)' : 'inherit' }}>{fmtBRL(totalCustoEf - totalReal)}</td>,
              };
              return (
                <tr style={{ fontWeight: 600, borderBottom: '2px solid var(--border)', background: bg, height: 40 }}>
                  <td style={{ position: 'sticky', left: 0, zIndex: 2, background: bg, isolation: 'isolate', width: GUTTER_W, minWidth: GUTTER_W, borderLeft: '3px solid var(--brand)' }} />
                  {colOrder.filter(c => !hiddenCols.has(c)).map(c => cellFor[c] || <td key={c} />)}
                  {customCols.filter(col => !hiddenCols.has(col.id)).map(col => <td key={col.id} />)}
                  <td />
                </tr>
              );
            })()}
            {virtualize && topPad > 0 && (
              <tr aria-hidden="true"><td colSpan={99} style={{ height: topPad, padding: 0, border: 'none' }} /></tr>
            )}
            {winRows.map(([e, rowIdx]) => {
              // Realce de LINHA só quando a linha está selecionada e não há uma CÉLULA
              // selecionada nessa linha (seleção de célula tem prioridade visual).
              const cellSelHere = selectedCell?.taskId === e.id;
              // Não aplica o realce de linha quando a linha faz parte de um intervalo de
              // células selecionadas (senão a âncora fica com tom diferente do restante).
              // Com células soltas marcadas (Ctrl+clique) o realce de linha também sai: a linha do
              // primeiro clique comum (selectedId) ficava toda contornada e as outras só na célula.
              const isSelected  = selectedId === e.id && !cellSelHere && !rangeRowIds.has(e.id) && multiSelCells.length < 2;
              const indent      = (e.nivel || 0) * 20;
              const hasChildren = parentIdSet.has(e.id);
              const gv          = e.isGroup ? groupVals[e.id] : null;
              const isMultiSel  = multiSel.includes(e.id);
              const eInicio     = gv ? gv.inicio : e.inicio;
              const eDur        = gv ? gv.dur    : e.dur;
              const eAvanco     = gv ? gv.avanco : e.avanco;

              // Background explícito para células sticky (colunas congeladas).
              // var(--brand-tint) em vez de color-mix(): color-mix é calculado em tempo de
              // pintura e, numa célula sticky recém-reordenada no DOM (recortar/colar), o
              // navegador podia deixar de repintar o fundo corretamente até a linha ser
              // deselecionada — variável simples não tem esse problema.
              // Tarefa-pai dentro de outra tarefa-pai: tom mais forte pro nível mais alto (raiz
              // da EAP), enfraquecendo a cada nível mais fundo — mesma escala usada no Gantt e na
              // Curva Física, pra não cair todo grupo no mesmo azul plano.
              const groupLvl = e.nivel || 0;
              const groupTint = groupLvl <= 0 ? 'var(--brand-100)' : groupLvl === 1 ? 'var(--brand-50)' : 'var(--brand-tint)';
              const groupLevelClass = e.isGroup ? (groupLvl <= 0 ? 'lista-row-group-l0' : groupLvl === 1 ? 'lista-row-group-l1' : 'lista-row-group-l2') : '';
              const frozenBg = (isSelected || isMultiSel)
                ? 'var(--brand-tint)'
                : e.isGroup ? groupTint : 'var(--surface)';
              // A calha (número da linha) não passa por decorateCell/rangeSelStyle como as
              // demais colunas, mas segue a mesma regra: seleção de intervalo não pinta o
              // fundo, só a borda (feita pela célula da 1ª coluna do intervalo).
              const gutterBg = frozenBg;
              // isolation: a coluna congelada ganha seu próprio contexto de empilhamento, então
              // seu z-index só compete com o que está DENTRO dela — sem isso, o navegador pode
              // ocasionalmente deixar o conteúdo das colunas normais (datas, duração, valores)
              // vazar por cima da coluna congelada em vez de rolar escondido por baixo dela.
              const stickyStyle = (colId) => ({
                position: 'sticky', left: frozenLeft[colId], zIndex: 1, background: frozenBg,
                isolation: 'isolate',
                // Promove a célula pra sua própria camada de composição: sem isso, um <tr>
                // recém-inserido ANTES dos já montados (rolar pra CIMA empurra linha nova por
                // insertBefore, diferente de rolar pra baixo) pode pintar por um quadro na
                // posição estática antes do navegador recalcular o sticky — um flash rápido
                // como se outra coluna aparecesse por baixo. will-change/transform faz o
                // sticky ser resolvido na thread de rolagem (compositor), sem esperar layout.
                willChange: 'transform', transform: 'translateZ(0)',
              });

              // Mapa de células por colId — renderizadas na ordem de colOrder
              const cells = {
                wbs: (
                  <td key="wbs" className="mono text-sm text-muted"
                    style={{ paddingRight: 4, ...stickyStyle('wbs') }}>
                    {wbsMap[e.id]}
                  </td>
                ),
                id: (
                  <td key="id" className="mono"
                    style={{ color: 'var(--text-muted)', fontSize: 12, textAlign: 'center', ...stickyStyle('id') }}>
                    {rowNumberMap[e.id] ?? e.id}
                  </td>
                ),
                etapa: (
                  <td key="etapa" onClick={ev => ev.stopPropagation()} style={{ paddingLeft: 0, ...stickyStyle('etapa') }}>
                    <div style={{ display: 'flex', alignItems: 'center', paddingLeft: 10 + indent }}>
                      {(e.isGroup || hasChildren) ? (
                        <button className="lista-toggle" onClick={ev => { ev.stopPropagation(); handleToggleCollapse(e.id); }}>
                          {e.collapsed ? '▶' : '▼'}
                        </button>
                      ) : (
                        <span style={{ width: 20, flexShrink: 0, display: 'inline-block' }} />
                      )}
                      {/* Indentação da hierarquia (acima) fica fixa; só o texto do nome
                         responde ao alinhamento, pra não quebrar a leitura da EAP. */}
                      {/* Alinhamento por texto, não por flex: com justifyContent o span do
                         EditableCell encolhia até a largura do nome e o duplo clique só pegava em
                         cima das letras. Ocupando a largura toda, vale a célula inteira. */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <EditableCell value={e.etapa} onSave={v => v.trim() && handleCellSave(e.id, 'etapa', v)}
                          readOnly={readOnly} style={{ fontWeight: e.isGroup ? 700 : 400, fontSize: e.isGroup ? 12 : 11, width: '100%', textAlign: effFmt(e, 'etapa').align || 'left' }}
                          onExitEdit={exitEdit} />
                      </div>
                    </div>
                  </td>
                ),
                inicio: (
                  <td key="inicio" className="mono text-sm" onClick={ev => ev.stopPropagation()}>
                    <EditableCell type="date" value={offsetToISO(eInicio)}
                      onSave={v => handleCellSave(e.id, 'inicio', v)} readOnly={readOnly || e.isGroup}
                      onExitEdit={exitEdit} />
                  </td>
                ),
                fim: (
                  <td key="fim" className="mono text-sm" onClick={ev => ev.stopPropagation()}>
                    {/* -1: offset exclusivo (dia seguinte ao último dia trabalhado) → data
                        que o usuário deve ver (o próprio último dia trabalhado). */}
                    <EditableCell type="date" value={offsetToISO((e.isGroup ? eInicio + eDur : workEnd(eInicio, eDur)) - 1)}
                      onSave={v => handleCellSave(e.id, 'fim', v)} readOnly={readOnly || e.isGroup}
                      onExitEdit={exitEdit} />
                  </td>
                ),
                duracao: (
                  <td key="duracao" className="mono num" style={{ textAlign: 'center' }} onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? (
                      <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{eDur}d</span>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 3, justifyContent: 'center' }}>
                        {/* Largura fixa no wrapper (não no input): o input do EditableCell usa
                           width:100% ao editar, então sem isso ele estica até a borda da coluna
                           e empurra o "d" pra longe — o 100% precisa resolver contra uma caixa
                           pequena, não contra a linha toda. */}
                        <div style={{ width: 32, flexShrink: 0 }}>
                          <EditableCell type="number" value={String(e.dur)}
                            onSave={v => handleCellSave(e.id, 'duracaoDias', v)} readOnly={readOnly}
                            onExitEdit={exitEdit} />
                        </div>
                        <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>d</span>
                      </div>
                    )}
                  </td>
                ),
                avanco: (
                  <td key="avanco" onClick={ev => ev.stopPropagation()}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ flex: 1, minWidth: 50 }}>
                        <div className={'progress' + (e.isGroup ? ' groupbar' : effStatus(e) === 'done' ? ' success' : effStatus(e) === 'late' ? ' danger' : effStatus(e) === 'upcoming' ? ' futura' : '')}>
                          <span style={{ width: eAvanco + '%' }}></span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <EditableCell type="number" value={String(eAvanco)}
                          onSave={v => handleCellSave(e.id, 'avanco', v)} readOnly={readOnly || e.isGroup}
                          style={{ fontFamily: 'var(--font-mono)', fontSize: 12, minWidth: 28 }}
                          onExitEdit={exitEdit} />
                        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>%</span>
                      </div>
                    </div>
                  </td>
                ),
                custo: (
                  <td key="custo" className="num" style={{ textAlign: 'right' }} onClick={ev => ev.stopPropagation()}>
                    {hasVinculos ? (
                      <span className="mono" style={{ fontSize: 12, color: 'var(--text)' }}
                        title="Derivado do orçamento vinculado">{fmtBRL(valorVinculadoMap[e.id] || 0)}</span>
                    ) : e.isGroup ? (
                      <span className="mono" style={{ fontSize: 12, fontWeight: 700 }}>{fmtBRL(gv?.custo || 0)}</span>
                    ) : readOnly ? (
                      <span className="mono" style={{ fontSize: 12, display: 'block', textAlign: 'right' }}>{fmtBRL(e.custo || 0)}</span>
                    ) : editingCusto === e.id + '_custo' ? (
                      // type="text", não "number": um <input type="number"> devolve o valor no
                      // formato canônico (ponto decimal, "341346.23"), mas handleCellSave manda
                      // pro mesmo parseBRL usado no colar do Excel — que espera texto BR (ponto =
                      // milhar) e APAGA o ponto decimal, virando 34134623. Editando o texto já
                      // formatado (fmtBRL) em vez do número cru, o valor que chega no parseBRL é
                      // sempre BR de verdade, do mesmo jeito que colar do Excel já funciona.
                      <input autoFocus type="text" defaultValue={fmtBRL(e.custo || 0)}
                        onFocus={ev => ev.target.select()}
                        style={{ width: 100, textAlign: 'right', border: 'none', outline: '2px solid var(--brand)', borderRadius: 4, padding: '2px 6px', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'var(--surface)', boxSizing: 'border-box' }}
                        onBlur={ev => {
                          if (ctrlEnterRef.current) { ctrlEnterRef.current = false; setEditingCusto(null); return; } // já aplicado ao intervalo
                          handleCellSave(e.id, 'custo', ev.target.value); setEditingCusto(null);
                        }}
                        onKeyDown={ev => {
                          // Ctrl+Z cancela a edição em vez de ser engolido (ver comentário na coluna
                          // Predecessora) — senão o atalho global de desfazer fica mudo aqui.
                          if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
                            setEditingCusto(null); listaScrollRef.current?.focus?.({ preventScroll: true });
                            return;
                          }
                          ev.stopPropagation();
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            const preenche = ev.ctrlKey || ev.metaKey; // Ctrl+Enter: preenche o intervalo, não desce
                            if (preenche) { ctrlEnterRef.current = true; preencherSelecao('custo', ev.currentTarget.value); }
                            ev.currentTarget.blur(); listaScrollRef.current?.focus?.({ preventScroll: true });
                            ctrlEnterRef.current = false; // o blur acima já consumiu a marca; garante que não sobra para o próximo campo
                            if (!preenche) advanceCellDown(selectedCell);
                          }
                          if (ev.key === 'Escape') { setEditingCusto(null); listaScrollRef.current?.focus?.({ preventScroll: true }); }
                        }}
                      />
                    ) : (
                      <span className="mono" style={{ fontSize: 12, cursor: 'text', display: 'block', textAlign: 'right' }}
                        onDoubleClick={() => setEditingCusto(e.id + '_custo')}>{fmtBRL(e.custo || 0)}</span>
                    )}
                  </td>
                ),
                peso: (
                  <td key="peso" className="num mono" style={{ textAlign: 'right', fontSize: 12, fontWeight: e.isGroup ? 700 : 400, color: e.isGroup ? 'var(--text)' : 'var(--text-muted)' }}>
                    {(() => {
                      const val = custoOrcadoMap[e.id] || 0;
                      return totalCustoOrcado > 0 ? (val / totalCustoOrcado * 100).toFixed(1) + '%' : '—';
                    })()}
                  </td>
                ),
                fatorPeso: (
                  <td key="fatorPeso" className="num" style={{ textAlign: 'right', fontSize: 12 }} onClick={ev => ev.stopPropagation()}>
                    {!pesoVale(e.id) ? (
                      <span className="text-faint" style={{ display: 'block', textAlign: 'right' }}
                        title="Sem valor vinculado do orçamento — o fator peso só entra no rateio quando a tarefa recebe valor">—</span>
                    ) : e.isGroup || e.peso_travado || readOnly || effStatus(e) === 'done' ? (
                      <span className="mono" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 3 }}
                        title={e.peso_travado ? 'Peso travado no cadeado — destrave em Orçamento × Cronograma › Distribuir pesos'
                          : e.isGroup ? 'Peso do grupo — edite em Orçamento × Cronograma › Distribuir pesos'
                          : (!readOnly ? 'Tarefa concluída — peso e valor travados' : undefined)}>
                        {e.peso_travado && <Icon name="lock" size={11} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />}
                        {(e.fator_peso ?? 1).toLocaleString('pt-BR')}
                      </span>
                    ) : editingFatorPeso === e.id ? (
                      <input
                        autoFocus type="number" min="0" step="any"
                        defaultValue={e.fator_peso ?? 1}
                        style={{ width: 72, textAlign: 'right', border: 'none', outline: '2px solid var(--brand)', borderRadius: 4, padding: '2px 6px', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'var(--surface)', boxSizing: 'border-box' }}
                        onBlur={ev => { handleCellSave(e.id, 'fator_peso', ev.target.value); setEditingFatorPeso(null); }}
                        onKeyDown={ev => {
                          // Ctrl+Z cancela a edição em vez de ser engolido (ver comentário na coluna
                          // Predecessora) — senão o atalho global de desfazer fica mudo aqui.
                          if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
                            setEditingFatorPeso(null); listaScrollRef.current?.focus?.({ preventScroll: true });
                            return;
                          }
                          ev.stopPropagation();
                          if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); listaScrollRef.current?.focus?.({ preventScroll: true }); advanceCellDown(selectedCell); }
                          if (ev.key === 'Escape') { setEditingFatorPeso(null); listaScrollRef.current?.focus?.({ preventScroll: true }); }
                        }}
                      />
                    ) : (
                      <span className="mono" style={{ cursor: 'text', display: 'block', textAlign: 'right' }}
                        onDoubleClick={() => setEditingFatorPeso(e.id)}>
                        {(e.fator_peso ?? 1).toLocaleString('pt-BR')}
                      </span>
                    )}
                  </td>
                ),
                valorVinculado: (
                  <td key="valorVinculado" className="num mono" style={{ textAlign: 'right', fontSize: 12, color: valorVinculadoMap[e.id] ? 'var(--text)' : 'var(--text-faint)' }}>
                    {valorVinculadoMap[e.id] ? fmtBRL(valorVinculadoMap[e.id]) : '—'}
                  </td>
                ),
                custoReal: (
                  <td key="custoReal" className="num" style={{ textAlign: 'right' }} onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? (
                      <span className="mono" style={{ fontSize: 12, fontWeight: 700 }}>
                        {fmtBRL((custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0))}
                      </span>
                    ) : readOnly ? (
                      <span className="mono" style={{ fontSize: 12, display: 'block', textAlign: 'right' }}>{fmtBRL(e.custoRealizado || 0)}</span>
                    ) : valorVinculadoMap[e.id] ? (
                      <span className="mono" style={{ fontSize: 12, display: 'block', textAlign: 'right', cursor: 'not-allowed', color: 'var(--text-muted)' }}
                        title="Não é possível editar: esta tarefa tem valor vinculado ao orçamento. O custo real é derivado do vínculo.">
                        {fmtBRL(e.custoRealizado || 0)}
                      </span>
                    ) : editingCusto === e.id + '_real' ? (
                      // Mesmo motivo do campo "custo" acima: texto formatado (fmtBRL), não
                      // type="number" cru — parseBRL (handleCellSave) espera formato BR.
                      <input autoFocus type="text" defaultValue={fmtBRL(e.custoRealizado || 0)}
                        onFocus={ev => ev.target.select()}
                        style={{ width: 100, textAlign: 'right', border: 'none', outline: '2px solid var(--brand)', borderRadius: 4, padding: '2px 6px', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'var(--surface)', boxSizing: 'border-box' }}
                        onBlur={ev => {
                          if (ctrlEnterRef.current) { ctrlEnterRef.current = false; setEditingCusto(null); return; } // já aplicado ao intervalo
                          handleCellSave(e.id, 'custoRealizado', ev.target.value); setEditingCusto(null);
                        }}
                        onKeyDown={ev => {
                          // Ctrl+Z cancela a edição em vez de ser engolido (ver comentário na coluna
                          // Predecessora) — senão o atalho global de desfazer fica mudo aqui.
                          if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
                            setEditingCusto(null); listaScrollRef.current?.focus?.({ preventScroll: true });
                            return;
                          }
                          ev.stopPropagation();
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            const preenche = ev.ctrlKey || ev.metaKey; // Ctrl+Enter: preenche o intervalo, não desce
                            if (preenche) { ctrlEnterRef.current = true; preencherSelecao('custoReal', ev.currentTarget.value); }
                            ev.currentTarget.blur(); listaScrollRef.current?.focus?.({ preventScroll: true });
                            ctrlEnterRef.current = false; // o blur acima já consumiu a marca; garante que não sobra para o próximo campo
                            if (!preenche) advanceCellDown(selectedCell);
                          }
                          if (ev.key === 'Escape') { setEditingCusto(null); listaScrollRef.current?.focus?.({ preventScroll: true }); }
                        }}
                      />
                    ) : (
                      <span className="mono" style={{ fontSize: 12, cursor: 'text', display: 'block', textAlign: 'right' }}
                        onDoubleClick={() => setEditingCusto(e.id + '_real')}>{fmtBRL(e.custoRealizado || 0)}</span>
                    )}
                  </td>
                ),
                custoOrcado: (
                  <td key="custoOrcado" className="num mono" style={{ textAlign: 'right', fontSize: 12 }}>
                    {fmtBRL(custoOrcadoMap[e.id] || 0)}
                  </td>
                ),
                saldo: (
                  <td key="saldo" className="num mono" style={{ textAlign: 'right', fontSize: 12 }}>
                    {(() => {
                      const prev = custoEf(e, gv);
                      const real = e.isGroup
                        ? (custoOrcadoMap[e.id] || 0) - (valorVinculadoMap[e.id] || 0)
                        : (e.custoRealizado || 0);
                      const saldo = prev - real;
                      return <span style={{ color: saldo < 0 ? 'var(--danger)' : 'inherit' }}>{fmtBRL(saldo)}</span>;
                    })()}
                  </td>
                ),
                resp: (
                  <td key="resp" onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? null : (
                      <EditableCell value={e.responsavel || ''} onSave={v => handleCellSave(e.id, 'responsavel', v)} readOnly={readOnly} style={{ fontSize: 12.5 }}
                        onExitEdit={exitEdit} />
                    )}
                  </td>
                ),
                pavimento: (
                  <td key="pavimento" onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? null : (
                      <EditableCell value={e.pavimento || ''} listId="dl-pavimento"
                        onSave={v => handleCellSave(e.id, 'pavimento', v)} readOnly={readOnly} style={{ fontSize: 12.5 }}
                        onExitEdit={exitEdit} />
                    )}
                  </td>
                ),
                dep: (
                  <td key="dep" onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? null : editingDep === e.id ? (
                      <input autoFocus defaultValue={formatDepList(e.dep, etapas, linhaMapFull)}
                        style={{ width: '100%', border: 'none', outline: '2px solid var(--brand)', borderRadius: 4, padding: '2px 6px', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'var(--surface)', boxSizing: 'border-box' }}
                        onBlur={ev => { handleCellSave(e.id, 'dep', ev.target.value); setEditingDep(null); }}
                        onKeyDown={ev => {
                          // Ctrl+Z não pode cair no stopPropagation abaixo: senão o atalho global de
                          // desfazer (Cronograma.jsx) nunca vê a tecla enquanto este campo está
                          // focado, e o undo nativo do input não ajuda (o valor anterior veio de
                          // defaultValue, não de digitação, então não está no histórico do campo).
                          // Aqui cancela a edição em curso, como Escape — o Ctrl+Z seguinte (já sem
                          // foco no input) desfaz de verdade pelo atalho global.
                          if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
                            setEditingDep(null); listaScrollRef.current?.focus?.({ preventScroll: true });
                            return;
                          }
                          ev.stopPropagation();
                          if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); listaScrollRef.current?.focus?.({ preventScroll: true }); advanceCellDown(selectedCell); }
                          if (ev.key === 'Escape') { setEditingDep(null); listaScrollRef.current?.focus?.({ preventScroll: true }); }
                        }} />
                    ) : (() => {
                      const txt = formatDepList(e.dep, etapas, linhaMapFull);
                      return (
                        <div onDoubleClick={() => !readOnly && setEditingDep(e.id)} className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: readOnly ? 'default' : 'text' }} title={formatDepNames(e.dep) || undefined}>
                          {txt || <span className="text-faint">—</span>}
                        </div>
                      );
                    })()}
                  </td>
                ),
                succ: (
                  <td key="succ" onClick={ev => ev.stopPropagation()}>
                    {e.isGroup ? null : editingSucc === e.id ? (
                      <input autoFocus defaultValue={formatSucc(e.id)}
                        style={{ width: '100%', border: 'none', outline: '2px solid var(--brand)', borderRadius: 4, padding: '2px 6px', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'var(--surface)', boxSizing: 'border-box' }}
                        onBlur={ev => { handleSuccSave(e.id, ev.target.value); setEditingSucc(null); }}
                        onKeyDown={ev => {
                          // Ctrl+Z cancela a edição em vez de ser engolido (ver comentário na coluna
                          // Predecessora, acima) — senão o atalho global de desfazer fica mudo aqui.
                          if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
                            setEditingSucc(null); listaScrollRef.current?.focus?.({ preventScroll: true });
                            return;
                          }
                          ev.stopPropagation();
                          if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); listaScrollRef.current?.focus?.({ preventScroll: true }); advanceCellDown(selectedCell); }
                          if (ev.key === 'Escape') { setEditingSucc(null); listaScrollRef.current?.focus?.({ preventScroll: true }); }
                        }} />
                    ) : (() => {
                      const txt = formatSucc(e.id);
                      return (
                        <div onDoubleClick={() => !readOnly && setEditingSucc(e.id)} className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: readOnly ? 'default' : 'text' }} title={formatSuccNames(e.id) || undefined}>
                          {txt || <span className="text-faint">—</span>}
                        </div>
                      );
                    })()}
                  </td>
                ),
                modo: (
                  <td key="modo" onClick={ev => ev.stopPropagation()} style={{ textAlign: 'center', position: 'relative', overflow: 'visible' }}>
                    {!e.isGroup && (() => {
                      const manual = e.modo === 'manual';
                      // Wrapper em flex, e não inline-block: inline-block entra na caixa de linha
                      // do <td> e é alinhado pela BASELINE, somando a descida da fonte aos 18px do
                      // botão (~20,85px). Como esta célula só existe na linha de tarefa, isso era
                      // um piso invisível que fazia tarefa e grupo com a MESMA altura configurada
                      // renderizarem diferente. Flex não tem baseline.
                      return (
                        <div ref={openModoMenu === e.id ? modoMenuRef : undefined} style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <button
                            title={manual ? 'Agendada Manualmente (datas fixas)' : 'Agendada Automaticamente (calculada por dependências)'}
                            onClick={ev => { ev.stopPropagation(); if (readOnly) return; setOpenModoMenu(openModoMenu === e.id ? null : e.id); }}
                            style={{ boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 18, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', cursor: readOnly ? 'default' : 'pointer', color: manual ? 'var(--brand)' : 'var(--text-muted)' }}>
                            <Icon name={manual ? 'pin' : 'clock'} size={12} />
                          </button>
                          {openModoMenu === e.id && !readOnly && (
                            <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 60, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 10px 30px rgba(0,0,0,0.18)', padding: 4, minWidth: 210, textAlign: 'left' }}>
                              {[
                                { v: 'auto', ic: 'clock', label: 'Agendada Automaticamente' },
                                { v: 'manual', ic: 'pin', label: 'Agendada Manualmente' },
                              ].map(opt => (
                                <button key={opt.v}
                                  onClick={() => { setOpenModoMenu(null); handleCellSave(e.id, 'modo', opt.v); }}
                                  style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', border: 'none', background: (e.modo || 'auto') === opt.v ? 'var(--brand-tint)' : 'none', color: 'var(--text)', cursor: 'pointer', fontSize: 12.5, padding: '7px 10px', borderRadius: 6 }}
                                  onMouseEnter={ev => { if ((e.modo || 'auto') !== opt.v) ev.currentTarget.style.background = 'var(--surface-muted)'; }}
                                  onMouseLeave={ev => { if ((e.modo || 'auto') !== opt.v) ev.currentTarget.style.background = 'none'; }}>
                                  <Icon name={opt.ic} size={14} /> {opt.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </td>
                ),
                restricao: (
                  <td key="restricao" className="mono text-sm" onClick={ev => ev.stopPropagation()}>
                    {!e.isGroup && (
                      <EditableCell type="date" value={e.restricaoData || ''}
                        onSave={v => handleCellSave(e.id, 'restricao', v)}
                        readOnly={readOnly}
                        style={{ fontSize: 12.5 }}
                        onExitEdit={exitEdit} />
                    )}
                  </td>
                ),
                participa: (
                  <td key="participa" onClick={ev => ev.stopPropagation()} style={{ textAlign: 'center' }}>
                    {/* Tarefa-resumo de nível 0 (as grandes fases, ex.: FUNDAÇÃO/ESTRUTURA)
                       sempre entra na curva — só ela não precisa marcar. Sub-grupos (BL2 etc.)
                       e folhas podem ligar/desligar normalmente. */}
                    {/* Checkbox em display:block (centrado pela margem) e não no inline-block
                       padrão: como inline ele é alinhado pela BASELINE e soma a descida da fonte
                       por baixo, estourando a altura em TODA linha — medido, a linha de 20px
                       renderizava 22,25px, e a fração derrubava a gridline de 1px pro sub-pixel. */}
                    {(!e.isGroup || e.nivel > 0) && (
                      <input type="checkbox"
                        checked={e.showInDist === true}
                        style={{ width: 14, height: 14, display: 'block', margin: '0 auto', cursor: 'pointer', accentColor: 'var(--brand)' }}
                        onChange={ev => {
                          const novas = etapas.map(t =>
                            t.id === e.id ? { ...t, showInDist: ev.target.checked } : t
                          );
                          onCommit(novas, { silent: true });
                        }}
                      />
                    )}
                  </td>
                ),
              };

              return (
                <tr key={e.id}
                  data-taskid={e.id}
                  data-index={rowIdx}
                  ref={virtualize ? rowVirt.measureElement : undefined}
                  className={[
                    (isSelected || isMultiSel) ? 'lista-row-selected' : e.isGroup ? `lista-row-group ${groupLevelClass}` : '',
                    rowIdx % 2 === 1 ? 'lista-row-alt' : '',
                    dragOverId === e.id ? (dragOverPos === 'after' ? 'drag-over-row-after' : 'drag-over-row') : '',
                  ].filter(Boolean).join(' ')}
                  onContextMenu={(ev) => { ev.preventDefault(); setCtxMenu({ x: ev.clientX, y: ev.clientY, kind: 'row', taskId: e.id }); }}
                  onClick={(ev) => {
                    // Acabou de mover a linha pela borda: não alterna a seleção neste clique
                    if (rowDragMovedRef.current) { rowDragMovedRef.current = false; return; }
                    // O mousedown de uma célula ou da calha já tratou a seleção deste clique
                    // (fallback só para cliques que não passaram por nenhum <td> decorado).
                    const alreadyHandled = rowClickHandledRef.current;
                    rowClickHandledRef.current = false;
                    if (alreadyHandled) return;
                    if (ev.shiftKey) {
                      // Shift+clique: estende a seleção da última âncora (linha selecionada ou
                      // última do multiSel) até a linha clicada, na ordem visível (filtrada).
                      ev.preventDefault();
                      const rows = filtrada.map(x => x.id);
                      const anchorId = selectedId ?? (multiSel.length ? multiSel[multiSel.length - 1] : null);
                      const i1 = anchorId != null ? rows.indexOf(anchorId) : -1;
                      const i2 = rows.indexOf(e.id);
                      if (i1 === -1 || i2 === -1) {
                        setSelectedId(e.id);
                        setMultiSel([]);
                      } else {
                        const [lo, hi] = i1 <= i2 ? [i1, i2] : [i2, i1];
                        setMultiSel(rows.slice(lo, hi + 1));
                      }
                    } else if (ev.ctrlKey || ev.metaKey) {
                      ev.preventDefault();
                      alternarLinhaNaMultiSel(e.id);
                    } else {
                      setSelectedId(id => id === e.id ? null : e.id);
                      setMultiSel([]);
                    }
                  }}
                  onMouseEnter={() => {
                    hoverRowRef.current = e.id;
                    if (dragRowRef.current != null) setDragOverId(e.id);
                  }}
                  onMouseMove={(ev) => {
                    if (readOnly) return;
                    const tr = ev.currentTarget;
                    const rect = tr.getBoundingClientRect();
                    if (dragRowRef.current != null) {
                      // Arrastando: metade de cima da linha = cai ANTES dela, metade de baixo = DEPOIS.
                      // A linha azul é desenhada no mesmo lado (css), então o que aparece é onde cai.
                      const pos = ev.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                      if (dragPosRef.current !== pos) { dragPosRef.current = pos; setDragOverPos(pos); }
                      return;
                    }
                    // Perto da borda superior/inferior de uma linha selecionada: modo "mover" (estilo Excel)
                    const nearBorder = (ev.clientY - rect.top <= 5) || (rect.bottom - ev.clientY <= 5);
                    const canMove = nearBorder && (selectedId === e.id || multiSel.includes(e.id));
                    tr.style.cursor = canMove ? 'move' : 'grab';
                  }}
                  onMouseLeave={(ev) => { ev.currentTarget.style.cursor = 'grab'; }}
                  onMouseDown={(ev) => {
                    if (ev.button !== 0) return; // direito preserva a seleção (abre o menu)
                    if (readOnly) return;
                    // A faixa de borda é 5px em cima e 5px embaixo — quase metade de uma linha de
                    // 21px. Sem esta guarda o preventDefault abaixo engolia o clique dentro de um
                    // campo em edição, deixando o texto selecionado e o cursor parado.
                    if (ehCampoDeEdicao(ev.target)) return;
                    const rect = ev.currentTarget.getBoundingClientRect();
                    const nearBorder = (ev.clientY - rect.top <= 5) || (rect.bottom - ev.clientY <= 5);
                    if (!nearBorder || !(selectedId === e.id || multiSel.includes(e.id))) return;
                    // Arraste manual da linha pela borda (evita o DnD nativo, que era instável)
                    ev.preventDefault();
                    isSelectingRef.current = false; // cancela seleção de intervalo de células
                    dragRowRef.current = e.id;
                    dragPosRef.current = 'before'; setDragOverPos('before'); // sem sobra de um arraste anterior
                    rowDragMovedRef.current = false;
                    const onMove = () => {
                      rowDragMovedRef.current = true;
                      if (hoverRowRef.current != null) setDragOverId(hoverRowRef.current);
                    };
                    const onUp = () => {
                      document.removeEventListener('mousemove', onMove);
                      document.removeEventListener('mouseup', onUp);
                      const dragged = dragRowRef.current;
                      const target  = hoverRowRef.current;
                      dragRowRef.current = null;
                      setDragOverId(null);
                      if (dragged != null && target != null && dragged !== target) {
                        const movidas = moveTaskBlock(etapas, dragged, target, dragPosRef.current === 'after');
                        // Soltar onde já estava (ou sobre o próprio bloco) não vira passo de desfazer.
                        if (movidas.some((x, i) => x !== etapas[i])) onCommit(movidas);
                      } else {
                        rowDragMovedRef.current = false; // não moveu: deixa o clique agir normalmente
                      }
                    };
                    document.addEventListener('mousemove', onMove);
                    document.addEventListener('mouseup', onUp);
                  }}
                  style={{ cursor: 'grab', fontWeight: e.isGroup ? 600 : undefined, '--lista-row-h': (rowHeights[e.id] ?? rowH) + 'px' }}
                >
                  {/* Calha: número da linha (estilo Excel/Project) — clique seleciona a linha */}
                  <td
                    onMouseDown={(ev) => {
                      if (ev.button !== 0) return; // direito preserva a seleção (abre o menu)
                      ev.stopPropagation(); ev.preventDefault();
                      const cols = visibleColIds();
                      if (!cols.length) return;
                      if (multiSelCols.length) setMultiSelCols([]);
                      if (multiSelCells.length) setMultiSelCells([]);
                      if (ev.shiftKey && selAnchor) {
                        // Shift+clique na calha: estende da âncora atual até esta linha — mesmo
                        // intervalo de células que o arraste já produz, só que num clique só.
                        setSelectedCell({ taskId: e.id, colId: cols[cols.length - 1] });
                        rowClickHandledRef.current = true;
                        listaScrollRef.current?.focus?.({ preventScroll: true });
                        return;
                      }
                      rowSelectingRef.current = true;
                      rowSelAnchorRef.current = e.id;
                      isSelectingRef.current = false;
                      setSelAnchor({ taskId: e.id, colId: cols[0] });
                      setSelectedCell({ taskId: e.id, colId: cols[cols.length - 1] });
                      if (ev.ctrlKey || ev.metaKey) {
                        alternarLinhaNaMultiSel(e.id);
                      } else {
                        setSelectedId(e.id);
                        setMultiSel([]);
                      }
                      rowClickHandledRef.current = true;
                      listaScrollRef.current?.focus?.({ preventScroll: true });
                    }}
                    onMouseEnter={() => {
                      if (!rowSelectingRef.current) return;
                      const cols = visibleColIds();
                      if (!cols.length) return;
                      setSelAnchor({ taskId: rowSelAnchorRef.current, colId: cols[0] });
                      setSelectedCell({ taskId: e.id, colId: cols[cols.length - 1] });
                    }}
                    title="Clique e arraste para selecionar linhas"
                    style={{
                      position: 'sticky', left: 0, zIndex: 2, background: gutterBg, isolation: 'isolate',
                      width: GUTTER_W, minWidth: GUTTER_W, textAlign: 'center',
                      cursor: 'pointer', userSelect: 'none', color: 'var(--text-faint)',
                      fontSize: 11, fontFamily: 'var(--font-mono, monospace)',
                    }}
                  >
                    {linhaMapFull[e.id] ?? rowIdx + 1}
                    {/* Borda inferior da calha: arraste para redimensionar só esta linha (estilo Excel) */}
                    <div title="Arraste para ajustar a altura da linha"
                      style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 5, cursor: 'row-resize', zIndex: 3 }}
                      onMouseDown={(ev) => startRowResize(ev, e.id)} />
                  </td>
                  {colOrder.filter(c => !hiddenCols.has(c)).map(colId => decorateCell(cells[colId], colId, e.id, e.fmt, rangeEdges.get(e.id + '|' + colId), rowIdx, rowIdx === filtrada.length - 1))}

                  {/* Colunas personalizadas. Os selects abaixo casam a altura com a caixa útil do
                     <td> (altura da linha menos a borda de 1px): com 26px fixos, qualquer coluna
                     personalizada visível virava um piso de 27px na linha inteira. display:block
                     pelo mesmo motivo do checkbox da Curva — select inline-block é alinhado pela
                     baseline e sobrava meio pixel nas alturas ímpares. */}
                  {customCols.filter(col => !hiddenCols.has(col.id)).map(col => {
                    const cellVal = (e.customCols || {})[col.id] || '';
                    let cell;
                    if (col.type === 'boolean') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <select className="input" disabled={readOnly} style={{ display: 'block', width: '100%', height: 'calc(var(--lista-row-h, 21px) - 1px)', fontSize: 11, padding: '0 4px' }}
                          value={cellVal} onChange={ev => handleCellSave(e.id, col.id, ev.target.value)}>
                          <option value="">—</option>
                          <option value="sim">Sim</option>
                          <option value="não">Não</option>
                        </select>
                      </td>
                    );
                    else if (col.type === 'list') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <select className="input" disabled={readOnly} style={{ display: 'block', width: '100%', height: 'calc(var(--lista-row-h, 21px) - 1px)', fontSize: 11, padding: '0 4px' }}
                          value={cellVal} onChange={ev => handleCellSave(e.id, col.id, ev.target.value)}>
                          <option value="">—</option>
                          {(col.options || []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                      </td>
                    );
                    else if (col.type === 'currency') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()} className="num" style={{ textAlign: 'right' }}>
                        <EditableCell type="number" value={cellVal} onSave={v => handleCellSave(e.id, col.id, v)}
                          readOnly={readOnly} style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
                          onExitEdit={exitEdit} />
                      </td>
                    );
                    else if (col.type === 'percent') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: alignJC(effFmt(e, col.id).align) }}>
                          <div style={{ width: 50, flexShrink: 0 }}>
                            <EditableCell type="number" value={cellVal} onSave={v => handleCellSave(e.id, col.id, v)} readOnly={readOnly}
                              onExitEdit={exitEdit} />
                          </div>
                          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>%</span>
                        </div>
                      </td>
                    );
                    else if (col.type === 'duration') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: alignJC(effFmt(e, col.id).align) }}>
                          <div style={{ width: 50, flexShrink: 0 }}>
                            <EditableCell type="number" value={cellVal} onSave={v => handleCellSave(e.id, col.id, v)} readOnly={readOnly}
                              onExitEdit={exitEdit} />
                          </div>
                          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>d</span>
                        </div>
                      </td>
                    );
                    else if (col.type === 'autocomplete') cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <EditableCell type="text" value={cellVal} listId={`dl-${col.id}`}
                          onSave={v => handleCellSave(e.id, col.id, v)} readOnly={readOnly}
                          onExitEdit={exitEdit} />
                      </td>
                    );
                    else cell = (
                      <td key={col.id} onClick={ev => ev.stopPropagation()}>
                        <EditableCell type={col.type} value={cellVal} onSave={v => handleCellSave(e.id, col.id, v)} readOnly={readOnly}
                          onExitEdit={exitEdit} />
                      </td>
                    );
                    return decorateCell(cell, col.id, e.id, e.fmt, rangeEdges.get(e.id + '|' + col.id), rowIdx, rowIdx === filtrada.length - 1);
                  })}

                  <td></td>
                </tr>
              );
            })}
            {virtualize && botPad > 0 && (
              <tr aria-hidden="true"><td colSpan={99} style={{ height: botPad, padding: 0, border: 'none' }} /></tr>
            )}

            {/* Linhas em branco (estilo Project/Excel): digitar o nome cria a tarefa.
               Só quando editável e sem filtro; caso contrário mostra a mensagem de estado vazio. */}
            {(() => {
              const semFiltro = !filtroResp && !filtroPreset && !filtroTaskIds.length && !filtroTexto && !filtroVinculo && !Object.keys(columnFilters).length;
              const visCols = colOrder.filter(c => !hiddenCols.has(c));
              const visCustom = customCols.filter(col => !hiddenCols.has(col.id));
              const blankFrozen = (colId) => ({ position: 'sticky', left: frozenLeft[colId], zIndex: 1, background: 'var(--surface)', isolation: 'isolate' });
              if (!readOnly && semFiltro) {
                const nBlanks = Math.max(4, 25 - filtrada.length);
                return Array.from({ length: nBlanks }).map((_, k) => (
                  <tr key={'blank-' + k} className="lista-row-blank" style={{ '--lista-row-h': rowH + 'px' }}>
                    <td style={{ position: 'sticky', left: 0, zIndex: 2, background: 'var(--surface)', isolation: 'isolate', width: GUTTER_W, minWidth: GUTTER_W, textAlign: 'center', color: 'var(--text-faint)', fontSize: 11, fontFamily: 'var(--font-mono, monospace)' }}>
                      {filtrada.length + k + 1}
                    </td>
                    {visCols.map(colId => {
                      if (colId === 'etapa') return (
                        <td key="etapa" style={{ ...blankFrozen('etapa'), padding: 0 }}
                          onMouseDown={(ev) => { if (ev.target.tagName !== 'INPUT') ev.currentTarget.querySelector('input')?.focus(); }}>
                          <input
                            ref={k === 0 ? blankFirstRef : undefined}
                            className="lista-blank-input"
                            placeholder={k === 0 ? 'Nova tarefa…' : ''}
                            onFocus={() => setBlankSelectedIdx(k)}
                            onKeyDown={(ev) => {
                              // Ctrl++ com o foco numa linha em branco (ainda sem nome digitado):
                              // não existe uma tarefa aqui pra servir de âncora do atalho normal
                              // (baseado em selectedRowIds/etapas), então cola/insere logo depois
                              // da ÚLTIMA tarefa real — sem isso, colar um grupo copiado "no fim
                              // da lista" não tinha como funcionar clicando na linha em branco.
                              if ((ev.ctrlKey || ev.metaKey) && !ev.currentTarget.value.trim() &&
                                  (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd')) {
                                ev.preventDefault();
                                if (!readOnly && filtrada.length) {
                                  const lastId = filtrada[filtrada.length - 1].id;
                                  if (rowClipRef.current && rowClipRef.current.length) pasteRow(lastId, 'below');
                                  else insertTask(lastId, 'below');
                                }
                                return;
                              }
                              // Só "selecionada" (sem digitar ainda): qualquer tecla de verdade vira
                              // edição normal — as setas continuam navegando entre linhas, não contam.
                              if (blankSelectedIdx === k && ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') {
                                setBlankSelectedIdx(null);
                              }
                              if (ev.key === 'ArrowDown') {
                                ev.preventDefault();
                                ev.currentTarget.closest('tr')?.nextElementSibling?.querySelector('input.lista-blank-input')?.focus();
                                return;
                              }
                              if (ev.key === 'ArrowUp') {
                                ev.preventDefault();
                                const prevInput = ev.currentTarget.closest('tr')?.previousElementSibling?.querySelector('input.lista-blank-input');
                                if (prevInput) { prevInput.focus(); return; }
                                // 1ª linha em branco: volta o foco pra grade real (última linha).
                                if (!selectedCell) {
                                  const rows = filtrada.map(x => x.id);
                                  if (rows.length) setSelectedCell({ taskId: rows[rows.length - 1], colId: 'etapa' });
                                }
                                listaScrollRef.current?.focus?.({ preventScroll: true });
                                return;
                              }
                              if (ev.key !== 'Enter') return;
                              const v = ev.currentTarget.value;
                              if (v.trim()) { ev.currentTarget.value = ''; createFromBlank(v, k); return; }
                              // Linha vazia: Enter só desce para a próxima linha em branco (estilo Excel).
                              ev.preventDefault();
                              ev.currentTarget.closest('tr')?.nextElementSibling?.querySelector('input.lista-blank-input')?.focus();
                            }}
                            onBlur={(ev) => {
                              setBlankSelectedIdx(idx => idx === k ? null : idx);
                              const v = ev.currentTarget.value;
                              if (v.trim()) { ev.currentTarget.value = ''; createFromBlank(v, k); }
                            }}
                            style={{
                              width: '100%', height: '100%', border: 'none', background: 'transparent',
                              font: 'inherit', fontSize: 11, color: 'var(--text)', padding: '0 10px 0 30px',
                              outline: blankSelectedIdx === k ? '2px solid var(--brand)' : 'none', outlineOffset: -2,
                              caretColor: blankSelectedIdx === k ? 'transparent' : 'auto',
                            }}
                          />
                        </td>
                      );
                      if (colId === 'wbs' || colId === 'id') return <td key={colId} style={blankFrozen(colId)} />;
                      return <td key={colId} />;
                    })}
                    {visCustom.map(col => <td key={col.id} />)}
                    <td />
                  </tr>
                ));
              }
              if (filtrada.length === 0) {
                return (
                  <tr>
                    <td colSpan={visCols.length + visCustom.length + 2} style={{ textAlign: 'center', padding: '24px 0', color: 'var(--text-faint)', fontSize: 13 }}>
                      {visible.length === 0
                        ? 'Nenhuma tarefa cadastrada'
                        : 'Nenhuma tarefa corresponde aos filtros aplicados'}
                    </td>
                  </tr>
                );
              }
              return null;
            })()}
          </tbody>
          <tfoot>
            {(() => {
              // Rodapé alinhado célula-a-célula à ordem/visibilidade atual das colunas.
              const leaves = etapas.filter(x => !x.isGroup);
              const w = (x) => custoOrcadoMap[x.id] || 0;
              const tp = leaves.reduce((s, x) => s + w(x), 0);
              // Sem arredondar: o total mostra duas casas decimais (fmtPct2).
              const totalPct = !tp
                ? (leaves.length ? leaves.reduce((s, x) => s + (x.avanco || 0), 0) / leaves.length : 0)
                : leaves.reduce((s, x) => s + (x.avanco || 0) * w(x), 0) / tp;
              const footSaldo = totalCustoEf - totalReal; // usa o mesmo custo efetivo do total (consistente com vínculos)
              // Um tom mais forte que --surface-muted (quase branco), pra a barra de total se
              // destacar de verdade das linhas normais em vez de se confundir com o fundo.
              const footBg = 'var(--border-strong)';
              const stick = (cid, extra) => ({ position: 'sticky', left: frozenLeft[cid], background: footBg, zIndex: 1, isolation: 'isolate', ...extra });
              const num = { textAlign: 'right', fontWeight: 700, fontSize: 12 };
              const foot = {
                wbs: <td key="wbs" style={stick('wbs')} />,
                id: <td key="id" style={stick('id')} />,
                etapa: <td key="etapa" style={stick('etapa', { fontWeight: 700, fontSize: 12.5, color: 'var(--text)', boxShadow: '1px 0 0 var(--border)' })}>Total do cronograma</td>,
                avanco: <td key="avanco"><div style={{ display: 'flex', alignItems: 'center', gap: 6 }}><div style={{ flex: 1, minWidth: 40 }}><div className="progress"><span style={{ width: totalPct + '%' }} /></div></div><span className="num" style={{ fontWeight: 700, fontSize: 12.5, minWidth: 56, textAlign: 'right' }}>{fmtPct2(totalPct)}</span></div></td>,
                peso: <td key="peso" className="num mono" style={num}>{fmtPct2(100)}</td>,
                custo: <td key="custo" className="num mono" style={num}>{fmtBRL(totalCustoEf)}</td>,
                custoReal: <td key="custoReal" className="num mono" style={num}>{fmtBRL(totalReal)}</td>,
                custoOrcado: <td key="custoOrcado" className="num mono" style={num}>{fmtBRL(totalCustoOrcado)}</td>,
                saldo: <td key="saldo" className="num mono" style={{ ...num, color: totalSaldo < 0 ? 'var(--danger)' : 'inherit' }}>{fmtBRL(totalSaldo)}</td>,
              };
              return (
                <tr style={{ fontWeight: 600, borderTop: '2px solid var(--border)', background: footBg, height: 48 }}>
                  <td style={{ position: 'sticky', left: 0, zIndex: 2, background: footBg, isolation: 'isolate', width: GUTTER_W, minWidth: GUTTER_W }} />
                  {colOrder.filter(c => !hiddenCols.has(c)).map(c => {
                    const cell = foot[c] || <td key={c} />;
                    if (dragOverCol?.id !== c) return cell;
                    const cls = [cell.props.className, `drag-over-col-${dragOverCol.side}`].filter(Boolean).join(' ');
                    return React.cloneElement(cell, { className: cls });
                  })}
                  {customCols.filter(col => !hiddenCols.has(col.id)).map(col => <td key={col.id} />)}
                  <td />
                </tr>
              );
            })()}
          </tfoot>
        </table>
        {Object.entries(autocompleteOptionsByCol).map(([colId, opts]) => (
          <datalist key={colId} id={`dl-${colId}`}>
            {opts.map(o => <option key={o} value={o} />)}
          </datalist>
        ))}
        <datalist id="dl-pavimento">
          {pavimentoOptions.map(o => <option key={o} value={o} />)}
        </datalist>
        {marquee && (
          // zIndex 2: acima das células congeladas (1) e ABAIXO dos th fixos do cabeçalho (3, 6, 7),
          // senão o tracejado passava por cima do cabeçalho ao rolar.
          <div ref={marqueeRef} className="copy-marquee" style={{ position: 'absolute', left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height, pointerEvents: 'none', zIndex: 2 }} />
        )}
      </div>

      {/* Barra de status estilo Excel: Contagem/Soma/Média da seleção (só com 2+ células numéricas) */}
      {(() => {
        const st = selectionStats();
        if (!st) return null;
        const item = { display: 'inline-flex', gap: 5, alignItems: 'baseline' };
        const val = { color: 'var(--text)', fontWeight: 700 };
        return (
          <div style={{
            flexShrink: 0, height: 32, borderTop: '1px solid var(--border)', background: 'var(--surface)',
            color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
            gap: 24, padding: '0 18px', fontSize: 13, fontVariantNumeric: 'tabular-nums',
          }}>
            <span style={item}>Contagem:<span style={val}>{st.count}</span></span>
            <span style={item}>Soma:<span style={val}>{st.soma}</span></span>
            <span style={item}>Média:<span style={val}>{st.media}</span></span>
          </div>
        );
      })()}

      {showTaskForm && (() => {
        // Navega pela lista NÃO filtrada (visible) — assim editar a tarefa aberta (ex. nome,
        // status) e ela deixar de bater com um filtro ativo não desabilita Anterior/Próxima.
        const idx = visible.findIndex(e => e.id === selectedId);
        return (
          <TaskFormPanel
            task={idx >= 0 ? visible[idx] : null}
            etapas={etapas}
            onCommit={onCommit}
            readOnly={readOnly}
            canPrev={idx > 0}
            canNext={idx >= 0 && idx < visible.length - 1}
            onPrev={() => { if (idx > 0) setSelectedId(visible[idx - 1].id); }}
            onNext={() => { if (idx >= 0 && idx < visible.length - 1) setSelectedId(visible[idx + 1].id); }}
            onAbrirTarefa={irParaTarefa}
            onClose={() => setShowTaskForm(false)}
          />
        );
      })()}

      {showAddCol && <AddColModal onClose={() => setShowAddCol(false)} onAdd={handleAddCol} />}

      {showRowHDialog && (
        <RowHeightModal
          value={rowHeights[rowHDialogTargets[0]] ?? rowH}
          min={ROW_H_MIN} max={ROW_H_MAX}
          count={rowHDialogTargets.length}
          onApply={(v) => onRowHeightsChange?.(prev => {
            const next = { ...prev };
            rowHDialogTargets.forEach(id => { next[id] = v; });
            return next;
          })}
          onReset={() => onRowHeightsChange?.(prev => {
            const next = { ...prev };
            rowHDialogTargets.forEach(id => { delete next[id]; });
            return next;
          })}
          onClose={() => setShowRowHDialog(false)}
        />
      )}

      {/* Modal de confirmação de exclusão (pergunta o que fazer com os itens vinculados) */}
      {deleteConfirm?.length > 0 && (
        <ExcluirTarefasModal etapas={etapas} ids={deleteConfirm} vinculos={vinculos} isAdmin={isAdmin}
          onCancel={() => setDeleteConfirm(null)} onConfirm={confirmDelete} />
      )}

      {/* Modal de inserção de pavimentos */}
      {showPavimentos && (
        <PavimentosModal
          etapas={etapas}
          rowNumberMap={rowNumberMap}
          customCols={customCols}
          onCommit={onCommit}
          pavimentosSalvos={pavimentosSalvos}
          onPavimentosCriados={onPavimentosCriados}
          onPavimentoExcluir={onPavimentoExcluir}
          // Só quem pode editar grava a ordem (a Medição usa a mesma regra); sem a função o botão não aparece.
          onSalvarOrdemPavimentos={readOnly ? undefined : onSalvarOrdemPavimentos}
          isAdmin={isAdmin}
          onClose={() => setShowPavimentos(false)}
        />
      )}

      {/* Modal de vínculo em lote de predecessoras/sucessoras */}
      {showVincularTarefas && (
        <VincularTarefasModal
          etapas={etapas}
          rowNumberMap={rowNumberMap}
          onCommit={onCommit}
          onClose={() => setShowVincularTarefas(false)}
        />
      )}
      {showTarefasLivres && (
        <TarefasLivresModal
          etapas={etapas}
          onCommit={onCommit}
          onClose={() => setShowTarefasLivres(false)}
        />
      )}

      {/* Modal de importação de EAP (Excel/CSV) */}
      {showImportEAP && (
        <ImportarEAPModal
          etapas={etapas}
          customCols={customCols}
          onCommit={onCommit}
          onClose={() => setShowImportEAP(false)}
        />
      )}

      {/* Localizar e substituir (Ctrl+L) — estilo Excel. Localizar procura em todas as colunas
          visíveis (próxima ou tudo); Substituir age só no nome da tarefa (os outros campos são
          derivados ou têm formato próprio, não são texto livre). Redimensionável porque a lista
          de "Localizar tudo" precisa de espaço. */}
      {showLocalizar && (
        <Modal title="Localizar e substituir" subtitle="Buscar nas colunas visíveis da Lista" size="lg" draggable resizable overlay={false}
          onClose={() => setShowLocalizar(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setShowLocalizar(false)}>Fechar</button>
              {!readOnly && (
                <>
                  <button className="btn btn-ghost" onClick={substituirTodos} disabled={!localizarTermo.trim()}>
                    {selectedRowIds().size ? 'Substituir todos (seleção)' : 'Substituir todos'}
                  </button>
                  <button className="btn btn-ghost" onClick={substituirAtual} disabled={!localizarTermo.trim()}>Substituir</button>
                </>
              )}
              <button className="btn btn-ghost" onClick={localizarTudo} disabled={!localizarTermo.trim()}>Localizar tudo</button>
              <button className="btn btn-primary" onClick={localizarProximo} disabled={!localizarTermo.trim()}>Localizar próxima</button>
            </>
          }>
          {/* height:100% + flex: a lista de resultados cresce ao arrastar o canto do modal (o
              flex-basis mantém a altura padrão enquanto o modal não foi redimensionado). */}
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={{ flexShrink: 0 }}>
              <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>Localizar</label>
              <input autoFocus className="input" placeholder="Digite e pressione Enter…"
                value={localizarTermo}
                onChange={e => { setLocalizarTermo(e.target.value); localizarIdxRef.current = -1; setLocalizarResultados(null); setLocalizarSel(-1); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); localizarProximo(); } }}
                style={{ width: '100%' }} />
              {!readOnly && (
                <>
                  <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', margin: '10px 0 4px' }}>Substituir por</label>
                  <input className="input" placeholder="Novo texto (nome da tarefa)…"
                    value={substituirTermo}
                    onChange={e => setSubstituirTermo(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); substituirAtual(); } }}
                    style={{ width: '100%' }} />
                </>
              )}
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>
                Procura em todas as colunas visíveis, sem diferenciar acento nem maiúscula. Enter ou "Localizar próxima" percorre os resultados; "Localizar tudo" lista todos, e clicar num resultado leva até a célula (se estiver num grupo recolhido, o grupo abre).
                {!readOnly && (selectedRowIds().size
                  ? ' "Substituir" troca a ocorrência atual no nome; "Substituir todos" troca só nas tarefas selecionadas na grade (1 passo de desfazer).'
                  : ' "Substituir" troca a ocorrência atual no nome; "Substituir todos" troca em todas as tarefas visíveis de uma vez (1 passo de desfazer). Selecione células/linhas antes de abrir pra restringir a troca a elas.')}
              </div>
            </div>
            {localizarResultados && (() => {
              const { itens, truncado, ocultosPorFiltro } = localizarResultados;
              const nRecolhidos = itens.filter(r => r.recolhido).length;
              return (
                <>
                  <div role="listbox" tabIndex={0} aria-label="Resultados da busca" onKeyDown={teclasDaListaDeResultados}
                    style={{ flex: '1 1 260px', minHeight: 120, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8, marginTop: 12, outline: 'none' }}>
                    {itens.length === 0 ? (
                      <div style={{ padding: '18px 16px', fontSize: 13, color: 'var(--text-faint)', textAlign: 'center' }}>Nenhum resultado para esse termo.</div>
                    ) : (
                      <table className="tbl" style={{ width: '100%' }}>
                        <thead><tr><th style={{ width: 90 }}>WBS</th><th>Tarefa</th><th style={{ width: 150 }}>Coluna</th><th>Valor</th></tr></thead>
                        <tbody>
                          {itens.map((r, i) => {
                            const e = etapaPorId.get(r.taskId);
                            return (
                              <tr key={`${r.taskId}|${r.colId}`} data-resultado={i} role="option" aria-selected={i === localizarSel}
                                onClick={() => abrirResultado(i)}
                                style={{ cursor: 'pointer', background: i === localizarSel ? 'var(--brand-100)' : undefined }}>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--text-muted)' }}>{wbsMap[r.taskId] || ''}</td>
                                <td>
                                  {e?.etapa || r.taskId}
                                  {r.recolhido && <span title="Está num grupo recolhido: o grupo abre ao clicar" style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-faint)' }}>em grupo recolhido</span>}
                                </td>
                                <td style={{ color: 'var(--text-muted)' }}>{r.colLabel}</td>
                                <td>{r.texto}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                  <div style={{ flexShrink: 0, paddingTop: 6, fontSize: 12, color: 'var(--text-muted)' }}>
                    {itens.length}{truncado ? '+' : ''} resultado{itens.length === 1 ? '' : 's'}
                    {truncado && ` · mostrando os primeiros ${LIMITE_RESULTADOS}, refine o termo`}
                    {nRecolhidos > 0 && ` · ${nRecolhidos} em grupo recolhido`}
                    {ocultosPorFiltro > 0 && ` · ${ocultosPorFiltro} tarefa${ocultosPorFiltro === 1 ? '' : 's'} escondida${ocultosPorFiltro === 1 ? '' : 's'} por filtro não entra${ocultosPorFiltro === 1 ? '' : 'm'}`}
                  </div>
                </>
              );
            })()}
          </div>
        </Modal>
      )}

      {/* Ortografia (F7) */}
      {showOrtografia && (
        <OrtografiaModal
          etapas={etapas}
          filtrada={filtrada}
          cursorInicial={selectedCell?.taskId ?? selectedId ?? null}
          onAlterarUma={alterarPalavraOrtografia}
          onAlterarTodas={alterarPalavraOrtografiaEmTodas}
          onFocarTarefa={focarTarefaOrtografia}
          onClose={() => setShowOrtografia(false)}
        />
      )}

      {/* Menu de contexto — botão direito na linha */}
      {ctxMenu?.kind !== 'col' && ctxMenu && !readOnly && (
        <div ref={ctxMenuRef} className="ctx-menu" style={{ left: ctxMenuPos?.left ?? ctxMenu.x, top: ctxMenuPos?.top ?? ctxMenu.y }}>
          <button onClick={() => { insertTask(ctxMenu.taskId, 'above'); setCtxMenu(null); }}>
            ↑ Inserir linha acima
          </button>
          <button onClick={() => { insertTask(ctxMenu.taskId, 'below'); setCtxMenu(null); }}>
            ↓ Inserir linha abaixo
          </button>
          <button onClick={() => { insertTask(ctxMenu.taskId, 'below', true); setCtxMenu(null); }}>
            ◆ Inserir marco
          </button>
          <hr />
          <button onClick={() => { cutSelection(ctxMenu.taskId); setCtxMenu(null); }}>
            Recortar
          </button>
          <button onClick={() => { if (selectedCell) copyCell(); else copyRow(ctxMenu.taskId); showMarquee(); setCtxMenu(null); }}>
            Copiar
          </button>
          <div className="ctx-submenu-wrap"
            onMouseEnter={() => { clearTimeout(pasteFlyoutCloseTimer.current); setPasteFlyoutOpen(true); }}
            onMouseLeave={() => { pasteFlyoutCloseTimer.current = setTimeout(() => setPasteFlyoutOpen(false), 150); }}>
            <button onClick={() => { pasteSmart('all', ctxMenu.taskId); setCtxMenu(null); }}>
              Colar <span aria-hidden="true">›</span>
            </button>
            {pasteFlyoutOpen && (
              <div ref={pasteSubmenuRef} className="ctx-menu ctx-submenu" style={pasteSubmenuFlip ? { right: '100%' } : { left: '100%' }}>
                <button onClick={() => { pasteSmart('all', ctxMenu.taskId); setCtxMenu(null); }}>
                  Colar
                </button>
                <button disabled={!cellClipRef.current?.grid || !!cutPendingRef.current}
                  onClick={() => { pasteCell('values'); setCtxMenu(null); }}>
                  Colar somente valores
                </button>
                <button disabled={!cellClipRef.current?.grid || !!cutPendingRef.current}
                  onClick={() => { pasteCell('format'); setCtxMenu(null); }}>
                  Colar formatação
                </button>
              </div>
            )}
          </div>
          <hr />
          <button onClick={() => {
            const ids = selectedRowIds(); ids.add(ctxMenu.taskId);
            onCommit(indentTasks(etapas, [...ids])); setCtxMenu(null);
          }}>
            → Recuar (subtarefa)
          </button>
          <button onClick={() => {
            const ids = selectedRowIds(); ids.add(ctxMenu.taskId);
            onCommit(outdentTasks(etapas, [...ids])); setCtxMenu(null);
          }}>
            ← Avançar (promover)
          </button>
          {ehGrupoVazio && (
            <button
              title="Este grupo não tem subtarefas: volta a ser uma tarefa comum (Ctrl+Z desfaz)"
              onClick={() => {
                onCommit(converterGrupoEmTarefa(ctxMenu.taskId, etapas));
                toast(`"${ctxMenuTask.etapa}" voltou a ser uma tarefa comum`, { tone: 'success', icon: 'check' });
                setCtxMenu(null);
              }}>
              Converter em tarefa
            </button>
          )}
          <hr />
          <button onClick={() => {
            const ids = selectedRowIds(); ids.add(ctxMenu.taskId);
            onCommit(autoScheduleFromDeps(etapas.map(t => (ids.has(t.id) && !t.isGroup) ? { ...t, modo: 'auto' } : t)));
            setCtxMenu(null);
          }}>
            <Icon name="clock" size={13} style={{ marginRight: 6 }} />Agendar Automático
          </button>
          <button onClick={() => {
            const ids = selectedRowIds(); ids.add(ctxMenu.taskId);
            onCommit(autoScheduleFromDeps(etapas.map(t => (ids.has(t.id) && !t.isGroup) ? { ...t, modo: 'manual' } : t)));
            setCtxMenu(null);
          }}>
            <Icon name="pin" size={13} style={{ marginRight: 6 }} />Agendar Manual
          </button>
          {podeReprogramar && (
            <>
              <hr />
              <button onClick={() => { onCommit(reprogramarRestante(ctxMenu.taskId, etapas)); setCtxMenu(null); }}>
                <Icon name="calendar" size={13} style={{ marginRight: 6 }} />Reprogramar restante
              </button>
            </>
          )}
          {grupoPesos && (
            <>
              <hr />
              <button
                title={`Abre o Distribuir pesos de "${grupoPesos.etapa}" em Orçamento × Cronograma${grupoPesos.id !== ctxMenu.taskId ? ' (o grupo que reparte o peso desta tarefa)' : ''}`}
                onClick={() => { onIrParaDistribuicao(grupoPesos.id); setCtxMenu(null); }}>
                <Icon name="chart" size={13} style={{ marginRight: 6 }} />Distribuir pesos (Orç. × Cronograma)
              </button>
            </>
          )}
          <hr />
          <button onClick={() => {
            const ids = selectedRowIds();
            ids.add(ctxMenu.taskId); // inclui a linha clicada
            setRowHDialogTargets([...ids]);
            setShowRowHDialog(true);
            setCtxMenu(null);
          }}>
            Altura da linha…
          </button>
          <hr />
          <button className="danger" onClick={() => {
            const ids = selectedRowIds(); ids.add(ctxMenu.taskId);
            setDeleteConfirm([...ids]); setCtxMenu(null);
          }}>
            Excluir tarefa
          </button>
        </div>
      )}

      {/* Menu de contexto — botão direito no cabeçalho de coluna */}
      {ctxMenu?.kind === 'col' && (
        <div ref={ctxMenuRef} className="ctx-menu" style={{ left: ctxMenuPos?.left ?? ctxMenu.x, top: ctxMenuPos?.top ?? ctxMenu.y }}>
          <button onClick={() => { selectColumn(ctxMenu.colId); setCtxMenu(null); }}>
            Selecionar coluna
          </button>
          {multiSelCols.length > 1 ? (
            <button onClick={() => {
              onHiddenColsChange(prev => new Set([...prev, ...multiSelCols.filter(c => !LISTA_FROZEN.includes(c))]));
              setMultiSelCols([]);
              setCtxMenu(null);
            }}>
              Ocultar {multiSelCols.length} colunas selecionadas
            </button>
          ) : !LISTA_FROZEN.includes(ctxMenu.colId) && (
            <button onClick={() => { toggleColVisibility(ctxMenu.colId); setCtxMenu(null); }}>
              Ocultar coluna
            </button>
          )}
          {hiddenCols.size > 0 && (
            <>
              <hr />
              <button onClick={() => { onHiddenColsChange(new Set()); setCtxMenu(null); }}>
                Reexibir todas
              </button>
            </>
          )}
          <hr />
          <button onClick={() => { setShowAddCol(true); setCtxMenu(null); }}>
            Inserir coluna
          </button>
          {isAdmin && customCols.some(c => c.id === ctxMenu.colId) && (
            <button style={{ color: 'var(--danger)' }}
              onClick={() => { handleDeleteCol(ctxMenu.colId); setCtxMenu(null); }}>
              Excluir coluna
            </button>
          )}
        </div>
      )}
    </div>
    </>
  );
};
