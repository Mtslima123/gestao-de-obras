// Motor de agenda do Cronograma — funções puras de dados/hierarquia/distribuição.
// Extraídas de Cronograma.jsx (movimento verbatim, comportamento idêntico) para
// reduzir o tamanho do componente. Operam sobre `etapas` (offset em DIAS) e não
// têm state, JSX nem efeitos colaterais. Datas/dias úteis vêm de ./cronogramaDateUtils.

import { formatBRL as formatBRLUtil } from '../../utils/formatters';
import { offsetToDate, offsetToISO, dateToOffset, parseAnyDateToISO, taskEnd, workStart, workDur, projectStartOffset, nextMonthStartOffset } from './cronogramaDateUtils';

// ─── Funções puras de dados ──────────────────────────────────────────────────

export function migrateEtapas(raw) {
  const arr = (raw || []).map(e => ({
    nivel: 0, parentId: null, isGroup: false,
    collapsed: false, responsavel: '', pavimento: '', customCols: {},
    milestone: false, custo: 0, showInDist: false,
    restricaoTipo: 'asap', restricaoData: '',
    fator_peso: 1, valorVinculadoFixo: null, modo: 'auto',
    ...e,
    showInDist: e.showInDist ?? false,
    fator_peso: e.fator_peso ?? 1,
    valorVinculadoFixo: e.valorVinculadoFixo ?? null,
    modo: e.modo === 'manual' ? 'manual' : 'auto',
    dep: (e.dep || []).map(d =>
      typeof d === 'string' ? { id: d, tipo: 'TI', lag: 0 } : d
    ),
  }));
  // Atribui displayId permanente às tarefas que ainda não possuem. O displayId é o "ID" mostrado e
  // digitado em Predecessora/Sucessora (ver computeIdMap): como agora é identidade, um número
  // repetido (ex.: linhas coladas de outra obra) vira ambiguidade; o segundo a aparecer recebe um
  // número novo, no fim da sequência.
  const maxDid = arr.reduce((m, e) => Math.max(m, e.displayId || 0), 0);
  let nextDid = maxDid + 1;
  const usados = new Set();
  return arr.map(e => {
    if (e.displayId && !usados.has(e.displayId)) { usados.add(e.displayId); return e; }
    const novo = nextDid++;
    usados.add(novo);
    return { ...e, displayId: novo };
  });
}

export const fmtBRL   = (n) => formatBRLUtil(n);
export const parseBRL  = s => { const n = parseFloat(String(s).replace(/R\$\s?/g, '').replace(/\./g, '').replace(',', '.')); return isNaN(n) ? 0 : Math.max(0, n); };

export function computeAllWBS(etapas) {
  const result = {}, counters = {};
  etapas.forEach(e => {
    const scope = e.parentId || '__root__';
    counters[scope] = (counters[scope] || 0) + 1;
    result[e.id] = e.parentId
      ? (result[e.parentId] || '?') + '.' + counters[scope]
      : String(counters[scope]);
  });
  return result;
}

// Recalcula nivel (da cadeia parentId) e isGroup (tem filhos diretos) após mudança de hierarquia
export function recomputeHierarchy(arr) {
  const map = new Map(arr.map(e => [e.id, e]));

  function getNivel(id, visited = new Set()) {
    if (visited.has(id)) return 0;
    visited.add(id);
    const t = map.get(id);
    if (!t || !t.parentId) return 0;
    return 1 + getNivel(t.parentId, visited);
  }

  const childCount = new Map();
  arr.forEach(e => {
    if (e.parentId) childCount.set(e.parentId, (childCount.get(e.parentId) || 0) + 1);
  });

  const rebuilt = arr.map(e => {
    const isGroup = (childCount.get(e.id) || 0) > 0;
    // Vira grupo AGORA (era folha até este recálculo, ex.: Recuar): a Predecessora/
    // Sucessora própria que ela carregava fica morta (autoScheduleFromDeps nunca reagenda
    // pelo dep de um grupo) — zera aqui, na hora exata da conversão. Uma tarefa que JÁ era
    // grupo antes desta chamada mantém o dep como estava (o Fluxo Executivo liga
    // tarefas-resumo entre si de propósito — FluxoExecutivo.jsx — essa passagem não pode
    // apagar aquele vínculo).
    const viraGrupoAgora = isGroup && !e.isGroup;
    return { ...e, nivel: getNivel(e.id), isGroup, dep: viraGrupoAgora ? [] : e.dep };
  });

  // Para tarefas resumo, recalcula avanco/inicio/dur a partir dos filhos diretos
  return rebuilt.map(e => {
    if (!e.isGroup) return e;
    const filhos = rebuilt.filter(f => f.parentId === e.id);
    if (filhos.length === 0) return e;
    const avanco = Math.round(filhos.reduce((s, f) => s + (f.avanco || 0), 0) / filhos.length);
    const inicio = Math.min(...filhos.map(f => f.inicio));
    const fim    = Math.max(...filhos.map(f => f.inicio + (f.dur || 0)));
    return { ...e, avanco, inicio, dur: Math.max(1, fim - inicio) };
  });
}

// Recua as tarefas selecionadas — cada uma passa a ser filha da tarefa imediatamente acima
export function indentTasks(etapas, selectedIds) {
  const selSet = new Set(selectedIds);

  function isDescendant(id, targetId) {
    let cur = etapas.find(e => e.id === id);
    while (cur && cur.parentId) {
      if (cur.parentId === targetId) return true;
      cur = etapas.find(e => e.id === cur.parentId);
    }
    return false;
  }

  const novas = etapas.map((e, idx) => {
    if (!selSet.has(e.id)) return e;
    if (idx === 0) return e;

    const nivelAtual = e.nivel || 0;
    // pai correto = tarefa-irmã imediatamente acima (mesmo nível atual);
    // sobe a lista parando se encontrar um ancestral (nível menor) antes de uma irmã
    let above = null;
    for (let i = idx - 1; i >= 0; i--) {
      if (selSet.has(etapas[i].id)) continue; // ignora o próprio bloco selecionado (recua todos sob a mesma irmã)
      const n = etapas[i].nivel || 0;
      if (n < nivelAtual) break;            // chegou ao pai sem achar irmã -> não recua
      if (n === nivelAtual) { above = etapas[i]; break; }
      // n > nivelAtual: descendente de uma irmã anterior -> continua subindo
    }
    if (!above) return e;                   // sem irmã acima -> recuo inválido
    if (above.id === e.parentId) return e;  // já é filho da tarefa acima
    if (isDescendant(above.id, e.id)) return e; // evita ciclo
    return { ...e, parentId: above.id };
  });

  return recomputeHierarchy(novas);
}

// Promove as tarefas selecionadas — remove um nível hierárquico (filho → irmão do pai)
export function outdentTasks(etapas, selectedIds) {
  const selSet = new Set(selectedIds);
  const map = new Map(etapas.map(e => [e.id, e]));

  const novas = etapas.map(e => {
    if (!selSet.has(e.id)) return e;
    if (!e.parentId) return e; // já é raiz
    if (selSet.has(e.parentId)) return e; // a própria pai também vai subir — a filha acompanha, sem subir ela mesma
    const pai = map.get(e.parentId);
    return { ...e, parentId: pai ? pai.parentId : null };
  });

  return recomputeHierarchy(novas);
}

export function computeSuccessors(etapas) {
  const r = {};
  etapas.forEach(e => { r[e.id] = []; });
  etapas.forEach(e => (e.dep || []).forEach(d => {
    const pid = typeof d === 'string' ? d : d.id;
    if (r[pid]) r[pid].push(e.id);
  }));
  return r;
}

// Número de linha (posição atual, 1-based) de cada tarefa no array `etapas` — que já é
// mantido na ordem visual real (drag-and-drop, indentar/recuar, recortar/colar linha
// reordenam o próprio array, não só a exibição). É o número da calha cinza e o que se mostra e
// digita em Predecessora/Sucessora: acompanha a tarefa quando ela muda de posição, estilo MS
// Project (o vínculo é guardado pelo id interno; só o TEXTO dessas colunas é renumerado). Passe único, mesmo
// padrão de rollup de computeSuccessors/computeAllWBS (evita repetir busca linear por
// tarefa, que já causou problema de performance neste projeto em EAPs grandes).
export function computeRowNumberMap(etapas) {
  const map = {};
  etapas.forEach((e, i) => { map[e.id] = i + 1; });
  return map;
}

// ─── Vínculo cruzado (ciclo) ─────────────────────────────────────────────────
// Como no MS Project, A não pode depender de B se B já depende de A, nem por uma cadeia (A→B→C→A):
// o agendador não tem por onde começar e deixa as tarefas do ciclo paradas (ver schedulePass).
// Antecessoras de cada tarefa para este efeito: a folha tem as do `dep`; o grupo tem as filhas diretas,
// porque o envelope dele vem delas (updateParentBounds), e o `dep` do próprio grupo é ignorado, como o
// agendador já faz. Assim "X depende do grupo G e uma filha de G depende de X" também fecha ciclo, e uma
// tarefa não pode depender do grupo a que pertence. Map id -> [{ id, filho }] (`filho`: a aresta é a
// filha do grupo, não um vínculo).
export function grafoDeAntecessoras(etapas) {
  const ids = new Set(etapas.map(e => e.id));
  const g = new Map();
  etapas.forEach(e => { if (!g.has(e.id)) g.set(e.id, []); });
  etapas.forEach(e => {
    if (!e.isGroup) {
      (e.dep || []).forEach(d => {
        const pid = typeof d === 'string' ? d : d.id;
        if (ids.has(pid)) g.get(e.id).push({ id: pid, filho: false });
      });
    }
    if (e.parentId && ids.has(e.parentId)) g.get(e.parentId).push({ id: e.id, filho: true });
  });
  return g;
}

