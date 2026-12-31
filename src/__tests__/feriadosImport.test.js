import { describe, it, expect } from 'vitest';
import { lerDataDaCelula, lerFeriadosDaPlanilha } from '../modules/cronograma/feriadosImportPure';

describe('lerDataDaCelula', () => {
  it('aceita número de série do Excel e texto', () => {
    expect(lerDataDaCelula(46381)).toBe('2026-12-25');
    expect(lerDataDaCelula('25/12/2026')).toBe('2026-12-25');
    expect(lerDataDaCelula('1/1/27')).toBe('2027-01-01');
    expect(lerDataDaCelula('2026-12-25')).toBe('2026-12-25');
  });

  it('recusa data que não existe ou texto solto', () => {
    expect(lerDataDaCelula('31/02/2026')).toBeNull();
    expect(lerDataDaCelula('Natal')).toBeNull();
    expect(lerDataDaCelula('')).toBeNull();
  });
});

describe('lerFeriadosDaPlanilha', () => {
  it('acha as colunas pelo cabeçalho, em qualquer ordem', () => {
    const { novos } = lerFeriadosDaPlanilha([['Descrição', 'Data'], ['Natal', '25/12/2026']]);
    expect(novos).toEqual([{ data: '2026-12-25', descricao: 'Natal' }]);
  });

  it('sem cabeçalho, usa data na primeira coluna', () => {
    expect(lerFeriadosDaPlanilha([['25/12/2026', 'Natal']]).novos).toHaveLength(1);
  });

  it('conta repetidas e aponta as linhas inválidas', () => {
    const r = lerFeriadosDaPlanilha(
      [['Data', 'Descrição'], ['25/12/2026', 'Natal'], ['25/12/2026', 'Natal'], ['01/01/2027', 'Ano Novo'], ['x', 'Erro'], ['07/09/2027', '']],
      [{ data: '2027-01-01', descricao: 'Ano Novo' }],
    );
    expect(r.novos).toHaveLength(1);
    expect(r.repetidas).toBe(2);
    expect(r.invalidas).toEqual([5, 6]);
  });
});
