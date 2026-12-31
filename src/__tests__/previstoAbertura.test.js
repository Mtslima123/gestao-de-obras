import { describe, it, expect } from 'vitest';
import {
  buildItensMedicao, computeArvoreMedicao, computeTotaisMedicao,
  montarPrevistoAbertura, linhasVisiveisDoPrevisto,
} from '../modules/cronograma/medicaoMensalPure';
import { reprogramarRestante } from '../modules/cronograma/scheduleEngine';

const etapas = [
  { id: 'g', parentId: null, nivel: 0, isGroup: true, etapa: 'Estrutura', inicio: 0, dur: 10 },
  { id: 'a', parentId: 'g', nivel: 1, etapa: 'Teto 1', inicio: 0, dur: 5, avanco: 40 },
  { id: 'b', parentId: 'g', nivel: 1, etapa: 'Teto 2', inicio: 5, dur: 5, avanco: 0 },
];
const ctx = {
  monthlyDist: { a: { '2026-11': 100 }, b: { '2026-11': 300 } },
  wbsMap: { g: '1', a: '1.1', b: '1.2' },
  disciplinaInfo: {},
};
const itens = buildItensMedicao(etapas, '2026-11', ctx);

describe('montarPrevistoAbertura', () => {
  const previsto = montarPrevistoAbertura(itens, etapas, { valorTotalBase: 400 });

  it('guarda a mesma árvore e os mesmos totais da medição', () => {
    const arvore = computeArvoreMedicao(itens, etapas, 400);
    expect(previsto.linhas.map(l => [l.tipo, l.id])).toEqual(arvore.map(l => [l.tipo, l.id]));
    expect(previsto.totais).toEqual(computeTotaisMedicao(itens, 400));
    expect(previsto.linhas[1]).toMatchObject({ numero: '1.1', peso: 25, exec: 40, med: 40, valor: 100 });
  });

  it('não muda quando o cronograma é reprogramado depois', () => {
    const antes = JSON.stringify(previsto);
    const depois = reprogramarRestante('a', etapas);
    expect(depois).not.toEqual(etapas);
    expect(JSON.stringify(previsto)).toBe(antes);
  });

  it('recolhe o grupo sem perder as linhas', () => {
    expect(linhasVisiveisDoPrevisto(previsto.linhas, new Set(['g'])).map(l => l.id)).toEqual(['g']);
    expect(linhasVisiveisDoPrevisto(previsto.linhas, new Set())).toHaveLength(3);
  });
});
