// Filtros de coluna da Medição e do Uso da Tarefa: mesma regra da Lista (lista marcada ou condição) aplicada a uma linha.
import { describe, it, expect } from 'vitest';
import { passaFiltrosDeColuna, chaveDoValor, valorFiltroUso, USO_TIPO_COL } from '../modules/cronograma/filtroColunasPure';
import { FILTER_BLANK_KEY } from '../modules/cronograma/cronogramaShared';
import { dateToOffset } from '../modules/cronograma/cronogramaDateUtils';

const TIPOS = { descricao: 'text', inicio: 'date', medido: 'number' };
const tipoDe = (c) => TIPOS[c];
const linha = (descricao, inicioIso, medido) => (colId) => ({
  descricao: { raw: descricao, label: descricao },
  inicio: { raw: inicioIso ? new Date(`${inicioIso}T00:00:00`) : null, label: inicioIso || '' },
  medido: { raw: medido, label: medido == null ? '' : `${medido},00%` },
}[colId]);
const passa = (filtros, l, ignorar) => passaFiltrosDeColuna(filtros, l, tipoDe, ignorar);

describe('chaveDoValor', () => {
  it('data vira AAAA-M-D, vazio vira a chave de em branco, o resto usa o texto exibido', () => {
    expect(chaveDoValor('date', { raw: new Date('2026-10-05T00:00:00'), label: '05/10/2026' })).toBe('2026-10-5');
    expect(chaveDoValor('date', { raw: null, label: '' })).toBe(FILTER_BLANK_KEY);
    expect(chaveDoValor('text', { raw: 'Piso', label: 'Piso' })).toBe('Piso');
    expect(chaveDoValor('number', { raw: null, label: '' })).toBe(FILTER_BLANK_KEY);
  });
});

describe('passaFiltrosDeColuna', () => {
  it('sem filtros tudo passa', () => {
    expect(passa({}, linha('A', '2026-10-01', 10))).toBe(true);
    expect(passa(undefined, linha('A', '2026-10-01', 10))).toBe(true);
  });

  it('lista marcada: só passa quem está marcado', () => {
    const f = { descricao: { excluded: ['Piso'], included: ['Teto'] } };
    expect(passa(f, linha('Teto', '2026-10-01', 0))).toBe(true);
    expect(passa(f, linha('Piso', '2026-10-01', 0))).toBe(false);
  });

  it('data na lista marcada compara por dia, e o mês marcado vale para os dias dele', () => {
    const f = { inicio: { excluded: [], included: ['2026-10'] } };
    expect(passa(f, linha('A', '2026-10-17', 0))).toBe(true);
    expect(passa(f, linha('A', '2026-11-02', 0))).toBe(false);
  });

  it('condição de número: maior que', () => {
    const f = { medido: { condicoes: [{ op: 'maior', valor: '50' }], juncao: 'E' } };
    expect(passa(f, linha('A', null, 80))).toBe(true);
    expect(passa(f, linha('A', null, 50))).toBe(false);
  });

  it('condição de texto: contém, sem diferenciar acento nem maiúscula', () => {
    const f = { descricao: { condicoes: [{ op: 'contem', valor: 'ELETRICA' }], juncao: 'E' } };
    expect(passa(f, linha('Instalação elétrica', null, 0))).toBe(true);
    expect(passa(f, linha('Alvenaria', null, 0))).toBe(false);
  });

  it('vários filtros se somam (E entre colunas)', () => {
    const f = {
      descricao: { condicoes: [{ op: 'comeca', valor: 'Estrutura' }], juncao: 'E' },
      medido: { condicoes: [{ op: 'igual', valor: '100' }], juncao: 'E' },
    };
    expect(passa(f, linha('Estrutura - Piso', null, 100))).toBe(true);
    expect(passa(f, linha('Estrutura - Piso', null, 40))).toBe(false);
    expect(passa(f, linha('Alvenaria', null, 100))).toBe(false);
  });

  it('`ignorar` tira a própria coluna da conta (para listar os valores do menu dela)', () => {
    const f = { medido: { condicoes: [{ op: 'igual', valor: '100' }], juncao: 'E' } };
    expect(passa(f, linha('A', null, 40))).toBe(false);
    expect(passa(f, linha('A', null, 40), 'medido')).toBe(true);
  });
});

// ─── Uso da Tarefa ───────────────────────────────────────────────────────────
// 05/10/2026 é uma segunda-feira: 3 dias úteis a partir dela terminam na quarta, 07/10.
const CTX_USO = { rowNumberMap: { T7: 12, T8: 13, T9: 14 }, wbsMap: { T7: '1.2.1', T8: '1.2.2' } };
const tarefa = (id, etapa, inicioIso, dur, avanco) => ({ id, etapa, inicio: dateToOffset(inicioIso), dur, avanco });
const T7 = tarefa('T7', 'Fundação - Estacas', '2026-10-05', 3, 40);
const T8 = tarefa('T8', 'Estrutura - Pilares', '2026-11-16', 10, 100);
const T9 = tarefa('T9', 'Alvenaria', '2026-10-19', 5, 0);
const passaUso = (filtros, e, ignorar) =>
  passaFiltrosDeColuna(filtros, (c) => valorFiltroUso(e, c, CTX_USO), (c) => USO_TIPO_COL[c], ignorar);