// O vínculo `predId -> succId` (succId passa a depender de predId) fecha ciclo? Devolve null se não, ou
// { tipo, caminho }: `caminho` = [succId, ..., predId], a cadeia que já existia de succId até predId (o
// vínculo novo fecha a volta). tipo: 'mutuo' (predId já depende direto de succId: "já estão vinculadas
// entre si"), 'hierarquia' (succId é filha de predId, direta ou não) ou 'ciclo' (cadeia mais longa).
// `grafo` opcional: quem confere vários vínculos em sequência mantém o próprio grafo atualizado em vez de
// reconstruí-lo a cada chamada. Autoligação não é tratada aqui (quem chama já a descarta).
export function criaCiclo(etapas, succId, predId, grafo = grafoDeAntecessoras(etapas)) {
  if (!succId || !predId || succId === predId) return null;
  const via = new Map([[predId, null]]); // id -> { de, filho }: de quem partimos para chegar nele
  const pilha = [predId];
  while (pilha.length) {
    const id = pilha.pop();
    const antecessoras = grafo.get(id) || [];
    for (let i = 0; i < antecessoras.length; i++) {
      const a = antecessoras[i];
      if (via.has(a.id)) continue;
      via.set(a.id, { de: id, filho: a.filho });
      if (a.id === succId) {
        const caminho = [succId];
        const filhos = [];
        for (let atual = via.get(succId); atual; atual = via.get(atual.de)) {
          caminho.push(atual.de);
          filhos.push(atual.filho);
        }
        const tipo = caminho.length === 2 && !filhos[0] ? 'mutuo'
          : filhos.every(Boolean) ? 'hierarquia' : 'ciclo';
        return { tipo, caminho };
      }
      pilha.push(a.id);
    }
  }
  return null;
}

// Texto do aviso (toast). Linhas citadas pelo número da calha, o mesmo que se digita em Predecessora.
export function mensagemDeCiclo(etapas, ciclo) {
  if (ciclo.tipo === 'mutuo') return 'Estas tarefas já estão vinculadas entre si.';
  if (ciclo.tipo === 'hierarquia') return 'Uma tarefa não pode ser vinculada ao grupo a que pertence.';
  const linhas = computeRowNumberMap(etapas);
  const volta = [...ciclo.caminho, ciclo.caminho[0]].map(id => linhas[id]);
  const mostradas = volta.length > 7 ? [...volta.slice(0, 3), '…', ...volta.slice(-3)] : volta;
  return `Vínculo recusado: criaria um ciclo (linhas ${mostradas.join(', ')}).`;
}

// Vários vínculos recusados de uma vez (colar, Vincular, Ctrl+F2): `recusados` = [{ succId, predId, ciclo }].
export function resumoDeCiclos(etapas, recusados) {
  if (!recusados.length) return '';
  const primeira = mensagemDeCiclo(etapas, recusados[0].ciclo);
  if (recusados.length === 1) return primeira;
  return `${recusados.length} vínculos recusados por criarem ciclo. ${primeira}`;
}

// Ids que estão num ciclo de vínculos (componente fortemente conexo com mais de um nó, ou autoligação).
// Tarjan iterativo: uma cadeia longa de tarefas não pode estourar a pilha de chamadas.
export function idsEmCiclo(etapas) {
  const g = grafoDeAntecessoras(etapas);
  const indice = new Map(), baixo = new Map(), naPilha = new Set(), pilha = [], emCiclo = new Set();
  let n = 0;
  const entrar = (id, chamadas) => {
    indice.set(id, n); baixo.set(id, n); n++;
    pilha.push(id); naPilha.add(id);
    chamadas.push({ id, i: 0 });
  };
  for (const raiz of g.keys()) {
    if (indice.has(raiz)) continue;
    const chamadas = [];
    entrar(raiz, chamadas);
    while (chamadas.length) {
      const f = chamadas[chamadas.length - 1];
      const vizinhas = g.get(f.id);
      if (f.i < vizinhas.length) {
        const w = vizinhas[f.i++].id;
        if (w === f.id) emCiclo.add(w);
        if (!indice.has(w)) entrar(w, chamadas);
        else if (naPilha.has(w)) baixo.set(f.id, Math.min(baixo.get(f.id), indice.get(w)));
        continue;
      }
      if (baixo.get(f.id) === indice.get(f.id)) {
        const componente = [];
        let w;
        do { w = pilha.pop(); naPilha.delete(w); componente.push(w); } while (w !== f.id);
        if (componente.length > 1) componente.forEach(x => emCiclo.add(x));
      }
      chamadas.pop();
      if (chamadas.length) {
        const pai = chamadas[chamadas.length - 1].id;
        baixo.set(pai, Math.min(baixo.get(pai), baixo.get(f.id)));
      }
    }
  }
  return emCiclo;
}

// Tarefas que PASSARAM a estar num ciclo entre `antes` e `depois`, na ordem de `depois`. Ciclo que já
// existia (dado antigo) não conta: editar uma tarefa qualquer não pode ser barrado por ele.
export function ciclosNovos(antes, depois) {
  const antigos = idsEmCiclo(antes);
  const agora = idsEmCiclo(depois);
  return depois.filter(e => agora.has(e.id) && !antigos.has(e.id)).map(e => e.id);
}

// Aviso para o commit que seria recusado por ciclos novos (as linhas citadas são as de `depois`).
export function mensagemDeCiclosNovos(depois, ids) {
  const linhas = computeRowNumberMap(depois);
  const nums = ids.map(id => linhas[id]);
  const mostradas = nums.length > 6 ? [...nums.slice(0, 6), '…'] : nums;
  return `Alteração desfeita: criaria um ciclo entre vínculos (linhas ${mostradas.join(', ')}).`;
}

// ID PERMANENTE de cada tarefa (id interno -> displayId): é o número da coluna "ID" (Lista, Gantt,
// Medição, Orçamento × Cronograma). Fixo desde a criação: inserir, mover ou excluir linhas não muda
// o número de nenhuma outra tarefa, e tarefa nova recebe um número novo no fim da sequência
// (nextDisplayId). Predecessora e Sucessora NÃO usam este número: seguem a calha (computeRowNumberMap).
export function computeIdMap(etapas) {
  const map = {};
  etapas.forEach(e => { map[e.id] = e.displayId ?? e.id; });
  return map;
}

// Corrige o status "fantasma": uma tarefa não pode ficar mostrando/salvando 'done'
// (Concluída) enquanto o avanço é menor que 100 — acontecia com a fatia "(executado)"
// do Reprogramar restante (nasce com avanco:100/status:'done' fixos) ou com qualquer
// edição de avanço que não re-sincronizava o status junto.
export function statusAposAvanco(status, avanco) {
  return (avanco < 100 && status === 'done') ? 'ongoing' : status;
}

// Status efetivo para EXIBIÇÃO/contagem: tarefa em 100% conta como concluída (verde),
// mesmo que o status salvo ainda seja outro. Não altera o dado persistido.
// Grupos não flipam aqui (o avanço do grupo é calculado à parte, não vive em e.avanco).
export const effStatus = (e) => {
  if (e?.isGroup) return e?.status;
  const avanco = e?.avanco ?? 0;
  return avanco >= 100 ? 'done' : statusAposAvanco(e?.status, avanco);
};

export function getVisibleEtapas(etapas) {
  const collapsed = new Set(etapas.filter(e => e.isGroup && e.collapsed).map(e => e.id));
  if (collapsed.size === 0) return etapas;
  // Mapa id -> etapa: sem isso, cada subida na cadeia de pais fazia um etapas.find()
  // (varredura linear) — com EAPs de milhares de tarefas e vários níveis de profundidade
  // isso vira O(n² × profundidade). Com o mapa, cada subida é O(1).
  const byId = new Map(etapas.map(e => [e.id, e]));
  return etapas.filter(e => {
    let cur = e;
    // `visto` evita laço infinito se algum parentId formar ciclo (BUG-001): sem ele a aba
    // congelava dentro do useMemo da lista visível.
    const visto = new Set();
    while (cur.parentId && !visto.has(cur.parentId)) {
      if (collapsed.has(cur.parentId)) return false;
      visto.add(cur.parentId);
      cur = byId.get(cur.parentId) || { parentId: null };
    }
    return true;
  });
}

// Colar uma linha recortada ATRIBUI a ela o parentId do destino. Se o destino está dentro da
// subárvore de alguma das linhas recortadas (um filho, um neto), isso faz a linha virar
// descendente de si mesma: parentId cíclico, que trava a tela e estoura a pilha nos cálculos
// (BUG-001). Devolve true quando o colar deve ser recusado. `cutIds`: ids recortados;
// `destinoId`: a linha sobre a qual se cola. O próprio destino estar no recorte não conta
// aqui (isso é no-op tratado à parte).
export function destinoNaSubarvoreDoRecorte(etapas, cutIds, destinoId) {
  const byId = new Map(etapas.map(e => [e.id, e]));
  const cortados = cutIds instanceof Set ? cutIds : new Set(cutIds);
  const visto = new Set();
  let p = byId.get(destinoId)?.parentId;
  while (p && !visto.has(p)) {
    if (cortados.has(p)) return true;
    visto.add(p);
    p = byId.get(p)?.parentId;
  }
  return false;
}

// Id interno da tarefa: 'TSK-' + número, e o número NUNCA volta a um já usado (BUG-011).
// Era max(existentes)+1: excluir a tarefa de maior número fazia a próxima nascer com o mesmo
// id e herdar vínculos de orçamento, histórico, anexos e linha de base da excluída (que vivem
// fora do cronograma, por task_id/etapa_id). Agora o número é o maior entre "existente + 1" e
// o relógio em ms: o relógio só cresce, então o id de uma tarefa excluída (criada antes) não é
// gerado de novo, e criar várias de uma vez segue distinto porque quem cria em lote devolve
// cada id à lista antes de pedir o próximo. `agora` existe para os testes.
export function nextEtapaId(etapas, agora = Date.now()) {
  const nums = etapas.map(e => parseInt(String(e.id).replace(/\D/g, '')) || 0);
  return 'TSK-' + String(Math.max(Math.max(0, ...nums) + 1, agora)).padStart(3, '0');
}

export function nextDisplayId(etapas) {
  return etapas.reduce((m, e) => Math.max(m, e.displayId || 0), 0) + 1;
}

export function emptyCustomCols(customCols) {
  return Object.fromEntries((customCols || []).map(c => [c.id, '']));
}

export function createTask(afterId, etapas, customCols) {
  const afterIdx = afterId ? etapas.findIndex(e => e.id === afterId) : etapas.length - 1;
  const idx      = Math.max(0, afterIdx);
  const after    = etapas[idx] || etapas[etapas.length - 1];
  const novo = {
    id: nextEtapaId(etapas), displayId: nextDisplayId(etapas), etapa: 'Nova tarefa',
    nivel: after ? after.nivel : 0, parentId: after ? after.parentId : null,
    isGroup: false, collapsed: false,
    inicio: projectStartOffset(etapas),
    dur: 30, avanco: 0, status: 'upcoming',
    dep: [], milestone: false, responsavel: '',
    customCols: emptyCustomCols(customCols), custo: 0,
    restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
  };
  return [...etapas.slice(0, idx + 1), novo, ...etapas.slice(idx + 1)];
}

