// Filtros de coluna fora da Lista (a tabela da Medição Mensal e a aba Uso da Tarefa). Cada filtro é o mesmo da
// Lista: lista de valores marcados ({ excluded, included }) ou por condição ({ condicoes, juncao }), vindos
// do menu do cabeçalho (ColumnHeaderFilterMenu). Sem cor: nenhuma das duas tem formatação de célula.
import { passaCondicoes } from './filtroCondicaoPure';
import { passaFiltroColuna, FILTER_BLANK_KEY } from './cronogramaShared';
import { offsetToDate, offsetToISO, isoToBR, taskEndDisplay } from './cronogramaDateUtils';

/** Chave da linha no checklist da coluna: dia 'AAAA-M-D' em data; nos demais, o texto exibido. */
export const chaveDoValor = (tipo, { raw, label }) => {
  if (tipo === 'date') return raw ? `${raw.getFullYear()}-${raw.getMonth() + 1}-${raw.getDate()}` : FILTER_BLANK_KEY;
  return (label === '' || label == null) ? FILTER_BLANK_KEY : label;
};

/**
 * A linha passa em TODOS os filtros de coluna ativos?
 * `valorDe(colId)` devolve { raw, label } da linha naquela coluna; `tipoDe(colId)` devolve
 * 'text' | 'number' | 'date'. `ignorar` tira uma coluna da conta (o menu dela lista os valores
 * possíveis considerando só os OUTROS filtros, como no Excel).
 */
export function passaFiltrosDeColuna(filtros, valorDe, tipoDe, ignorar = null) {
  return Object.entries(filtros || {}).every(([colId, f]) => {
    if (colId === ignorar) return true;
    const tipo = tipoDe(colId);
    const v = valorDe(colId);
    if (f?.condicoes) return passaCondicoes(f, { tipo, raw: v.raw, label: v.label });
    return passaFiltroColuna(f, chaveDoValor(tipo, v), tipo === 'date');
  });
}

// ─── Uso da Tarefa ───────────────────────────────────────────────────────────
// Tipos das sete colunas fixas da aba (os mesmos que a Lista usa para as colunas equivalentes): decidem se o
// menu do cabeçalho oferece condições de texto, de número ou de data.
export const USO_TIPO_COL = { id: 'text', wbs: 'text', nome: 'text', inicio: 'date', fim: 'date', dur: 'number', avanco: 'number' };

/**
 * Valor de uma tarefa numa coluna fixa do Uso da Tarefa, para os filtros do cabeçalho: `raw` é o valor de
 * comparação (datas como Date, duração e % como número) e `label` o texto que a célula mostra, igual ao da tela.
 */
export function valorFiltroUso(e, colId, { rowNumberMap = {}, wbsMap = {} } = {}) {
  switch (colId) {
    case 'id':     { const v = String(rowNumberMap[e.id] ?? e.id); return { raw: v, label: v }; }
    case 'wbs':    { const v = wbsMap[e.id] || ''; return { raw: v, label: v }; }
    case 'nome':   return { raw: e.etapa || '', label: e.etapa || '' };
    case 'inicio': return { raw: offsetToDate(e.inicio), label: isoToBR(offsetToISO(e.inicio)) };
    case 'fim':    { const off = taskEndDisplay(e); return { raw: offsetToDate(off), label: isoToBR(offsetToISO(off)) }; }
    case 'dur':    return { raw: e.dur, label: `${e.dur}d` };
    case 'avanco': return { raw: e.avanco, label: `${e.avanco}%` };
    default:       return { raw: '', label: '' };
  }
}
