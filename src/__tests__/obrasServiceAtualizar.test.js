// obrasService.atualizar junta duas correções que nasceram separadas:
// - BUG-016: grava só os campos alterados e devolve a linha atual (`data` é o objeto), que o
//   App usa para atualizar a tela;
// - RLS recusando o UPDATE devolve zero linhas sem erro (PostgREST): sem conferir, a tela dizia
//   "Obra atualizada" e nada mudava no banco.
// O cliente do Supabase é simulado para travar o formato da resposta e a mensagem de permissão.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ chamadas: [], padrao: { data: null, error: null } }));

vi.mock('../services/supabase', () => {
  const fazer = (tabela) => {
    const q = { tabela, ops: [] };
    const proxy = new Proxy(q, {
      get(alvo, prop) {
        if (prop === 'then') return (res, rej) => Promise.resolve(mocks.padrao).then(res, rej);
        return (...args) => { alvo.ops.push([prop, ...args]); return proxy; };
      },
    });
    mocks.chamadas.push(q);
    return proxy;
  };
  // Sem sessão: o registro de auditoria sai cedo e não depende de outro serviço.
  return { supabase: { from: (t) => fazer(t), auth: { getSession: async () => ({ data: { session: null } }) } } };
});
vi.mock('../services/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

import { obrasService } from '../modules/obras/obras.service';
import { friendlyError } from '../utils/friendlyError';

beforeEach(() => { mocks.chamadas.length = 0; mocks.padrao = { data: null, error: null }; });

describe('obrasService.atualizar', () => {
  it('devolve a linha atual como objeto em `data` (o App mescla esse registro na tela)', async () => {
    mocks.padrao = { data: [{ id: 'OB-1', nome: 'Torre Sul', medicao_mes_inicial: '2026-09' }], error: null };
    const r = await obrasService.atualizar('OB-1', { nome: 'Torre Sul' });
    expect(r.error).toBeNull();
    expect(Array.isArray(r.data)).toBe(false);
    expect(r.data).toEqual({ id: 'OB-1', nome: 'Torre Sul', medicao_mes_inicial: '2026-09' });
  });

  it('grava só os campos recebidos, filtra por id e pede a linha de volta', async () => {
    mocks.padrao = { data: [{ id: 'OB-1' }], error: null };
    await obrasService.atualizar('OB-1', { nome: 'Novo nome' });
    const q = mocks.chamadas[0];
    expect(q.tabela).toBe('obras');
    expect(q.ops.find(o => o[0] === 'update')[1]).toEqual({ nome: 'Novo nome' });
    expect(q.ops.find(o => o[0] === 'eq').slice(1)).toEqual(['id', 'OB-1']);
    expect(q.ops.map(o => o[0])).toContain('select');
  });

  it('zero linhas (RLS recusou em silêncio) vira erro de permissão, não sucesso', async () => {
    mocks.padrao = { data: [], error: null };
    const r = await obrasService.atualizar('OB-1', { nome: 'X' });
    expect(r.error).toBeInstanceOf(Error);
    expect(r.error.message).toBe('Sem permissão para alterar esta obra.');
    expect(r.data).toBeNull();
    expect(friendlyError(r.error)).toMatch(/não tem permissão/i);
  });

  it('erro do banco passa intacto', async () => {
    const erroDoBanco = { code: '42501', message: 'new row violates row-level security policy' };
    mocks.padrao = { data: null, error: erroDoBanco };
    const r = await obrasService.atualizar('OB-1', { nome: 'X' });
    expect(r.error).toBe(erroDoBanco);
  });
});