export function createSubtask(parentId, etapas, customCols) {
  const parentIdx = etapas.findIndex(e => e.id === parentId);
  if (parentIdx < 0) return etapas;
  const parent = etapas[parentIdx];
  let insertIdx = parentIdx;
  for (let i = parentIdx + 1; i < etapas.length; i++) {
    let cur = etapas[i], isDesc = false;
    while (cur.parentId) {
      if (cur.parentId === parentId) { isDesc = true; break; }
      cur = etapas.find(x => x.id === cur.parentId) || { parentId: null };
    }
    if (isDesc) insertIdx = i; else break;
  }
  const novo = {
    id: nextEtapaId(etapas), displayId: nextDisplayId(etapas), etapa: 'Nova subtarefa',
    nivel: (parent.nivel || 0) + 1, parentId,
    isGroup: false, collapsed: false,
    inicio: projectStartOffset(etapas), dur: 30, avanco: 0, status: 'upcoming',
    dep: [], milestone: false, responsavel: '',
    customCols: emptyCustomCols(customCols), custo: 0,
    restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
  };
  return [...etapas.slice(0, insertIdx + 1), novo, ...etapas.slice(insertIdx + 1)];
}

export function createGroup(afterId, etapas, customCols) {
  const afterIdx = afterId ? etapas.findIndex(e => e.id === afterId) : etapas.length - 1;
  const idx      = Math.max(0, afterIdx);
  const after    = etapas[idx] || etapas[etapas.length - 1];
  const novo = {
    id: nextEtapaId(etapas), displayId: nextDisplayId(etapas), etapa: 'Novo grupo',
    nivel: after ? after.nivel : 0, parentId: after ? after.parentId : null,
    isGroup: true, collapsed: false,
    inicio: projectStartOffset(etapas),
    dur: 30, avanco: 0, status: 'upcoming',
    dep: [], milestone: false, responsavel: '',
    customCols: emptyCustomCols(customCols), custo: 0,
    restricaoTipo: 'asap', restricaoData: '', fator_peso: 1, modo: 'auto',
  };
  return [...etapas.slice(0, idx + 1), novo, ...etapas.slice(idx + 1)];
}

export function deleteTask(id, etapas) {
  const toRemove = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    etapas.forEach(e => {
      if (!toRemove.has(e.id) && e.parentId && toRemove.has(e.parentId)) {
        toRemove.add(e.id); changed = true;
      }
    });
  }
  // Pais diretos que perdem filho nesta exclusão. Se ficarem sem nenhum, deixam de ser grupo: isGroup só era
  // recalculado em Recuar/Avançar (recomputeHierarchy), então o pai seguia como linha-resumo sem filhos (seta,
  // negrito, duração de resumo) e não havia como devolvê-lo a tarefa comum. Só quem perdeu filho AGORA é
  // tocado: o "Novo grupo" (createGroup) nasce vazio de propósito, para a pessoa recuar tarefas para dentro dele.
  const perdeuFilho = new Set();
  etapas.forEach(e => {
    if (toRemove.has(e.id) && e.parentId && !toRemove.has(e.parentId)) perdeuFilho.add(e.parentId);
  });
  const restantes = etapas.filter(e => !toRemove.has(e.id));
  const temFilho = new Set(restantes.filter(e => e.parentId).map(e => e.parentId));
  return restantes.map(e => {
    const dep = (e.dep || []).filter(d => !toRemove.has(typeof d === 'string' ? d : d.id));
    // collapsed volta a falso: se ela receber subtarefa de novo, a nova não pode nascer escondida.
    if (e.isGroup && perdeuFilho.has(e.id) && !temFilho.has(e.id)) return { ...e, dep, isGroup: false, collapsed: false };
    return { ...e, dep };
  });
}

// Devolve a tarefa comum um grupo que está sem nenhum filho (menu de contexto da Lista). Cura os grupos que ficaram
// vazios antes de deleteTask passar a revertê-los, e o "Novo grupo" que a pessoa desistiu de preencher. Só vale para
// grupo sem filhos: com filhos o grupo é de verdade (Recuar/Avançar cuidam dele), e qualquer outro id devolve o
// mesmo array, para quem chama saber que nada mudou. Mantém o resto da tarefa (nome, datas, peso, vínculos).
export function converterGrupoEmTarefa(id, etapas) {
  const alvo = etapas.find(e => e.id === id);
  if (!alvo || !alvo.isGroup || etapas.some(e => e.parentId === id)) return etapas;
  return etapas.map(e => (e.id === id ? { ...e, isGroup: false, collapsed: false } : e));
}

// Propaga delta de arrastar para todas as tarefas sucessoras (BFS)
// endDeltaMap: { [id]: deltaDias } — quanto o FIM de cada barra moveu
// startDeltaMap: { [id]: deltaDias } — quanto o INÍCIO de cada barra moveu
// Para TI/TT: propaga end_delta; para II/IT: propaga start_delta
export function propagateDrag(etapas, endDeltaMap, startDeltaMap = {}) {
  const succs = computeSuccessors(etapas);
  const queue = [...Object.keys(endDeltaMap), ...Object.keys(startDeltaMap)];
  const visited = new Set(queue);
  const deltasBySucc = {};

  const getDepsOf = (id) => {
    const e = etapas.find(et => et.id === id);
    return (e?.dep || []).map(d => typeof d === 'string' ? { id: d, tipo: 'TI' } : d);
  };

  while (queue.length) {
    const id = queue.shift();
    for (const sid of (succs[id] || [])) {
      if (visited.has(sid)) continue;
      // Sucessora manual (Modo da Tarefa) ou 100% concluída: datas travadas — não é
      // empurrada nem propaga adiante. Volta a mover se o % concluída voltar pra 0.
      const sucEtapa = etapas.find(x => x.id === sid);
      if (sucEtapa?.modo === 'manual' || (sucEtapa?.avanco ?? 0) >= 100) { visited.add(sid); continue; }
      // Verifica o tipo da dependência que liga sid ao predecessor id
      const deps = getDepsOf(sid);
      const depOnId = deps.find(d => d.id === id);
      const tipo = depOnId?.tipo || 'TI';
      // TI/TT: propaga delta do fim do predecessor
      // II/IT: propaga delta do início do predecessor
      const idDelta = endDeltaMap[id] ?? deltasBySucc[id] ?? 0;
      const delta = (tipo === 'II' || tipo === 'IT')
        ? (startDeltaMap[id] ?? idDelta)
        : idDelta;
      if (delta !== 0) {
        deltasBySucc[sid] = delta;
        visited.add(sid);
        queue.push(sid);
      }
    }
  }

  if (!Object.keys(deltasBySucc).length) return etapas;
  return etapas.map(e =>
    deltasBySucc[e.id] !== undefined
      ? { ...e, inicio: Math.max(0, e.inicio + deltasBySucc[e.id]) }
      : e
  );
}

// Uma passada de agendamento por dependências (usada por autoScheduleFromDeps, que
// roda isto duas vezes intercalado com updateParentBounds — ver comentário lá).
function schedulePass(etapas) {
  const map = {};
  etapas.forEach(e => { map[e.id] = e; });

  // Grau de entrada e lista de sucessoras para ordenação topológica
  const inDeg = {};
  const succsOf = {};
  etapas.forEach(e => {
    inDeg[e.id] = inDeg[e.id] || 0;
    (e.dep || []).forEach(d => {
      const pid = typeof d === 'string' ? d : d.id;
      if (!map[pid]) return;
      inDeg[e.id]++;
      succsOf[pid] = succsOf[pid] || [];
      if (!succsOf[pid].includes(e.id)) succsOf[pid].push(e.id);
    });
  });

  // Kahn's algorithm — garante que predecessores são processados antes das sucessoras
  const queue = etapas.filter(e => !inDeg[e.id]).map(e => e.id);
  const order = [];
  const seen  = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id); order.push(id);
    (succsOf[id] || []).forEach(sid => {
      inDeg[sid]--;
      if (inDeg[sid] <= 0 && !seen.has(sid)) queue.push(sid);
    });
  }
  etapas.forEach(e => { if (!seen.has(e.id)) order.push(e.id); }); // ciclos → sem mover

  // Propaga datas — só move para frente
  const upd = {};
  etapas.forEach(e => { upd[e.id] = { ...e }; });

  order.forEach(id => {
    const e = upd[id];
    // Tarefa manual (Modo da Tarefa) ou 100% concluída: datas fixas — não é reagendada
    // nem pela própria duração, nem por predecessora que mudou de data. Volta a ser
    // reagendada se o % concluída voltar pra 0 (edição manual do AVANÇO, ex.). Ainda
    // serve de predecessora pelas próprias datas (permanece em `upd`).
    if (!e || e.isGroup || e.modo === 'manual' || (e.avanco ?? 0) >= 100) return;

    const tipo   = e.restricaoTipo;
    const isAsap = !tipo || tipo === 'asap';
    const deps   = e.dep || [];

    // Sem dependências e sem restrição com data: nada a mover. A tarefa livre fica onde está (as
    // datas digitadas à mão não podem ser reescritas a cada reagendamento, que também roda ao abrir
    // o cronograma). Quando ela PERDE a última predecessora, a volta ao início do projeto é feita
    // no momento da edição, por voltarAoInicioDoProjeto (chamada no commit da tela).
    if (!deps.length && (isAsap || !e.restricaoData)) return;

    let minStart = 0;

    deps.forEach(d => {
      const pid  = typeof d === 'string' ? d : d.id;
      const dt   = typeof d === 'string' ? 'TI' : (d.tipo || 'TI');
      const lag  = typeof d === 'string' ? 0    : (d.lag  || 0);
      const pred = upd[pid];
      if (!pred) return;
      let req;
      const predFim = taskEnd(pred); // término do predecessor em dias úteis (folha) / envelope (grupo)
      // TT/IT agendam por TÉRMINO: o início que faz a tarefa terminar no alvo é o
      // reverso em DIAS ÚTEIS (workStart), não `alvo - dur` em dias corridos.
      if      (dt === 'TI') req = predFim + lag;
      else if (dt === 'TT') req = workStart(predFim + lag, e.dur);
      else if (dt === 'II') req = pred.inicio + lag;
      else if (dt === 'IT') req = workStart(pred.inicio + lag, e.dur);
      else                  req = predFim + lag;
      if (req > minStart) minStart = req;
    });

    // Aplica restrições hard — forçam data mínima ou exata de início/fim
    // snlt e fnlt são soft (só avisam via verificarRestricoes, não forçam movimento)
    if (tipo && e.restricaoData) {
      const cd = dateToOffset(e.restricaoData);
      // mfo/fnet miram um TÉRMINO (cd): o início é o reverso em dias úteis (workStart).
      // cd é a data digitada (dia INCLUSIVO); workStart espera o offset EXCLUSIVO (dia
      // seguinte) — daí o +1 só nesses dois ramos. snet/mso são restrições de INÍCIO,
      // cd já está na convenção certa pra elas, sem ajuste.
      if (tipo === 'snet') minStart = Math.max(minStart, cd);
      if (tipo === 'mso')  minStart = cd;
      if (tipo === 'mfo')  minStart = workStart(cd + 1, e.dur);
      if (tipo === 'fnet') minStart = Math.max(minStart, workStart(cd + 1, e.dur));
    }

    const novoInicio = Math.max(0, minStart);
    if (novoInicio !== e.inicio) {
      upd[id] = { ...e, inicio: novoInicio };
    }
  });

  return etapas.map(e => upd[e.id] || e);
}

