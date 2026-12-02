import { describe, it, expect } from 'vitest';
import { exigirLinhasGravadas } from '../utils/linhasGravadasPure';
import { friendlyError } from '../utils/friendlyError';

const MSG = 'Sem permissão para alterar este usuário.';

describe('exigirLinhasGravadas (o banco recusou em silêncio = zero linhas)', () => {
  it('devolve o resultado como veio quando alguma linha foi gravada', () => {
    const res = { data: [{ id: 'p-1' }], error: null };
    expect(exigirLinhasGravadas(res, MSG)).toBe(res);
  });

  it('zero linhas sem erro do banco vira erro com a mensagem dada', () => {
    const r = exigirLinhasGravadas({ data: [], error: null }, MSG);
    expect(r.error).toBeInstanceOf(Error);
    expect(r.error.message).toBe(MSG);
    expect(r.data).toBeNull();
  });

  it('data nulo ou ausente também é "nada gravado"', () => {
    expect(exigirLinhasGravadas({ data: null, error: null }, MSG).error.message).toBe(MSG);
    expect(exigirLinhasGravadas({ error: null }, MSG).error.message).toBe(MSG);
  });

  it('erro do banco passa intacto, sem ser trocado pela mensagem de permissão', () => {
    const erroDoBanco = { code: '23503', message: 'violates foreign key constraint' };
    const res = { data: null, error: erroDoBanco };
    expect(exigirLinhasGravadas(res, MSG)).toBe(res);
    expect(exigirLinhasGravadas(res, MSG).error).toBe(erroDoBanco);
  });

  it('mantém os outros campos da resposta (status, count)', () => {
    const r = exigirLinhasGravadas({ data: [], error: null, status: 200, count: null }, MSG);
    expect(r.status).toBe(200);
  });

  it('a mensagem vira "Você não tem permissão" para quem vê o toast', () => {
    const { error } = exigirLinhasGravadas({ data: [], error: null }, 'Sem permissão ou a obra já foi excluída.');
    expect(friendlyError(error)).toMatch(/não tem permissão/i);
  });

  it('resposta vazia (undefined) não quebra', () => {
    expect(exigirLinhasGravadas(undefined, MSG)).toBeUndefined();
  });
});