describe('valorFiltroUso', () => {
  it('devolve, por coluna, o texto igual ao da célula e o valor de comparação', () => {
    expect(valorFiltroUso(T7, 'id', CTX_USO)).toEqual({ raw: '12', label: '12' });
    expect(valorFiltroUso(T7, 'wbs', CTX_USO)).toEqual({ raw: '1.2.1', label: '1.2.1' });
    expect(valorFiltroUso(T7, 'nome', CTX_USO)).toEqual({ raw: 'Fundação - Estacas', label: 'Fundação - Estacas' });
    expect(valorFiltroUso(T7, 'dur', CTX_USO)).toEqual({ raw: 3, label: '3d' });
    expect(valorFiltroUso(T7, 'avanco', CTX_USO)).toEqual({ raw: 40, label: '40%' });
  });

  it('início e término trazem o Date do dia e o texto dd/mm/aaaa; o término é o último dia da tarefa', () => {
    const ini = valorFiltroUso(T7, 'inicio', CTX_USO);
    expect(ini.label).toBe('05/10/2026');
    expect([ini.raw.getFullYear(), ini.raw.getMonth() + 1, ini.raw.getDate()]).toEqual([2026, 10, 5]);
    const fim = valorFiltroUso(T7, 'fim', CTX_USO);
    expect(fim.label).toBe('07/10/2026');
    expect([fim.raw.getFullYear(), fim.raw.getMonth() + 1, fim.raw.getDate()]).toEqual([2026, 10, 7]);
  });

  it('sem mapa de numeração o ID cai no id interno, e sem WBS a coluna fica vazia', () => {
    expect(valorFiltroUso(T9, 'wbs', CTX_USO)).toEqual({ raw: '', label: '' });
    expect(valorFiltroUso(T7, 'id', {}).label).toBe('T7');
    expect(valorFiltroUso(T7, 'wbs')).toEqual({ raw: '', label: '' });
  });

  it('coluna desconhecida devolve vazio em vez de quebrar', () => {
    expect(valorFiltroUso(T7, 'xyz', CTX_USO)).toEqual({ raw: '', label: '' });
  });
});

describe('USO_TIPO_COL', () => {
  it('cobre as sete colunas fixas, com o mesmo tipo que a Lista usa', () => {
    expect(USO_TIPO_COL).toEqual({ id: 'text', wbs: 'text', nome: 'text', inicio: 'date', fim: 'date', dur: 'number', avanco: 'number' });
  });
});

describe('filtros do Uso da Tarefa', () => {
  const quem = (filtros, ignorar) => [T7, T8, T9].filter(e => passaUso(filtros, e, ignorar)).map(e => e.id);

  it('Nome: lista marcada e condição "contém" sem diferenciar acento', () => {
    expect(quem({ nome: { excluded: ['Alvenaria'], included: ['Fundação - Estacas', 'Estrutura - Pilares'] } })).toEqual(['T7', 'T8']);
    expect(quem({ nome: { condicoes: [{ op: 'contem', valor: 'FUNDACAO' }], juncao: 'E' } })).toEqual(['T7']);
  });

  it('Início: o mês marcado vale para os dias dele, e um dia solto filtra só aquele dia', () => {
    expect(quem({ inicio: { excluded: [], included: ['2026-10'] } })).toEqual(['T7', 'T9']);
    expect(quem({ inicio: { excluded: [], included: ['2026-10-5'] } })).toEqual(['T7']);
  });

  it('Término: filtra pelo último dia da tarefa, não pelo início', () => {
    expect(quem({ fim: { excluded: [], included: ['2026-10-7'] } })).toEqual(['T7']);
  });

  it('Dur. e %: condição de número (maior que, entre)', () => {
    expect(quem({ dur: { condicoes: [{ op: 'maior', valor: '4' }], juncao: 'E' } })).toEqual(['T8', 'T9']);
    expect(quem({ avanco: { condicoes: [{ op: 'entre', valor: '10', valor2: '100' }], juncao: 'E' } })).toEqual(['T7', 'T8']);
  });

  it('ID e EAP: lista marcada pelo texto exibido', () => {
    expect(quem({ id: { excluded: ['12', '14'], included: ['13'] } })).toEqual(['T8']);
    expect(quem({ wbs: { excluded: [FILTER_BLANK_KEY], included: ['1.2.1', '1.2.2'] } })).toEqual(['T7', 'T8']);
  });

  it('vários filtros se somam, e `ignorar` lista os valores da coluna considerando só os OUTROS filtros', () => {
    const f = {
      dur: { condicoes: [{ op: 'maior', valor: '4' }], juncao: 'E' },
      avanco: { condicoes: [{ op: 'igual', valor: '100' }], juncao: 'E' },
    };
    expect(quem(f)).toEqual(['T8']);
    expect(quem(f, 'avanco')).toEqual(['T8', 'T9']);
  });
});