// Agenda tarefas automaticamente com base nas dependências (tipo MS Project)
// Só empurra para frente; respeita restrições fixas (mso, mfo, snet, snlt, fnet, fnlt)
//
// `dep`/sucessora de uma tarefa que virou GRUPO (ex.: depois de "Reprogramar Restante")
// continua apontando pro ID do grupo, mas o laço de agendamento pula grupos de propósito
// (nunca reagenda um pelo próprio dep/restrição — ver schedulePass). O envelope do grupo só
// vem de `updateParentBounds`, a partir dos filhos. Isso cria uma ordem de duas etapas: se
// uma folha (ex.: "restante") muda de posição NESTA MESMA chamada (por causa de uma
// restrição só agora editada), uma sucessora do GRUPO precisa que o envelope já esteja
// atualizado antes dela ser processada — o que só acontece se `updateParentBounds` rodar
// DEPOIS da folha se mover e ANTES da sucessora ser calculada. Uma passada só não garante
// essa ordem (grupo e sucessora não têm uma aresta de dependência entre si), por isso duas
// passadas completas, com updateParentBounds intercalado: a 1ª agenda as folhas (inclusive
// a que acabou de ganhar/mudar uma restrição), a 2ª agenda as sucessoras do grupo já com o
// envelope correto.
export function autoScheduleFromDeps(etapas) {
  let out = updateParentBounds(etapas);
  out = schedulePass(out);
  out = updateParentBounds(out);
  out = schedulePass(out);
  return updateParentBounds(out);
}

// Tarefa LIVRE: folha em modo automático, abaixo de 100%, sem predecessora e sem restrição de data.
// No Project ela começa sempre no início do projeto (como as tarefas novas — ver projectStartOffset).
// SNET/MSO/MFO/FNET o agendador já ancora na data da restrição; SNLT/FNLT também contam como
// restrição aqui, para o agendador não as mandar para a data 0. Manual e concluída têm data fixa.
export function ehTarefaLivre(e) {
  if (!e || e.isGroup || e.modo === 'manual' || (e.avanco ?? 0) >= 100) return false;
  if ((e.dep || []).length) return false;
  return !(e.restricaoTipo && e.restricaoTipo !== 'asap' && e.restricaoData);
}

// Tarefa que ACABA DE FICAR livre volta ao início do projeto (estilo MS Project: sem predecessora e
// sem restrição, começa no início do projeto). Sem isto ela ficava na data que a ligação lhe tinha dado,
// porque o agendador não recalcula tarefa livre (ver schedulePass). É uma regra do MOMENTO da edição,
// não do agendador: 45 folhas da ÍON não têm predecessora e têm datas digitadas à mão, o agendador roda
// até ao abrir o cronograma e esse resultado não é gravado (os outros módulos leem o banco cru). As
// tarefas que já eram livres e fora do início ficam como estão e aparecem em tarefasLivresForaDoInicio,
// para a pessoa decidir.
// `antes` é o estado anterior à edição e `depois` o novo. Move a tarefa que, em `depois`, é livre e
// começa depois do início do projeto, e que em `antes` NÃO era livre (ou não existia). Isso cobre:
//  - perder a última predecessora, inclusive porque a predecessora foi excluída;
//  - ser reaberta de 100% (enquanto concluída a data ficou congelada);
//  - ter a restrição de data apagada, ou voltar de manual para automático;
//  - nascer com data herdada (copiar e colar linha, Importar EAP).
// Sem `antes` (primeira gravação) não há o que comparar: devolve `depois`.
// Devolve o MESMO array quando nada muda; senão as tarefas reagendadas (sucessoras acompanham).
export function voltarAoInicioDoProjeto(antes, depois) {
  if (!antes || !antes.length) return depois;
  const antesPorId = new Map(antes.map(e => [e.id, e]));
  const inicioProjeto = projectStartOffset(depois);
  let mudou = false;
  const ajustadas = depois.map(e => {
    if (!ehTarefaLivre(e) || !(e.inicio > inicioProjeto)) return e;
    if (ehTarefaLivre(antesPorId.get(e.id))) return e; // já era livre: data digitada à mão de antes da regra
    mudou = true;
    return { ...e, inicio: inicioProjeto };
  });
  return mudou ? autoScheduleFromDeps(ajustadas) : depois;
}

// Tarefas livres fora do início do projeto: as que ficaram com data própria sem restrição (digitada à
// mão antes desta regra, colada, importada). A Lista oferece levá-las ao início ou manter a data.
export function tarefasLivresForaDoInicio(etapas) {
  const inicioProjeto = projectStartOffset(etapas);
  return etapas.filter(e => ehTarefaLivre(e) && e.inicio > inicioProjeto);
}

// Quem pode ter a data de início fixada pelo usuário (digitada, arrastada no Gantt): folha automática,
// abaixo de 100%, sem predecessora, e sem restrição ou só com "não iniciar antes de".
function aceitaInicioFixado(e) {
  if (e.isGroup || e.modo === 'manual' || (e.avanco ?? 0) >= 100) return false;
  if ((e.dep || []).length) return false;
  const tipo = e.restricaoTipo;
  return !tipo || tipo === 'asap' || tipo === 'snet' || !e.restricaoData;
}

// Data de início digitada ou arrastada pelo usuário numa tarefa sem predecessora: vira a restrição "não
// iniciar antes de" (SNET) naquela data, como no Project. Sem ela a tarefa livre voltaria ao início do
// projeto na próxima edição. Com predecessora a data continua sendo calculada pela ligação (só grava
// `inicio`, como antes); restrição de outro tipo e tarefa manual também ficam como estão. Data no início
// do projeto (ou antes) é o padrão da tarefa livre: não cria restrição e limpa um SNET que existia.
export function comInicioFixado(e, inicio, inicioProjeto) {
  const novo = { ...e, inicio };
  if (!Number.isFinite(inicioProjeto) || !aceitaInicioFixado(e)) return novo;
  if (inicio > inicioProjeto) return { ...novo, restricaoTipo: 'snet', restricaoData: offsetToISO(inicio) };
  if (e.restricaoTipo === 'snet') return { ...novo, restricaoTipo: 'asap', restricaoData: '' };
  return novo;
}

// Recalcula inicio/dur dos grupos com base nos filhos diretos (de baixo para cima)
export function updateParentBounds(etapas) {
  let result = etapas.map(e => ({ ...e }));
  const groups = result.filter(e => e.isGroup).reverse();
  for (const g of groups) {
    const children = result.filter(c => c.parentId === g.id);
    if (!children.length) continue;
    const inicio = Math.min(...children.map(c => c.inicio));
    const fim    = Math.max(...children.map(c => taskEnd(c)));
    result = result.map(e => e.id === g.id ? { ...e, inicio, dur: Math.max(1, fim - inicio) } : e);
  }
  return result;
}

// Reprograma o restante de uma tarefa parcialmente executada: a fatia já feita
// (avanco%) vira uma tarefa fechada (100%) onde a tarefa já estava; o que falta
// vira uma tarefa nova começando no dia 1 do mês seguinte a hoje, com a restrição "não iniciar
// antes de" (snet) nessa data. Não pode ser "deve iniciar em" (mso): esse tipo ignora as
// predecessoras, e dois restantes encadeados (o da 7ª depende do da 6ª) ficavam os dois cravados
// no mesmo dia 1º, com conflito de precedência que o motor não conseguia desfazer. Com snet o
// restante ainda nunca começa antes do dia 1º, mas espera as predecessoras quando elas terminam
// depois. A tarefa original vira um grupo e as sucessoras que apontavam pro id dela passam a
// apontar pras duas folhas novas (ver religarSucessoras); nenhuma outra tarefa muda de lugar,
// de número (ID permanente) ou de dependência.
// Religa as sucessoras da tarefa que acabou de virar grupo: cada dependência que apontava pro
// id original passa a apontar pras duas folhas novas, mantendo tipo e lag. Sem isso a sucessora
// ficava presa ao grupo: arrastar o "restante" no Gantt não a movia, as folhas novas ficavam sem
// Sucessora e o caminho crítico parava no grupo.
//  - TI e TT: nas DUAS folhas. O fim do restante domina, então as datas não mudam.
//  - II e IT: também nas DUAS folhas (decisão de 17/11/2026; antes iam só no "executado", desde
//    20/10). A tarefa não foi concluída, o restante faz parte dela, então quem dependia do início
//    dela passa a esperar o início do restante (1º do mês seguinte). Efeito conhecido e desejado:
//    a sucessora anda cerca de 1 mês, e a Sucessora do restante também aparece na Lista.
// Só mexe em quem dependia de `originalId`; as outras predecessoras da sucessora ficam intactas.
//  - Sucessora JÁ CONCLUÍDA (100%, data congelada, ex.: o "(executado)" de outra tarefa dividida antes):
//    liga só ao "(executado)". Ela não pode esperar o restante, que é trabalho futuro: o agendador não
//    move tarefa concluída, então o vínculo com o restante acusaria um conflito sem saída.
function religarSucessoras(etapas, originalId, fechadoId, restanteId) {
  const aponta = (d) => (typeof d === 'string' ? d : d.id) === originalId;
  return etapas.map(e => {
    if (e.id === originalId || e.id === fechadoId || e.id === restanteId) return e;
    if (!(e.dep || []).some(aponta)) return e;
    const dep = [];
    const tem = (id, tipo) => dep.some(x => x.id === id && (x.tipo || 'TI') === tipo);
    const destinos = (e.avanco ?? 0) >= 100 ? [fechadoId] : [fechadoId, restanteId];
    (e.dep || []).forEach(d => {
      if (!aponta(d)) { dep.push(d); return; }
      const base = typeof d === 'string' ? { id: d, tipo: 'TI', lag: 0 } : d;
      const tipo = base.tipo || 'TI';
      destinos.forEach(id => { if (!tem(id, tipo)) dep.push({ ...base, id }); });
    });
    return { ...e, dep };
  });
}

