import { describe, it, expect } from 'vitest';
import { agregarDist, computeCurvaSeries, defaultBlId, percentualPlanejadoAte, distDeBaseline, distDeRetrato } from '../modules/cronograma/curvaFisica';

const months = [{ key: '2026-09' }, { key: '2026-10' }, { key: '2026-11' }];

describe('agregarDist', () => {
  it('soma a distribuição por tarefa em total por mês', () => {
    expect(agregarDist({ a: { '2026-09': 10, '2026-10': 5 }, b: { '2026-10': 5 } }))
      .toEqual({ '2026-09': 10, '2026-10': 10 });
  });
});

describe('computeCurvaSeries', () => {
  const planned = { '2026-09': 25, '2026-10': 50, '2026-11': 25 };

  it('sem linha de base: Real segue o plano ao vivo', () => {
    const s = computeCurvaSeries({ months, planned });
    expect(s.rrM).toEqual([25, 50, 25]);
    expect(s.rrA).toEqual([25, 75, 100]);
    expect(s.blA).toEqual([0, 0, 0]);
    expect(s.difBL).toEqual([null, null, null]);
  });

  it('linha de base é relativa ao próprio total e gera a diferença acumulada', () => {
    const s = computeCurvaSeries({ months, planned, baselineDist: { '2026-09': 50, '2026-10': 50 } });
    expect(s.blA).toEqual([50, 100, 100]);
    expect(s.difBL).toEqual([-25, -25, 0]);
  });
});

describe('seleção padrão', () => {
  it('linha de base: a mais recente', () => {
    expect(defaultBlId([{ id: 'a', criadaEm: '2026-01-01' }, { id: 'b', criadaEm: '2026-05-01' }])).toBe('b');
    expect(defaultBlId([])).toBeNull();
  });

});

describe('percentualPlanejadoAte', () => {
  const dist = { '2026-09': 30, '2026-10': 30, '2026-11': 40 };
  it('soma meses anteriores e a fração do mês atual pelos dias corridos', () => {
    // 15/10: setembro inteiro (30) + 15/31 de outubro (30) = 44,516... de 100
    expect(percentualPlanejadoAte(dist, new Date(2026, 9, 15))).toBeCloseTo(30 + 30 * 15 / 31, 6);
  });
  it('antes do início é 0 e depois do fim é 100', () => {
    expect(percentualPlanejadoAte(dist, new Date(2026, 7, 20))).toBe(0);
    expect(percentualPlanejadoAte(dist, new Date(2027, 0, 5))).toBe(100);
  });
  it('sem distribuição ou sem total, null', () => {
    expect(percentualPlanejadoAte(null)).toBeNull();
    expect(percentualPlanejadoAte({ '2026-09': 0 })).toBeNull();
  });
});

describe('distDeBaseline', () => {
  const etapas = [{ id: 't1', inicio: 0, dur: 10, custoReal: 100 }];

  it('usa os % mensais lançados à mão, mesmo sem etapas', () => {
    const distManual = { '2026-01': 40, '2026-02': 60 };
    expect(distDeBaseline({ etapas: [], distManual }, {})).toEqual(distManual);
  });

  it('sem % manuais, calcula pelo retrato das etapas', () => {
    expect(distDeBaseline({ etapas }, {})).toEqual(distDeRetrato(etapas, {}));
    expect(distDeBaseline({ etapas, distManual: {} }, {})).toEqual(distDeRetrato(etapas, {}));
  });

  it('sem nada para comparar, devolve null', () => {
    expect(distDeBaseline(null, {})).toBeNull();
    expect(distDeBaseline({ etapas: [], distManual: {} }, {})).toBeNull();
  });
});