export function reprogramarRestante(etapaId, etapas) {
  const idx = etapas.findIndex(e => e.id === etapaId);
  if (idx < 0) return etapas;
  const target = etapas[idx];
  if (target.isGroup) return etapas;
  const perc = Math.round(target.avanco || 0);
  if (perc < 1 || perc > 99) return etapas;

  const fechadoId   = nextEtapaId(etapas);
  const fechadoDisp = nextDisplayId(etapas);
  const base2       = [...etapas, { id: fechadoId, displayId: fechadoDisp }];
  const restanteId   = nextEtapaId(base2);
  const restanteDisp = nextDisplayId(base2);

  // O mês do "restante" vem do início ORIGINAL da tarefa, não de quanto foi executado —
  // calcular a partir do fim do pedaço executado (offset exclusivo) fazia o mês mudar
  // dependendo do %, e travava especificamente quando o último dia trabalhado caía no
  // fim do mês (esse offset virava dia 1, e nextMonthStartOffset somava mais um mês em
  // cima, pulando pra 2 meses à frente do que devia).
  const proxMes    = nextMonthStartOffset(target.inicio);
  const proxMesISO = offsetToISO(proxMes);

  const dur            = target.dur || 1;
  const custo          = target.custo || 0;
  const custoRealizado = target.custoRealizado || 0;
  // O executado é o que foi feito no mês em que a tarefa começou: não pode passar para o mês
  // seguinte. A duração proporcional ao % passava (ex.: 35% de 10 dias = 4 dias úteis a partir de
  // um sábado 26/09 terminava em 01/10): parte do valor do executado caía em outubro, a Medição de
  // setembro mostrava menos que os 35% medidos, e ele se sobrepunha ao "restante", que começa no
  // dia 1º. Limita aos dias úteis até o fim do mês; o que sobra fica com o restante.
  const fechadoDur    = Math.max(1, Math.min(Math.round(dur * perc / 100), workDur(target.inicio, proxMes)));
  const restanteDur   = Math.max(1, dur - fechadoDur);
  // Valores em centavos (antes arredondava para o real inteiro: 35% de 222.018,56 virava 77.706,00
  // em vez de 77.706,50). O restante é a diferença, então a soma continua igual ao original.
  const centavos = (v) => Math.round(v * 100) / 100;
  const fechadoCusto  = centavos(custo * perc / 100);
  const restanteCusto = Math.max(0, centavos(custo - fechadoCusto));
  const fechadoCustoRealizado  = centavos(custoRealizado * perc / 100);
  const restanteCustoRealizado = Math.max(0, centavos(custoRealizado - fechadoCustoRealizado));
  const cloneDep   = () => (target.dep || []).map(d => ({ ...d }));

  const fechado = {
    ...target,
    id: fechadoId, displayId: fechadoDisp,
    etapa: `${target.etapa} (executado)`,
    parentId: target.id, nivel: (target.nivel || 0) + 1,
    isGroup: false,
    inicio: target.inicio, dur: fechadoDur,
    avanco: 100, status: 'done',
    dep: cloneDep(),
    custo: fechadoCusto, custoRealizado: fechadoCustoRealizado,
    fator_peso: perc, valorVinculadoFixo: null,
    modo: target.modo,
    customCols: { ...(target.customCols || {}) },
  };

  const restante = {
    ...target,
    id: restanteId, displayId: restanteDisp,
    etapa: `${target.etapa} (restante)`,
    parentId: target.id, nivel: (target.nivel || 0) + 1,
    isGroup: false,
    inicio: proxMes, dur: restanteDur,
    avanco: 0, status: 'upcoming',
    dep: cloneDep(),
    restricaoTipo: 'snet', restricaoData: proxMesISO,
    custo: restanteCusto, custoRealizado: restanteCustoRealizado,
    fator_peso: Math.max(0, 100 - perc), valorVinculadoFixo: null,
    modo: 'auto',
    customCols: { ...(target.customCols || {}) },
  };

  // target.isGroup é sempre false aqui (guarda na linha 441) — dep próprio zera de vez; o
  // predecessor real da tarefa original já foi clonado pro "restante" acima (cloneDep()),
  // que continua o trabalho pendente.
  const grupo = { ...target, isGroup: true, collapsed: false, dep: [] };
  const spliced = religarSucessoras(
    [...etapas.slice(0, idx), grupo, fechado, restante, ...etapas.slice(idx + 1)],
    target.id, fechado.id, restante.id,
  );

  let novas = recomputeHierarchy(spliced);
  novas = updateParentBounds(novas);
  novas = autoScheduleFromDeps(novas);
  novas = updateParentBounds(novas);
  return novas;
}

// Converte dep[] para string exibível usando o NÚMERO DA LINHA (calha) de cada predecessora (ver
// computeRowNumberMap): "1; 2TT+3d". `idMap` (aqui, o mapa de linhas) é opcional; se não vier,
// calcula na hora (chamadas fora do caminho quente da grade não precisam pré-calcular).
export function formatDepList(dep, etapas, idMap) {
  const map = idMap || (etapas ? computeRowNumberMap(etapas) : {});
  return (dep || []).map(d => {
    if (typeof d === 'string') return map[d] ?? d;
    const disp = map[d.id] ?? d.id;
    const t = (d.tipo && d.tipo !== 'TI') ? d.tipo : '';
    const l = d.lag ? ((d.lag > 0 ? '+' : '') + d.lag + 'd') : '';
    return disp + t + l;
  }).join('; ');
}

// Converte string "1; 2TT+3d" para dep[] resolvendo pelo NÚMERO DA LINHA (a calha cinza, ver
// computeRowNumberMap): "3" é a tarefa que está na 3ª linha da lista COMPLETA, mesmo escondida por
// grupo recolhido ou filtro. Passe SEMPRE todas as etapas, na ordem, não a lista visível.
// Aceita separador ';' ou ',' e lag no formato "+3d" ou "+3 dias" (colado do Project).
export function parseDep(raw, etapas) {
  return String(raw).split(/[;,]/).map(s => s.trim()).filter(Boolean).map(token => {
    const norm = token.replace(/\s+/g, '').replace(/dias?$/i, 'd');
    const m = norm.match(/^(\d+)(TI|TT|II|IT)?([+-]\d+d?)?$/i);
    if (!m) return null;
    const tipo = (m[2] || 'TI').toUpperCase();
    const lag  = m[3] ? parseInt(m[3]) : 0;
    const found = etapas[parseInt(m[1], 10) - 1];
    if (!found) return null;
    return { id: found.id, tipo, lag };
  }).filter(Boolean);
}

// ─── Atualização de campo (Lista e Formulário de Tarefa) ─────────────────────
// Campos que exigem reprogramação (recalcular datas via dependências)
export const RESCHEDULE_FIELDS = ['dep', 'inicio', 'fim', 'duracaoDias', 'restricao', 'restricaoTipo', 'restricaoData', 'modo', 'avanco'];

// Os vínculos que applyFieldToEtapa('dep') descarta por ciclo, para a tela avisar:
// [{ succId, predId, ciclo }]. Mesma regra: só os novos, nunca os que a tarefa já tinha.
export function depsRecusadosPorCiclo(etapas, taskId, rawValue) {
  const e = etapas.find(x => x.id === taskId);
  if (!e || e.isGroup) return [];
  const atuais = new Set((e.dep || []).map(d => (typeof d === 'string' ? d : d.id)));
  const grafo = grafoDeAntecessoras(etapas);
  return parseDep(rawValue, etapas)
    .filter(d => d.id !== e.id && !atuais.has(d.id))
    .map(d => ({ succId: e.id, predId: d.id, ciclo: criaCiclo(etapas, e.id, d.id, grafo) }))
    .filter(r => r.ciclo);
}

// Aplica um único campo a uma etapa (conversões de valor). Reutilizado pela Lista
// (célula editável, colar em bloco) e pelo Formulário de Tarefa do Gantt.
// NÃO trata 'id' (caso especial de renomeação, tratado no chamador).
// `resolveList` (opcional) é IGNORADO: o número digitado em 'dep' é a linha da lista COMPLETA e sempre
// se resolve contra TODAS as `etapas`, para uma predecessora escondida por grupo recolhido ou filtro
// continuar digitável. O parâmetro ficou só para não quebrar quem ainda o passa (a Lista passava a
// lista visível, e foi assim que a predecessora escondida sumia ao salvar).
export function applyFieldToEtapa(e, field, rawValue, etapas, resolveList) {
  // parseAnyDateToISO aceita tanto ISO (edição/colar interno) quanto DD/MM/AAAA (colar de
  // fora, ex.: Excel) — sem reconhecer o formato, retorna '' e a tarefa não é alterada
  // (evita corromper a data existente com um colar que não é uma data válida).
  // Tarefa sem predecessora: a data digitada vira "não iniciar antes de" (ver comInicioFixado).
  if (field === 'inicio')      { const iso = parseAnyDateToISO(rawValue); return iso ? comInicioFixado(e, Math.round(dateToOffset(iso)), etapas?.length ? projectStartOffset(etapas) : NaN) : e; }
  // +1: a data digitada é o último dia INCLUSIVO de trabalho, mas workDur espera o
  // offset EXCLUSIVO (dia seguinte) — ver taskEndDisplay em cronogramaDateUtils.js.
  if (field === 'fim') {
    const iso = parseAnyDateToISO(rawValue);
    if (!iso) return e;
    const offset = Math.round(dateToOffset(iso)) + 1;
    return { ...e, dur: workDur(e.inicio, offset) };
  }
  if (field === 'duracaoDias') { return { ...e, dur: Math.max(1, parseInt(rawValue) || 1) }; }
  if (field === 'avanco') {
    const avanco = Math.min(100, Math.max(0, parseInt(rawValue) || 0));
    return { ...e, avanco, status: statusAposAvanco(e.status, avanco) };
  }
  // .filter(d => d.id !== e.id): nunca deixa a tarefa virar predecessora dela mesma (digitar
  // o próprio número na coluna Predecessora) — mesma guarda que applySuccEdits já tem pro
  // lado da Sucessora.
  // Tarefa-resumo: dep próprio nunca é usado pra agendar (autoScheduleFromDeps pula grupo
  // de propósito) — no-op aqui fecha o caminho de Delete/colar em bloco (ListaInterativa.jsx,
  // applyBlockEdits/pasteExternalText), que sem isso ainda conseguia escrever na célula em
  // branco de Predecessora de um grupo mesmo com duplo-clique/F2 já bloqueados pra ela.
  // Vínculo NOVO que fecha ciclo (A depende de B e B de A, ou por cadeia) é descartado, como no Project.
  // Os que a tarefa já tinha ficam: dado antigo em ciclo não some só porque a célula foi regravada.
  // Quem precisa avisar a pessoa usa depsRecusadosPorCiclo.
  if (field === 'dep') {
    if (e.isGroup) return e;
    const atuais = new Set((e.dep || []).map(d => (typeof d === 'string' ? d : d.id)));
    return { ...e, dep: parseDep(rawValue, etapas).filter(d => d.id !== e.id && (atuais.has(d.id) || !criaCiclo(etapas, e.id, d.id))) };
  }
  if (field === 'restricao') {
    // Campo virtual da coluna simplificada (estilo Project): só uma data, sem tipo à escolha.
    // Preenchida = "não iniciar antes de" (snet); vazia = sem restrição (asap).
    const v = (rawValue || '').trim();
    if (!v) return { ...e, restricaoTipo: 'asap', restricaoData: '' };
    const iso = parseAnyDateToISO(v);
    return iso ? { ...e, restricaoTipo: 'snet', restricaoData: iso } : e;
  }
  if (field === 'restricaoTipo') { return { ...e, restricaoTipo: rawValue }; }
  if (field === 'restricaoData') { const iso = parseAnyDateToISO(rawValue); return iso ? { ...e, restricaoData: iso } : e; }
  if (field === 'custo' || field === 'custoRealizado') { return { ...e, [field]: parseBRL(rawValue) }; }
  if (field === 'fator_peso')  {
    if ((e.avanco ?? 0) >= 100) return e; // tarefa concluída: peso travado, não altera
    if (e.peso_travado) return e;         // cadeado do Distribuir pesos (Orçamento × Cronograma)
    // Aceita a vírgula decimal brasileira ("28,32", "1.234,5": colar do Excel em português) e o ponto do input
    // numérico ("28.32"). O ponto só vira milhar quando há vírgula: "1.234" segue sendo 1,234, como o input sempre
    // gravou. Sem isso "28,32" virava 28 (parseFloat para na vírgula) e o colar do Excel perdia os decimais.
    const txt = String(rawValue ?? '').trim();
    const v = parseFloat(txt.includes(',') ? txt.replace(/\./g, '').replace(',', '.') : txt);
    return { ...e, fator_peso: isNaN(v) ? 1 : Math.max(0, v) };
  }
  if (field.startsWith('cc_')) { return { ...e, customCols: { ...(e.customCols || {}), [field]: rawValue } }; }
  return { ...e, [field]: rawValue };
}

// Só reprogramar quando o valor de fato mudou — decidir por NOME de campo (estar em
// RESCHEDULE_FIELDS) disparava autoScheduleFromDeps sobre o cronograma INTEIRO mesmo
// colando/editando um valor idêntico ao que já estava lá (ex.: mesma duração), uma
// reprogramação à toa que podia mover datas de tarefas dependentes sem edição real.
export function etapaMudouParaAgendamento(antes, depois) {
  return antes.dur !== depois.dur
    || antes.inicio !== depois.inicio
    || antes.modo !== depois.modo
    || antes.restricaoTipo !== depois.restricaoTipo
    || antes.restricaoData !== depois.restricaoData
    // Cruzar o limiar de 100% (não o valor bruto do avanço): é o único jeito de avanço
    // mudar se a tarefa participa do agendamento (schedulePass/propagateDrag travam em
    // avanco>=100). Subir de 40% pra 60%, por exemplo, não reagenda nada — correto, nada
    // muda pra ela nem pras que dependem dela.
    || ((antes.avanco ?? 0) >= 100) !== ((depois.avanco ?? 0) >= 100)
    || JSON.stringify(antes.dep || []) !== JSON.stringify(depois.dep || []);
}

// Aplica um campo e já decide se reprograma — usado diretamente pelo Formulário de
// Tarefa; a Lista usa applyFieldToEtapa por célula/lote e decide o reagendamento ela
// mesma (autoScheduleFromDeps sobre o array inteiro).
export function commitFieldChange(etapas, id, field, rawValue, resolveList) {
  let mudou = false;
  const novas = etapas.map(e => {
    if (e.id !== id) return e;
    const ne = applyFieldToEtapa(e, field, rawValue, etapas, resolveList);
    if (RESCHEDULE_FIELDS.includes(field) && etapaMudouParaAgendamento(e, ne)) mudou = true;
    return ne;
  });
  return mudou ? autoScheduleFromDeps(novas) : novas;
}

// ─── Utilitários de formatação ───────────────────────────────────────────────
export const formatBRL = v =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(v || 0);

export const formatBRL2 = v =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v || 0);

// ─── Uso da Tarefa — funções de distribuição mensal ──────────────────────────

// Fim (EXCLUSIVO) da janela de rateio mensal: o término REAL da tarefa, em dias úteis.
//
// Antes as três funções abaixo usavam `inicio + max(dur, 1)`, tratando `dur` como dias
// corridos — mas `dur` é dias ÚTEIS (workEnd). A janela fechava antes do término exibido,
// então as fatias dos últimos meses da tarefa não existiam e ela desaparecia da Medição
// desses meses (uma tarefa 27/10 → 13/01 não aparecia em Janeiro). O custo total sempre
// foi preservado; o que estava errado era a distribuição no tempo.
//
// workEnd é exclusivo, igual a inicio+dur, então a troca preserva a convenção. O mínimo
// de 1 dia mantém os marcos (dur = 0) com fatia, como o max(dur, 1) fazia.
const distEndOffset = (e) => Math.max(taskEnd(e), e.inicio + 1);

// Retorna array de meses cobertos por qualquer tarefa: [{ key:"YYYY-MM", label:"Abr/26" }, ...]
export function getMonthRange(etapas) {
  const set = new Set();
  etapas.forEach(e => {
    const s = offsetToDate(e.inicio);
    const f = offsetToDate(distEndOffset(e));
    let cur = new Date(s.getFullYear(), s.getMonth(), 1);
    // f é o fim EXCLUSIVO (dia seguinte ao último dia trabalhado, ver distEndOffset acima):
    // `cur < f`, não `<=` — senão, toda vez que o último dia de trabalho cai no fim de um
    // mês (fim exclusivo vira o dia 1 do mês seguinte), essa comparação inclusiva soma mais
    // um mês vazio no fim da lista (computeMonthlyDist usa a mesma fronteira exclusiva:
    // `days > 0` com `mEnd = min(...)`, então esse mês fantasma nunca teria custo real).
    while (cur < f) {
      set.add(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`);
      cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    }
  });
  const MES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  return [...set].sort().map(key => {
    const [y, m] = key.split('-');
    return { key, label: `${MES[+m - 1]}/${String(y).slice(2)}` };
  });
}

// Mês "atual" pra pré-selecionar/sugerir entre os meses que a obra REALMENTE tem
// (`months`, de getMonthRange acima): o mês real de hoje, se ele cair dentro do
// cronograma, senão o último mês do cronograma — nunca sugere um mês que a obra
// nem chegou a ter (obra já terminada, ou que só começa no futuro). Usado pela
// Medição Mensal (qual mês abre por padrão) e por "Salvar Reprogramação" (nome
// sugerido), pra as duas telas concordarem sobre o que é "agora" na obra.
export function mesAtualOuUltimo(months) {
  const hoje = new Date();
  const atual = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
  if (months.some(m => m.key === atual)) return atual;
  return months[months.length - 1]?.key || atual;
}

// Meses ("AAAA-MM") que já têm uma reprogramação salva: pelo `mesRef` gravado nela, ou
// (reprogramações antigas, salvas antes desse campo existir) pela data de criação —
// aproximação já usada em "Salvar Reprogramação" pra achar os meses pendentes. Um lugar
// só, reaproveitado ali e por qualquer regra que precise saber "esse mês já foi
// reprogramado?" (ex.: bloquear abrir a Medição Mensal sem isso).
export function mesesComReprogramacao(reprogramacoes) {
  return new Set(reprogramacoes.map(r => r.mesRef || (r.criadaEm || '').slice(0, 7)));
}

// Distribui o custo de cada tarefa folha proporcionalmente pelos dias em cada mês.
// weightOverride: { [etapaId]: valor } — quando há vínculos, substitui e.custo (peso do orçamento).
export function computeMonthlyDist(etapas, weightOverride = null) {
  const result = {};
  etapas.forEach(e => {
    if (e.isGroup) return;
    const custo = weightOverride ? (weightOverride[e.id] ?? 0) : (e.custo || 0);
    const s = offsetToDate(e.inicio);
    const f = offsetToDate(distEndOffset(e));
    const totalDays = Math.max(1, (f - s) / 86400000);
    const dist = {};
    let cur = new Date(s.getFullYear(), s.getMonth(), 1);
    while (cur <= f) {
      const mStart = new Date(Math.max(cur, s));
      const mEnd   = new Date(Math.min(new Date(cur.getFullYear(), cur.getMonth() + 1, 1), f));
      const days   = Math.max(0, (mEnd - mStart) / 86400000);
      if (days > 0) {
        const key = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`;
        dist[key] = (custo * days) / totalDays;
      }
      cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    }
    result[e.id] = dist;
  });
  return result;
}

// Distribui o custo realizado (avanco × custo) de cada tarefa pelos meses passados até `ateDate`.
// weightOverride: usa o valor vinculado como peso quando há vínculos (consistente com o planejado).
export function computeRealizedDistAte(etapas, ateDate, weightOverride = null) {
  const result = {};
  etapas.forEach(e => {
    if (e.isGroup) return;
    const custo = weightOverride ? (weightOverride[e.id] ?? 0) : (e.custo || 0);
    const avanco = e.avanco || 0;
    if (custo === 0 || avanco === 0) return;
    const realized = (avanco / 100) * custo;
    const s = offsetToDate(e.inicio);
    const taskEndDate = offsetToDate(distEndOffset(e));
    const f = new Date(Math.min(taskEndDate.getTime(), ateDate.getTime()));
    if (f <= s) return;
    const totalDays = Math.max(1, (f - s) / 86400000);
    let cur = new Date(s.getFullYear(), s.getMonth(), 1);
    while (cur <= f) {
      const mStart = new Date(Math.max(cur.getTime(), s.getTime()));
      const mEnd   = new Date(Math.min(new Date(cur.getFullYear(), cur.getMonth() + 1, 1).getTime(), f.getTime()));
      const days   = Math.max(0, (mEnd - mStart) / 86400000);
      if (days > 0) {
        const key = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`;
        result[key] = (result[key] || 0) + (realized * days) / totalDays;
      }
      cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    }
  });
  return result;
}

// Mesmo cálculo, travado em "hoje" — usado pela Curva Física (mês corrente fixo).
export function computeRealizedDist(etapas, weightOverride = null) {
  return computeRealizedDistAte(etapas, new Date(), weightOverride);
}

// Agrega distribuição mensal de todos os descendentes folha de um grupo
export function getGroupMonthlyDist(groupId, etapas, monthlyDist) {
  const total = {};
  const descend = (pid) => etapas
    .filter(e => e.parentId === pid)
    .forEach(e => {
      if (e.isGroup) { descend(e.id); }
      else { Object.entries(monthlyDist[e.id] || {}).forEach(([k, v]) => { total[k] = (total[k] || 0) + v; }); }
    });
  descend(groupId);
  return total;
}

// Mesma soma de getGroupMonthlyDist, mas pra TODOS os grupos de uma vez: um mapa de filhos
// e uma passada de baixo pra cima (memoizada). Chamar getGroupMonthlyDist por linha de grupo
// refazia etapas.filter a cada nível, em cada render — pesado com ~1400 tarefas.
// Retorna { [groupId]: { [mesKey]: valor } }.
export function computeAllGroupMonthlyDist(etapas, monthlyDist) {
  const filhos = new Map();
  etapas.forEach(e => {
    if (!e.parentId) return;
    if (!filhos.has(e.parentId)) filhos.set(e.parentId, []);
    filhos.get(e.parentId).push(e);
  });
  const out = {};
  const somar = (g) => {
    if (out[g.id]) return out[g.id];
    const total = {};
    (filhos.get(g.id) || []).forEach(f => {
      const d = f.isGroup ? somar(f) : (monthlyDist[f.id] || {});
      Object.entries(d).forEach(([k, v]) => { total[k] = (total[k] || 0) + v; });
    });
    out[g.id] = total;
    return total;
  };
  etapas.forEach(e => { if (e.isGroup) somar(e); });
  return out;
}

// Verifica restrições e retorna lista de violações
export function verificarRestricoes(etapas) {
  const violacoes = [];
  etapas.forEach(e => {
    if (!e.restricaoTipo || e.restricaoTipo === 'asap' || !e.restricaoData) return;
    const d = dateToOffset(e.restricaoData);
    const ini = e.inicio, fim = taskEnd(e);
    let violou = false;
    let msg = '';
    if (e.restricaoTipo === 'snet' && ini < d)  { violou = true; msg = `Não deve iniciar antes de ${e.restricaoData}`; }
    if (e.restricaoTipo === 'snlt' && ini > d)  { violou = true; msg = `Não deve iniciar depois de ${e.restricaoData}`; }
    if (e.restricaoTipo === 'fnet' && fim < d)  { violou = true; msg = `Não deve terminar antes de ${e.restricaoData}`; }
    if (e.restricaoTipo === 'fnlt' && fim > d)  { violou = true; msg = `Não deve terminar depois de ${e.restricaoData}`; }
    if (e.restricaoTipo === 'mso'  && ini !== d){ violou = true; msg = `Deve iniciar exatamente em ${e.restricaoData}`; }
    if (e.restricaoTipo === 'mfo'  && fim !== d){ violou = true; msg = `Deve terminar exatamente em ${e.restricaoData}`; }
    if (violou) violacoes.push({ etapa: e.etapa, msg });
  });
  return violacoes;
}

// Avanço de um grupo como a tela mostra: uma casa decimal (63,87 → 63.9; 64 inteiro continua 64).
// Nunca chega a 100 antes da hora: 99,96 aparece como 99.9, senão o grupo ganharia o "concluído"
// (check verde, barra cheia) com trabalho ainda faltando. A folga de 1e-6 cobre a sobra de ponto
// flutuante da média ponderada (todos os filhos a 100% dava 99.99999999999999).
export function avancoExibido(exato) {
  if (exato >= 100 - 1e-6) return 100;
  return Math.min(99.9, Math.round(exato * 10) / 10);
}

// Computa valores consolidados para linhas de grupo processando de baixo para cima,
// garantindo que sub-grupos já tenham valores corretos antes de computar o pai.
export function computeGroupValues(etapas, weightOverride = null) {
  const result = {};

  // Mapa id -> etapa e mapa parentId -> filhos, montados 1x: sem eles, getDepth fazia um
  // etapas.find() por subida na cadeia de pais e o loop de grupos refazia um etapas.filter()
  // completo pra cada grupo — em EAPs de milhares de tarefas com vários grupos isso vira
  // O(n² ) (ou pior, com a profundidade). Com os mapas, cada acesso é O(1).
  const byId = new Map(etapas.map(e => [e.id, e]));
  const childrenOf = new Map();
  etapas.forEach(e => {
    if (e.parentId) {
      if (!childrenOf.has(e.parentId)) childrenOf.set(e.parentId, []);
      childrenOf.get(e.parentId).push(e);
    }
  });

  // Determina a profundidade de cada tarefa para ordenar do mais profundo para o mais raso
  const depthOf = {};
  const getDepth = (id, visited = new Set()) => {
    if (depthOf[id] !== undefined) return depthOf[id];
    if (visited.has(id)) return 0;
    visited.add(id);
    const e = byId.get(id);
    depthOf[id] = e && e.parentId ? 1 + getDepth(e.parentId, visited) : 0;
    return depthOf[id];
  };
  etapas.forEach(e => getDepth(e.id));

  // Processa grupos do mais profundo para o mais raso
  const groups = etapas.filter(e => e.isGroup)
    .slice()
    .sort((a, b) => (depthOf[b.id] || 0) - (depthOf[a.id] || 0));

  groups.forEach(g => {
    const children = childrenOf.get(g.id) || [];
    if (!children.length) return;

    // Para filhos que são grupos, usa os valores já calculados nesta passagem. O avanço do filho
    // grupo entra pelo valor EXATO (avancoExato), não pelo que a tela mostra: com o arredondado, o
    // erro de cada nível se somava no pai (ver avancoExibido).
    const childVals = children.map(c => ({ id: c.id, ...(result[c.id] || { inicio: c.inicio, dur: c.dur, custo: c.custo || 0 }), avanco: result[c.id]?.avancoExato ?? c.avanco }));

    const w = (c) => weightOverride ? (weightOverride[c.id] || 0) : (c.custo || 0);
    const totalCusto = childVals.reduce((s, c) => s + w(c), 0);
    const avanco = totalCusto > 0
      ? childVals.reduce((s, c) => s + (c.avanco || 0) * w(c), 0) / totalCusto
      : childVals.reduce((s, c) => s + (c.avanco || 0), 0) / childVals.length;
    const inicio = Math.min(...childVals.map(c => c.inicio));
    // Término do filho: grupo → envelope já calculado (result); folha → dias úteis (taskEnd).
    const fim    = Math.max(...children.map(c => { const v = result[c.id]; return v ? v.inicio + v.dur : taskEnd(c); }));
    result[g.id] = {
      avanco:  avancoExibido(avanco),
      avancoExato: avanco,
      inicio,
      dur:     Math.max(1, fim - inicio),
      custo:   totalCusto,
    };
  });
  return result;
}

// Avanço físico da obra: média do avanço das folhas ponderada pelo custo/valor de cada uma.
// weightOverride (valor vinculado do orçamento) substitui e.custo quando há vínculos.
// Sem custo/valor, cai na média simples do avanço (evita 0% quando o custo é 0).
// Retorna o valor "cru" (sem arredondar) — quem exibe decide a casa decimal.
export function computeAvancoFisico(etapas, weightOverride = null) {
  const folhas = (etapas || []).filter(e => !e.isGroup);
  if (!folhas.length) return 0;
  const w = (e) => weightOverride ? (weightOverride[e.id] || 0) : (e.custo || 0);
  const totalW = folhas.reduce((s, e) => s + w(e), 0);
  if (totalW > 0) return folhas.reduce((s, e) => s + (e.avanco || 0) * w(e), 0) / totalW;
  return folhas.reduce((s, e) => s + (e.avanco || 0), 0) / folhas.length;
}

// Move um bloco de tarefas (tarefa + todos os descendentes) para nova posição no array.
// O parentId das tarefas movidas não é alterado — apenas a ordem no array muda.
export function moveTaskBlock(etapas, draggedId, targetId, insertAfter) {
  const descIds = new Set();
  const collect = (id) => {
    descIds.add(id);
    etapas.filter(e => e.parentId === id).forEach(c => collect(c.id));
  };
  collect(draggedId);
  const block  = etapas.filter(e => descIds.has(e.id));
  const rest   = etapas.filter(e => !descIds.has(e.id));
  const tgtIdx = rest.findIndex(e => e.id === targetId);
  if (tgtIdx < 0) return etapas;
  let pos = insertAfter ? tgtIdx + 1 : tgtIdx;
  // "Depois" de um grupo RECOLHIDO é depois do grupo inteiro: as filhas dele continuam logo abaixo
  // do cabeçalho no array (só estão escondidas), e inserir ali enfiaria o bloco no meio delas.
  const alvo = rest[tgtIdx];
  if (insertAfter && alvo.isGroup && alvo.collapsed) {
    const dentro = new Set([alvo.id]);
    while (pos < rest.length && dentro.has(rest[pos].parentId)) { dentro.add(rest[pos].id); pos++; }
  }
  rest.splice(pos, 0, ...block);
  return rest;
}

// Liga em sequência (VincularTarefasModal): a partir da ÚLTIMA sucessora que já tem predecessora
// escolhida (`links`: sucessora -> predecessora), cada sucessora seguinte recebe a predecessora seguinte
// da lista, até acabar uma das duas. Serve para o caso com deslocamento (a 2ª Alvenaria depende da 4ª
// Estrutura, e as seguintes vêm da 5ª em diante) e para listas de tamanhos diferentes. A ordem é a do
// array `etapas` (a das listas na tela), não a ordem em que as caixas foram marcadas. Tudo que está na
// escolhida ou antes dela não muda: as escolhas manuais da pessoa são respeitadas, e depois da última só
// há linhas em "Nenhuma", então nada escolhido é sobrescrito.
// Devolve `pares` (sucessora -> predecessora, só as seguintes à escolhida) e `semPar`: seguintes que
// ficaram sem predecessora porque as marcadas acabaram, ou porque cairia na própria tarefa (marcada dos
// dois lados). Sem nenhuma escolha feita, devolve vazio.
export function parearEmSequencia(etapas, predIds, succIds, links) {
  const pares = {};
  const semPar = [];
  const predSet = new Set(predIds);
  const succSet = new Set(succIds);
  const preds = etapas.filter(e => predSet.has(e.id)).map(e => e.id);
  const succs = etapas.filter(e => succSet.has(e.id)).map(e => e.id);
  // Laço manual: findLastIndex não existe no Chrome 80 (piso do build).
  let ancora = -1;
  for (let i = succs.length - 1; i >= 0; i--) {
    if (preds.includes(links?.[succs[i]])) { ancora = i; break; }
  }
  if (ancora < 0) return { pares, semPar };
  const base = preds.indexOf(links[succs[ancora]]);
  for (let i = ancora + 1; i < succs.length; i++) {
    const pid = preds[base + (i - ancora)];
    if (!pid || pid === succs[i]) semPar.push(succs[i]);
    else pares[succs[i]] = pid;
  }
  return { pares, semPar };
}

// Separa tarefas pela tarefa PAI no modal Vincular tarefas (cabeçalhos da tabela de vínculos e
// <optgroup> dos dropdowns). `ids` vem na ordem em que devem aparecer e o agrupamento é por trechos
// CONTÍGUOS do mesmo pai: a ordem nunca muda, então a tabela continua na ordem do cronograma, a mesma
// que o "Vincular em sequência" usa. Devolve [{ paiId, rotulo, ids }]; o rótulo é o nome do pai e,
// quando dois pais DIFERENTES do conjunto têm o mesmo nome, ganha o avô: "Pai (Avô)". Tarefa sem pai (ou
// com pai que não existe mais) forma um trecho sem rótulo (paiId null). Ids que não existem são ignorados.
export function agruparPorPai(etapas, ids) {
  const porId = new Map(etapas.map(e => [e.id, e]));
  const grupos = [];
  ids.forEach(id => {
    const e = porId.get(id);
    if (!e) return;
    const pai = e.parentId ? porId.get(e.parentId) : null;
    const paiId = pai ? pai.id : null;
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.paiId === paiId) { ultimo.ids.push(id); return; }
    grupos.push({ paiId, rotulo: pai ? (pai.etapa || pai.id) : '', ids: [id] });
  });
  const paisPorNome = new Map();
  grupos.forEach(g => {
    if (!g.paiId) return;
    if (!paisPorNome.has(g.rotulo)) paisPorNome.set(g.rotulo, new Set());
    paisPorNome.get(g.rotulo).add(g.paiId);
  });
  grupos.forEach(g => {
    if (!g.paiId || paisPorNome.get(g.rotulo).size < 2) return;
    const avo = porId.get(porId.get(g.paiId)?.parentId);
    if (avo) g.rotulo = `${g.rotulo} (${avo.etapa || avo.id})`;
  });
  return grupos;
}

// Aplica de uma vez o que o modal Vincular tarefas montou: vínculos NOVOS e alterações nos vínculos que a
// sucessora já tem. `novos` = pares [sucessoraId, predecessoraId] (tipo e folga em `meta[sucessoraId]`,
// padrão TI/0). `edicoes` = { [sucessoraId]: { [predecessoraAtualId]: { remover?, predId?, tipo?, lag? } } }
// com só as diferenças em relação ao vínculo atual: `predId` troca a predecessora, `tipo`/`lag` mudam o
// vínculo, `remover` o tira. Não duplica a mesma predecessora numa tarefa nem liga a tarefa a ela mesma.
// Vínculo (novo ou troca de predecessora) que fecha ciclo, com o que já existe ou com outro do mesmo lote,
// não entra: a troca fica como era e o novo é pulado. Os vínculos tirados pelo lote (`remover` e o lado
// antigo de uma troca) saem do grafo ANTES da conferência, para que "tirar A→B e criar B→A" no mesmo lote
// funcione em qualquer ordem das tarefas.
// Devolve { etapas, criados, alterados, removidos, ignorados, ciclos } (`ignorados` = par novo que já existia;
// `ciclos` = [{ succId, predId, ciclo }] recusados); só as tarefas afetadas ganham um objeto novo, e sem
// mudança nenhuma devolve o MESMO array.
export function aplicarVinculosEmLote(etapas, { novos = [], edicoes = {}, meta = {} } = {}) {
  let criados = 0, alterados = 0, removidos = 0, ignorados = 0;
  const ciclos = [];
  const novosPorSucc = new Map();
  novos.forEach(([sid, pid]) => {
    if (!sid || !pid) return;
    if (!novosPorSucc.has(sid)) novosPorSucc.set(sid, []);
    novosPorSucc.get(sid).push(pid);
  });
  const grafo = grafoDeAntecessoras(etapas);
  const grupos = new Set(etapas.filter(e => e.isGroup).map(e => e.id)); // dep de grupo não entra no grafo
  const tirarAresta = (succId, predId) => {
    const lista = grafo.get(succId) || [];
    const i = lista.findIndex(a => a.id === predId && !a.filho);
    if (i >= 0) lista.splice(i, 1);
  };
  const porAresta = (succId, predId) => {
    if (!grupos.has(succId) && grafo.has(succId)) grafo.get(succId).push({ id: predId, filho: false });
  };
  etapas.forEach(e => {
    const ed = edicoes[e.id];
    if (!ed) return;
    (e.dep || []).forEach(d => {
      const id = typeof d === 'string' ? d : d.id;
      const x = ed[id];
      if (x?.remover || (x?.predId && x.predId !== id)) tirarAresta(e.id, id);
    });
  });
  const saida = etapas.map(e => {
    const ed = edicoes[e.id];
    const adicionar = novosPorSucc.get(e.id);
    if (!ed && !adicionar) return e;
    const atual = (e.dep || []).map(d => (typeof d === 'string' ? { id: d, tipo: 'TI', lag: 0 } : d));
    const dep = [];
    atual.forEach(d => {
      const x = ed?.[d.id];
      if (x?.remover) { removidos++; return; }
      const novo = { id: x?.predId || d.id, tipo: x?.tipo ?? d.tipo ?? 'TI', lag: x?.lag ?? d.lag ?? 0 };
      if (novo.id === e.id || dep.some(o => o.id === novo.id)) { removidos++; return; } // autoligação ou duplicata
      if (novo.id !== d.id) {
        const ciclo = criaCiclo(etapas, e.id, novo.id, grafo);
        if (ciclo) {
          ciclos.push({ succId: e.id, predId: novo.id, ciclo });
          dep.push({ id: d.id, tipo: d.tipo ?? 'TI', lag: d.lag ?? 0 }); // a troca é recusada: fica o vínculo de antes
          porAresta(e.id, d.id);
          return;
        }
        porAresta(e.id, novo.id);
      }
      if (novo.id !== d.id || novo.tipo !== (d.tipo ?? 'TI') || novo.lag !== (d.lag ?? 0)) alterados++;
      dep.push(novo);
    });
    (adicionar || []).forEach(pid => {
      if (pid === e.id) return;
      if (dep.some(o => o.id === pid)) { ignorados++; return; }
      const ciclo = criaCiclo(etapas, e.id, pid, grafo);
      if (ciclo) { ciclos.push({ succId: e.id, predId: pid, ciclo }); return; }
      const m = meta[e.id];
      dep.push({ id: pid, tipo: m?.tipo || 'TI', lag: m?.lag ?? 0 });
      porAresta(e.id, pid);
      criados++;
    });
    return { ...e, dep };
  });
  const mudou = criados || alterados || removidos;
  return { etapas: mudou ? saida : etapas, criados, alterados, removidos, ignorados, ciclos };
}

// Retorna o Set de ids de uma tarefa-pai + todos os seus descendentes (grupos e folhas),
// usado pelo filtro "Tarefa Pai" (Lista/Gantt) para manter a hierarquia EAP visível.
export function collectDescendantIds(parentId, etapas) {
  const ids = new Set([parentId]);
  const collect = (id) => {
    etapas.filter(e => e.parentId === id).forEach(c => { ids.add(c.id); collect(c.id); });
  };
  collect(parentId);
  return ids;
}

// Aplica um filtro mantendo o contexto da EAP: devolve, na ordem de `linhas`, as tarefas que
// passam em `passa` MAIS os grupos ancestrais delas (subindo por parentId até a raiz).
// Sem isso, filtrar "início em fevereiro" deixava as filhas soltas: o início de um grupo é o
// da sua primeira filha, então um grupo que começa em janeiro reprova no filtro mesmo tendo
// filhas em fevereiro, e o separador sumia da tela.
//
// `linhas` é o que pode aparecer, já na ordem da tela (getVisibleEtapas; sem os grupos se
// "Tarefas Resumo" estiver desligado). `etapas` são todas, para subir a árvore. O predicado
// roda em TODAS as etapas, não só em `linhas`: uma filha escondida por grupo recolhido que
// passa faz o grupo recolhido aparecer (continua recolhido), em vez de o resultado sumir.
export function filtrarComAncestrais(linhas, etapas, passa) {
  const casaram = new Set();
  etapas.forEach(e => { if (passa(e)) casaram.add(e.id); });
  // Map por id: etapas.find a cada subida seria O(n x profundidade) por tarefa.
  const byId = new Map(etapas.map(e => [e.id, e]));
  const ancestrais = new Set();
  casaram.forEach(id => {
    // Para no primeiro ancestral já visitado: cada nó sobe uma vez só (O(n) no total) e um
    // parentId em ciclo não prende o laço.
    let p = byId.get(id)?.parentId;
    while (p && !ancestrais.has(p)) {
      ancestrais.add(p);
      p = byId.get(p)?.parentId;
    }
  });
  return linhas.filter(e => casaram.has(e.id) || ancestrais.has(e.id));
}
