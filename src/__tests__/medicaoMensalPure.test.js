// Testes unitários da lógica pura da Medição Mensal.
// Roda em node (sem browser/Supabase). Executar: npm test
import { describe, it, expect } from 'vitest';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import XLSX from 'xlsx-js-style';
import {
  buildItensMedicao, listarTarefasForaDoMes, computeArvoreMedicao, computeTotaisMedicao,
  gruposParaNivel, buildSnapshotFechamento, snapshotDeFechamento, hidratarSnapshot, computeDisciplinaInfo,
  parsePercInput, aceitarDigitacaoPerc, percParaCampo, concluirEdicaoPerc,
  resultadoAbertura, resultadoGravacaoCondicional, MSG_ERRO_CARGA_MEDICAO,
  computeArvoreForaDoMes, computeResumo, validarAbertura, validarFechamento, detectarDefasagem,
  mesesDaMedicao, mesesDoSeletor, avaliarInicioMedicao, mergePercMedido, ordenarPavimentos, chavePavimento, previstoDefasado,
  LIMITE_ANOTACAO, normalizarAnotacao, linhasDaAnotacao,
  PALETA_ANOTACAO, lerAnotacao, escreverAnotacao, textoPuroDaAnotacao, anotacaoTemFormato,
  quebrarRunsEmLinhas, siRicoDoExcel, aplicarTextoRicoNoXlsx,
  linhasPrevistoDefasado, ehDuploCliqueNaLinha, lerMemoriaMedicao, gravarMemoriaMedicao, escolherMesDaMedicao,
  previstoDoRecorte,
} from '../modules/cronograma/medicaoMensalPure';
import { dateToOffset } from '../modules/cronograma/cronogramaDateUtils';

// Hierarquia: 1 ESTRUTURA > 1.1 TERREO > (folhas Forma, Concreto); 2 ESTACAS > folha pav1.
// A folha "FUTURA" não tem fatia no mês de referência — é o caso "fora do mês".
// dd/mm/aaaa
const DATA_BR = /^\d{2}\/\d{2}\/\d{4}$/;

const MES = '2026-07';
const etapas = [
  { id: 'G1', etapa: 'ESTRUTURA', isGroup: true,  nivel: 0, parentId: null, inicio: 850, dur: 30, avanco: 50 },
  { id: 'G2', etapa: 'TERREO',    isGroup: true,  nivel: 1, parentId: 'G1', inicio: 850, dur: 20, avanco: 50 },
  { id: 'A',  etapa: 'Forma',     isGroup: false, nivel: 2, parentId: 'G2', inicio: 850, dur: 10, avanco: 100, custo: 1000 },
  { id: 'B',  etapa: 'Concreto',  isGroup: false, nivel: 2, parentId: 'G2', inicio: 860, dur: 10, avanco: 0,   custo: 1000 },
  { id: 'G3', etapa: 'ESTACAS',   isGroup: true,  nivel: 0, parentId: null, inicio: 855, dur: 5,  avanco: 0 },
  { id: 'C',  etapa: 'pav1',      isGroup: false, nivel: 1, parentId: 'G3', inicio: 855, dur: 5,  avanco: 0,   custo: 500 },
  // custoRealizado (não custo) é o que alimenta o "valor cheio" fora do mês desde a
  // mudança do peso do Avanço Físico para Custo Orçado (valor vinculado + custo real).
  { id: 'F',  etapa: 'FUTURA',    isGroup: false, nivel: 1, parentId: 'G3', inicio: 1200, dur: 5, avanco: 40,  custo: 800, custoRealizado: 800 },
];
const wbsMap = { G1: '1', G2: '1.1', A: '1.1.1', B: '1.1.2', G3: '2', C: '2.1', F: '2.2' };
// Só A, B e C têm fatia no mês; F fica de fora de propósito.
const monthlyDist = {
  A: { [MES]: 1000 },
  B: { [MES]: 1000 },
  C: { [MES]: 500 },
  F: { '2027-01': 800 },
};
const disciplinaInfo = computeDisciplinaInfo(etapas, wbsMap);
const opts = { monthlyDist, wbsMap, disciplinaInfo };

describe('buildItensMedicao', () => {
  it('traz só as folhas com fatia no mês (grupos ficam fora)', () => {
    const itens = buildItensMedicao(etapas, MES, opts);
    expect(itens.map(i => i.id)).toEqual(['A', 'B', 'C']);
    expect(itens.every(i => !i.foraDoMes)).toBe(true);
  });

  it('formata as datas como dd/mm/aaaa e mantém os offsets crus', () => {
    const [a] = buildItensMedicao(etapas, MES, opts);
    expect(a.dataInicio).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(a.dataTermino).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(a.inicioOff).toBe(850);
    expect(typeof a.terminoOff).toBe('number');
  });

  it('usa a fatia do mês como valor do item', () => {
    const itens = buildItensMedicao(etapas, MES, opts);
    expect(itens.find(i => i.id === 'C').valor).toBe(500);
  });

  it('idsExtras traz o item fora do mês com o valor cheio da tarefa', () => {
    const itens = buildItensMedicao(etapas, MES, { ...opts, idsExtras: new Set(['F']) });
    const f = itens.find(i => i.id === 'F');
    expect(f).toBeDefined();
    expect(f.foraDoMes).toBe(true);
    expect(f.valor).toBe(800); // custo cheio, não fatia
  });

  it('valorVinculadoMap soma com o custo real no item fora do mês (Custo Orçado)', () => {
    const itens = buildItensMedicao(etapas, MES, {
      ...opts, idsExtras: new Set(['F']), valorVinculadoMap: { F: 2500 },
    });
    expect(itens.find(i => i.id === 'F').valor).toBe(2500 + 800); // valor vinculado + custo real de F
  });
});

describe('listarTarefasForaDoMes', () => {
  it('traz só as folhas sem fatia no mês, excluindo grupos', () => {
    const candidatas = listarTarefasForaDoMes(etapas, MES, opts);
    expect(candidatas.map(c => c.id)).toEqual(['F']);
  });

  it('traz os campos de exibição da candidata', () => {
    const [f] = listarTarefasForaDoMes(etapas, MES, opts);
    expect(f).toMatchObject({ id: 'F', wbs: '2.2', descricao: 'FUTURA', pavimento: '—', valor: 800 });
  });

  it('valorVinculadoMap soma com o custo real (Custo Orçado)', () => {
    const [f] = listarTarefasForaDoMes(etapas, MES, { ...opts, valorVinculadoMap: { F: 2500 } });
    expect(f.valor).toBe(2500 + 800); // valor vinculado + custo real de F
  });

  it('exclui tarefa cuja fatia é toda no PASSADO (já devia ter sido medida, não é "adiantada")', () => {
    const etapasComPassada = [
      ...etapas,
      { id: 'P', etapa: 'PASSADA', isGroup: false, nivel: 0, parentId: null, inicio: 1, dur: 5, avanco: 100, custo: 900 },
    ];
    const distComPassada = { ...monthlyDist, P: { '2026-01': 900 } }; // antes de MES ('2026-07')
    const candidatas = listarTarefasForaDoMes(etapasComPassada, MES, { ...opts, monthlyDist: distComPassada });
    expect(candidatas.map(c => c.id)).toEqual(['F']); // só a futura, não a passada
  });
});

describe('validarAbertura', () => {
  const wbsAbertura = { P: '9', Q: '9.1', R: '9.2', G: '9.3' };
  // dur: 0 faz taskEnd = inicio (sem caminhar por dias úteis) — isola o teste do
  // calendário de trabalho (feriados/fim de semana), que é estado de módulo mutável.
  const etapasAbertura = [
    { id: 'P', etapa: 'Atrasada',       isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-05-15'), dur: 0, avanco: 40 },
    { id: 'Q', etapa: 'AtrasadaMas100', isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-05-15'), dur: 0, avanco: 100 },
    { id: 'R', etapa: 'DesteMes',       isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-07-15'), dur: 0, avanco: 30 },
    { id: 'G', etapa: 'GrupoAtrasado',  isGroup: true,  nivel: 0, parentId: null, inicio: dateToOffset('2026-05-15'), dur: 0, avanco: 20 },
  ];

  it('bloqueia e lista só a folha com término num mês anterior e avanço < 100', () => {
    const { ok, pendentes } = validarAbertura(etapasAbertura, MES, wbsAbertura);
    expect(ok).toBe(false);
    expect(pendentes.map(p => p.id)).toEqual(['P']);
    expect(pendentes[0]).toMatchObject({ wbs: '9', descricao: 'Atrasada', avanco: 40, terminoMes: '2026-05' });
  });

  it('não bloqueia com avanço 100, término do próprio mês/futuro, ou grupo', () => {
    const { ok, pendentes } = validarAbertura(etapasAbertura.filter(e => e.id !== 'P'), MES, wbsAbertura);
    expect(ok).toBe(true);
    expect(pendentes).toEqual([]);
  });

  it('bloqueia tarefa que começou num mês anterior e segue em 0%, mesmo com término no mês atual/futuro', () => {
    // dur: 30 (dias úteis) garante término bem depois do início — cai em julho (MES) ou
    // depois, então quem pega esta tarefa é só a branch nova (início zerado), não a de término.
    const etapasZeradas = [
      { id: 'Z', etapa: 'NuncaComecou', isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-06-10'), dur: 30, avanco: 0 },
    ];
    const { ok, pendentes } = validarAbertura(etapasZeradas, MES, { Z: '9.4' });
    expect(ok).toBe(false);
    expect(pendentes.map(p => p.id)).toEqual(['Z']);
    expect(pendentes[0]).toMatchObject({ motivo: 'zerada', inicioMes: '2026-06', avanco: 0 });
  });

  it('não bloqueia tarefa em 0% que começa no próprio mês sendo aberto (ou depois)', () => {
    const etapasZeradas = [
      { id: 'Z2', etapa: 'ComecaEsteMes', isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-07-20'), dur: 0, avanco: 0 },
    ];
    const { ok, pendentes } = validarAbertura(etapasZeradas, MES, { Z2: '9.5' });
    expect(ok).toBe(true);
    expect(pendentes).toEqual([]);
  });

  it('bloqueia tarefa com avanço parcial que começou antes do mês sendo aberto e ainda termina nele (ou depois)', () => {
    // dur: 30 (dias úteis) garante término bem depois do início — cai em julho (MES).
    const etapasAtravessa = [
      { id: 'A1', etapa: 'Atravessando', isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-06-20'), dur: 30, avanco: 45 },
    ];
    const { ok, pendentes } = validarAbertura(etapasAtravessa, MES, { A1: '9.6' });
    expect(ok).toBe(false);
    expect(pendentes.map(p => p.id)).toEqual(['A1']);
    expect(pendentes[0]).toMatchObject({ motivo: 'atravessa', avanco: 45, inicioMes: '2026-06' });
  });

  it('bloqueia tarefa 100% executada que começou antes do mês sendo aberto e ainda termina nele (datas desalinhadas)', () => {
    const etapasAtravessa = [
      { id: 'A2', etapa: 'Atravessando100', isGroup: false, nivel: 0, parentId: null, inicio: dateToOffset('2026-06-20'), dur: 30, avanco: 100 },
    ];
    const { ok, pendentes } = validarAbertura(etapasAtravessa, MES, { A2: '9.7' });
    expect(ok).toBe(false);
    expect(pendentes.map(p => p.id)).toEqual(['A2']);
    expect(pendentes[0]).toMatchObject({ motivo: 'atravessa', avanco: 100 });
  });
});

describe('validarFechamento', () => {
  it('bloqueia item com % medido acima do % executado', () => {
    const itens = [{
      id: 'BL2', wbs: '1.2', descricao: 'BL2', percMedido: 100, percExecutado: 46,
      inicioOff: dateToOffset('2026-09-25'), terminoOff: dateToOffset('2026-10-09'),
    }];
    const { ok, violacoes } = validarFechamento(itens);
    expect(ok).toBe(false);
    expect(violacoes).toHaveLength(1);
    expect(violacoes[0]).toMatchObject({ id: 'BL2' });
  });

  it('não bloqueia quando % medido está dentro do % executado', () => {
    const itens = [{
      id: 'OK', wbs: '1.3', descricao: 'OK', percMedido: 50, percExecutado: 50,
      inicioOff: dateToOffset('2026-09-11'), terminoOff: dateToOffset('2026-09-24'),
    }];
    const { ok, violacoes } = validarFechamento(itens);
    expect(ok).toBe(true);
    expect(violacoes).toEqual([]);
  });

  // Tarefa atravessando o mês (início/término em meses diferentes) NÃO bloqueia mais o
  // fechamento — fechar salva o que foi medido até ali; a checagem de cronograma "sujo"
  // atravessando mês virou responsabilidade de validarAbertura (motivo 'atravessa'), que
  // mira o mês sendo ABERTO, não o que está sendo fechado.
  it('não bloqueia tarefa que atravessa mês quando % medido = % executado, mesmo com datas em meses diferentes', () => {
    const itens = [{
      id: 'BL2', wbs: '1.2', descricao: 'BL2', percMedido: 100, percExecutado: 100,
      inicioOff: dateToOffset('2026-09-25'), terminoOff: dateToOffset('2026-10-09'),
    }];
    const { ok, violacoes } = validarFechamento(itens);
    expect(ok).toBe(true);
    expect(violacoes).toEqual([]);
  });
});

describe('computeArvoreMedicao', () => {
  const itens = buildItensMedicao(etapas, MES, opts);
  const base = itens.reduce((s, i) => s + i.valor, 0); // 2500

  it('monta a hierarquia real, na ordem do cronograma', () => {
    const linhas = computeArvoreMedicao(itens, etapas, base);
    expect(linhas.map(l => `${l.tipo}:${l.descricao}`)).toEqual([
      'grupo:ESTRUTURA', 'grupo:TERREO', 'item:Forma', 'item:Concreto',
      'grupo:ESTACAS', 'item:pav1',
    ]);
  });

  it('preserva o nível de cada linha (base da indentação)', () => {
    const linhas = computeArvoreMedicao(itens, etapas, base);
    expect(linhas.map(l => l.nivel)).toEqual([0, 1, 2, 2, 0, 1]);
  });

  it('omite grupo sem nenhuma folha medível dentro', () => {
    const soC = itens.filter(i => i.id === 'C');
    const linhas = computeArvoreMedicao(soC, etapas, base);
    expect(linhas.map(l => l.descricao)).toEqual(['ESTACAS', 'pav1']);
  });

  it('agrega no grupo por média ponderada de valor', () => {
    const linhas = computeArvoreMedicao(itens, etapas, base);
    const terreo = linhas.find(l => l.descricao === 'TERREO');
    expect(terreo.valor).toBe(2000);
    expect(terreo.exec).toBe(50); // (1000*100 + 1000*0) / 2000
  });

  it('grupo recolhido esconde toda a descendência, em qualquer profundidade', () => {
    const linhas = computeArvoreMedicao(itens, etapas, base, new Set(['G1']));
    expect(linhas.map(l => l.descricao)).toEqual(['ESTRUTURA', 'ESTACAS', 'pav1']);
    expect(linhas.find(l => l.descricao === 'ESTRUTURA').colapsado).toBe(true);
  });

  it('devolve vazio sem itens', () => {
    expect(computeArvoreMedicao([], etapas, 0)).toEqual([]);
  });

  it('peso do grupo ignora o item fora do mês, mas o valor bruto o inclui', () => {
    // F (800, fora do mês) fica sob ESTACAS, junto de C (500, previsto).
    const comExtra = buildItensMedicao(etapas, MES, { ...opts, idsExtras: new Set(['F']) });
    const linhas = computeArvoreMedicao(comExtra, etapas, base);
    const estacas = linhas.find(l => l.descricao === 'ESTACAS');
    expect(estacas.valorPrevisto).toBe(500);                    // só o do mês
    expect(estacas.valor).toBe(1300);                           // 500 + 800
    expect(estacas.peso).toBeCloseTo((500 / base) * 100, 5);    // peso sem o extra
  });

  it('valor medido do grupo é igual à soma do líquido dos filhos', () => {
    const linhas = computeArvoreMedicao(itens, etapas, base);
    const terreo = linhas.find(l => l.descricao === 'TERREO');
    const filhos = itens.filter(i => ['A', 'B'].includes(i.id));
    const somaFilhos = filhos.reduce((s, i) => s + (i.valor * i.percMedido) / 100, 0);
    expect((terreo.valor * terreo.med) / 100).toBeCloseTo(somaFilhos, 5);
  });
});

describe('gruposParaNivel', () => {
  const itens = buildItensMedicao(etapas, MES, opts);
  const linhas = computeArvoreMedicao(itens, etapas, 2500);

  it('nível 0 expande tudo', () => {
    expect(gruposParaNivel(linhas, 0).size).toBe(0);
  });
  it('nível 1 recolhe a partir da raiz', () => {
    expect([...gruposParaNivel(linhas, 1)].sort()).toEqual(['G1', 'G2', 'G3']);
  });
  it('nível 2 mantém a raiz aberta', () => {
    expect([...gruposParaNivel(linhas, 2)]).toEqual(['G2']);
  });
});

describe('computeTotaisMedicao', () => {
  it('itens fora do mês somam ao realizado, não ao previsto', () => {
    const doMes = buildItensMedicao(etapas, MES, opts);
    const base = doMes.reduce((s, i) => s + i.valor, 0); // 2500 = previsto do mês

    const semExtra = computeTotaisMedicao(doMes, base);
    expect(semExtra.exec).toBeCloseTo(40, 5); // (1000*100)/2500

    // Com o item fora do mês: mesmo denominador, numerador maior.
    const comExtra = buildItensMedicao(etapas, MES, { ...opts, idsExtras: new Set(['F']) });
    const totais = computeTotaisMedicao(comExtra, base);
    expect(totais.exec).toBeCloseTo(40 + (800 * 40) / 2500, 5);
    expect(totais.exec).toBeGreaterThan(semExtra.exec);
    expect(totais.qtd).toBe(4);
  });

  it('deixa o percentual passar de 100 quando se produziu além do previsto', () => {
    const itens = [
      { id: 'X', valor: 1000, percExecutado: 100, percMedido: 100, foraDoMes: false },
      { id: 'Y', valor: 500, percExecutado: 100, percMedido: 100, foraDoMes: true },
    ];
    expect(computeTotaisMedicao(itens, 1000).exec).toBeCloseTo(150, 5);
  });

  // O peso é participação no PREVISTO, então o item fora do mês não pode entrar nele —
  // era o que fazia o total mostrar 129,6% em vez de 100%.
  it('peso do total fica em 100% mesmo com itens fora do mês', () => {
    const itens = [
      { id: 'X', valor: 1000, percExecutado: 100, percMedido: 100, foraDoMes: false },
      { id: 'Y', valor: 500, percExecutado: 100, percMedido: 100, foraDoMes: true },
    ];
    const t = computeTotaisMedicao(itens, 1000);
    expect(t.peso).toBeCloseTo(100, 5);
    expect(t.valorPrevisto).toBe(1000); // sem o extra
    expect(t.valor).toBe(1500);         // com o extra (base da coluna "a medir")
  });

  it('valorAMedir soma o líquido de todos, inclusive os extras', () => {
    const itens = [
      { id: 'X', valor: 1000, percExecutado: 100, percMedido: 50, foraDoMes: false },
      { id: 'Y', valor: 500, percExecutado: 100, percMedido: 100, foraDoMes: true },
    ];
    expect(computeTotaisMedicao(itens, 1000).valorAMedir).toBeCloseTo(1000, 5);
  });
});

describe('buildSnapshotFechamento', () => {
  it('congela totais, o previsto (mes e acumulado) já vindo da abertura, e os campos de cada item', () => {
    const itens = buildItensMedicao(etapas, MES, opts);
    const totais = computeTotaisMedicao(itens, 2500);
    const snap = buildSnapshotFechamento(itens, totais, { percPrevisto: 12.5, percPrevistoAcumulado: 40 });
    expect(snap.valorTotalMedido).toBe(totais.valorAMedir);
    expect(snap.percMedido).toBe(totais.med);
    expect(snap.percPrevisto).toBe(12.5);
    expect(snap.percPrevistoAcumulado).toBe(40);
    expect(snap.itens).toHaveLength(3);
    // Congela também os campos de exibição, senão a tela de uma medição fechada
    // precisaria voltar ao cronograma para montar a árvore e as datas.
    expect(Object.keys(snap.itens[0]).sort()).toEqual([
      'dataInicio', 'dataTermino', 'descricao', 'duracaoDias', 'foraDoMes', 'id',
      'nivel', 'parentId', 'pavimento', 'percExecutado', 'percMedido', 'valor', 'wbs',
    ]);
  });

  it('congela a observação quando o item tem uma, e não grava a chave quando não tem', () => {
    const itens = buildItensMedicao(etapas, MES, opts).map(i => (i.id === 'A' ? { ...i, observacao: 'Aguardando material' } : i));
    const totais = computeTotaisMedicao(itens, 2500);
    const snap = buildSnapshotFechamento(itens, totais);
    expect(snap.itens.find(i => i.id === 'A').observacao).toBe('Aguardando material');
    expect(snap.itens.find(i => i.id === 'B')).not.toHaveProperty('observacao');
  });
});

// BUG-019 e BUG-020: abrir o mês e gravar a lista eram upsert/UPDATE sem condição e podiam
// sobrescrever o rascunho de outro aparelho (ou o que existe quando a leitura falhou).
describe('resultadoAbertura (INSERT que abre o mês)', () => {
  it('sucesso com a linha criada', () => {
    expect(resultadoAbertura({ data: { id: 1 }, error: null })).toBe('ok');
  });
  it('UNIQUE violada (23505): o mês já existe, não sobrescreve', () => {
    expect(resultadoAbertura({ data: null, error: { code: '23505', message: 'duplicate key value' } })).toBe('ja_existe');
  });
  it('qualquer outro erro é erro, sem dizer que o mês já existe', () => {
    expect(resultadoAbertura({ data: null, error: { code: '42501', message: 'RLS' } })).toBe('erro');
    expect(resultadoAbertura({ data: null, error: { message: 'Failed to fetch' } })).toBe('erro');
  });
  it('resposta vazia (sem linha e sem erro) não conta como aberta', () => {
    expect(resultadoAbertura({ data: null, error: null })).toBe('erro');
    expect(resultadoAbertura(undefined)).toBe('erro');
  });
});

describe('resultadoGravacaoCondicional (UPDATE ... where updated_at = esperado)', () => {
  it('linha devolvida: gravou', () => {
    expect(resultadoGravacaoCondicional({ data: { id: 1, updated_at: 'x' }, error: null })).toBe('ok');
  });
  it('sem erro e sem linha: outra gravação veio no meio (conflito), nada foi sobrescrito', () => {
    expect(resultadoGravacaoCondicional({ data: null, error: null })).toBe('conflito');
  });
  it('erro tem prioridade sobre qualquer dado', () => {
    expect(resultadoGravacaoCondicional({ data: null, error: { message: 'x' } })).toBe('erro');
    expect(resultadoGravacaoCondicional({ data: { id: 1 }, error: { message: 'x' } })).toBe('erro');
  });
});

describe('mensagem de erro de carga da medição', () => {
  it('avisa que nada foi alterado e que a abertura está bloqueada', () => {
    expect(MSG_ERRO_CARGA_MEDICAO).toMatch(/Nada foi alterado/);
    expect(MSG_ERRO_CARGA_MEDICAO).toMatch(/bloqueada/);
  });
});

// BUG-009: o campo "% medido" convertia a cada tecla: o separador sumia ("5,5" virava 55,
// "33,3" virava 100) e cada passo intermediário entrava na fila de envio.
describe('parsePercInput', () => {
  it('aceita vírgula e ponto, com até duas casas', () => {
    expect(parsePercInput('33,3')).toBe(33.3);
    expect(parsePercInput('33.3')).toBe(33.3);
    expect(parsePercInput('5,5')).toBe(5.5);
    expect(parsePercInput('45.55')).toBe(45.55);
  });
  it('limita a 0-100 e arredonda a duas casas', () => {
    expect(parsePercInput('150')).toBe(100);
    expect(parsePercInput('-5')).toBe(5); // o sinal é descartado como lixo (e o campo nem deixa digitar "-")
    expect(parsePercInput('33,333')).toBe(33.33);
    expect(parsePercInput('99,999')).toBe(100);
  });
  it('vazio, lixo e separador solto viram 0 ou o inteiro', () => {
    expect(parsePercInput('')).toBe(0);
    expect(parsePercInput('abc')).toBe(0);
    expect(parsePercInput('33,')).toBe(33);
    expect(parsePercInput(',5')).toBe(0.5);
    expect(parsePercInput(33.3)).toBe(33.3); // alterarMedido recebe o número final
  });
});

describe('digitação do campo % medido', () => {
  // Simula o campo: cada tecla passa por aceitarDigitacaoPerc com o texto atual.
  const digitar = (teclas, inicial = '') => {
    let texto = inicial;
    const passos = [];
    for (const t of teclas) { texto = aceitarDigitacaoPerc(texto + t, texto); passos.push(texto); }
    return { texto, passos };
  };

  it('"33,3" mantém o separador em todos os passos (antes: 3, 33, 33, 100)', () => {
    const { texto, passos } = digitar(['3', '3', ',', '3']);
    expect(passos).toEqual(['3', '33', '33,', '33,3']);
    expect(parsePercInput(texto)).toBe(33.3);
  });

  it('"5,5" vira 5,5 (antes: 5, 5, 55) e "45.5" vira 45,5 (antes: 45, 45, 100)', () => {
    expect(parsePercInput(digitar(['5', ',', '5']).texto)).toBe(5.5);
    expect(parsePercInput(digitar(['4', '5', '.', '5']).texto)).toBe(45.5);
  });

  it('recusa a tecla que não forma um percentual válido e mantém o texto', () => {
    expect(digitar(['1', '0', '0', '0']).texto).toBe('100');        // 4º dígito inteiro
    expect(digitar(['3', ',', '3', '3', '3']).texto).toBe('3,33'); // 3ª casa decimal
    expect(digitar(['a', '1', 'b']).texto).toBe('1');               // letras
    expect(digitar(['1', ',', ',']).texto).toBe('1,');              // dois separadores
    expect(digitar(['-', '5']).texto).toBe('5');                    // sinal
  });

  it('apagar tudo é aceito (o campo fica vazio até concluir)', () => {
    expect(aceitarDigitacaoPerc('', '7')).toBe('');
  });

  it('150 digitado é aceito no campo e limitado a 100 só ao concluir', () => {
    const { texto } = digitar(['1', '5', '0']);
    expect(texto).toBe('150');
    expect(concluirEdicaoPerc(texto, '0')).toEqual({ registrar: true, valor: 100 });
  });
});

describe('percParaCampo', () => {
  it('mostra em pt-BR, sem zeros à direita', () => {
    expect(percParaCampo(33.3)).toBe('33,3');
    expect(percParaCampo(5)).toBe('5');
    expect(percParaCampo(0)).toBe('0');
    expect(percParaCampo(12.5)).toBe('12,5');
    expect(percParaCampo(33.333)).toBe('33,33');
  });
  it('valor ausente ou inválido vira vazio', () => {
    expect(percParaCampo(undefined)).toBe('');
    expect(percParaCampo(NaN)).toBe('');
  });
});

describe('concluirEdicaoPerc', () => {
  it('entrar e sair sem digitar não registra (não marca "visto")', () => {
    expect(concluirEdicaoPerc('33,3', '33,3')).toEqual({ registrar: false, valor: null });
  });
  it('registra uma vez, com o número final', () => {
    expect(concluirEdicaoPerc('33,3', '0')).toEqual({ registrar: true, valor: 33.3 });
  });
  it('apagar o campo conta como 0 digitado (visto)', () => {
    expect(concluirEdicaoPerc('', '40')).toEqual({ registrar: true, valor: 0 });
  });
  it('separador solto ao sair vale o inteiro', () => {
    expect(concluirEdicaoPerc('33,', '0')).toEqual({ registrar: true, valor: 33 });
  });
});

// BUG-008: fechar com busca/pavimento ativos congelava valorTotalMedido e percMedido só das
// linhas visíveis, mas os itens do snapshot iam inteiros (o mesmo documento com dois valores).
describe('snapshotDeFechamento', () => {
  const medidos = () => buildItensMedicao(etapas, MES, opts).map(i => ({
    ...i, percMedido: { A: 100, B: 0, C: 50 }[i.id],
  }));
  const valorMedidoDe = (itens) => itens.reduce((s, i) => s + (i.valor * i.percMedido) / 100, 0);

  it('congela o total do mês inteiro e ele bate com a soma dos itens congelados', () => {
    const snap = snapshotDeFechamento(medidos());
    expect(snap.itens).toHaveLength(3);
    expect(snap.valorTotalMedido).toBeCloseTo(1250, 5); // 1000 (A) + 250 (C)
    expect(snap.valorTotalMedido).toBeCloseTo(valorMedidoDe(snap.itens), 5);
    expect(snap.percMedido).toBeCloseTo(50, 5);         // 1250 / 2500
  });

  it('o total do fechamento não muda com o filtro da tela', () => {
    const todos = medidos();
    const soPavimentoC = todos.filter(i => i.id === 'C'); // o que sobra com busca/pavimento ativos
    const doFiltro = computeTotaisMedicao(soPavimentoC, 2500);
    // Comportamento antigo: totais do subconjunto + itens inteiros = documento incoerente.
    const antigo = buildSnapshotFechamento(todos, doFiltro);
    expect(antigo.valorTotalMedido).toBeCloseTo(250, 5);
    expect(antigo.itens).toHaveLength(3);
    // Agora: não há como passar o total filtrado, o snapshot sai com o total cheio.
    expect(snapshotDeFechamento(todos).valorTotalMedido).toBeCloseTo(1250, 5);
  });

  it('item fora do mês entra no medido, mas não no denominador do %', () => {
    const comExtra = buildItensMedicao(etapas, MES, { ...opts, idsExtras: new Set(['F']) })
      .map(i => ({ ...i, percMedido: { A: 100, B: 0, C: 50, F: 40 }[i.id] }));
    const snap = snapshotDeFechamento(comExtra);
    expect(snap.itens).toHaveLength(4);
    expect(snap.valorTotalMedido).toBeCloseTo(1250 + 320, 5); // + 800 x 40%
    expect(snap.percMedido).toBeCloseTo(((1000 * 100 + 500 * 50 + 800 * 40) / 2500), 5);
  });

  it('repassa o previsto congelado na abertura', () => {
    const snap = snapshotDeFechamento(medidos(), { percPrevisto: 12.5, percPrevistoAcumulado: 40 });
    expect(snap.percPrevisto).toBe(12.5);
    expect(snap.percPrevistoAcumulado).toBe(40);
  });

  it('lista vazia fecha com zero, sem dividir por zero', () => {
    const snap = snapshotDeFechamento([]);
    expect(snap.valorTotalMedido).toBe(0);
    expect(snap.percMedido).toBe(0);
    expect(snap.itens).toEqual([]);
  });
});

describe('hidratarSnapshot', () => {
  const itens = buildItensMedicao(etapas, MES, opts);
  const totais = computeTotaisMedicao(itens, 2500);
  const snap = buildSnapshotFechamento(itens, totais);

  it('reconstrói as linhas sem depender do cronograma', () => {
    const linhas = hidratarSnapshot(snap.itens, [], { wbsMap, disciplinaInfo });
    expect(linhas.map(l => l.id)).toEqual(['A', 'B', 'C']);
    expect(linhas[0].descricao).toBe('Forma');
    expect(linhas[0].dataInicio).toMatch(DATA_BR);
  });

  it('mantém os valores congelados mesmo se o cronograma mudar', () => {
    const etapasMudadas = etapas.map(e => (e.id === 'A' ? { ...e, custo: 999999, avanco: 0 } : e));
    const linhas = hidratarSnapshot(snap.itens, etapasMudadas, { wbsMap, disciplinaInfo });
    const a = linhas.find(l => l.id === 'A');
    expect(a.valor).toBe(1000);        // fatia congelada, não o custo novo
    expect(a.percExecutado).toBe(100); // avanço congelado, não o zerado
  });

  it('cai no cronograma só para os campos de exibição de snapshots antigos', () => {
    const antigo = [{ id: 'A', wbs: '1.1.1', descricao: 'Forma', pavimento: '—', valor: 1000, foraDoMes: false, percExecutado: 100, percMedido: 100 }];
    const [linha] = hidratarSnapshot(antigo, etapas, { wbsMap, disciplinaInfo });
    expect(linha.nivel).toBe(2);                                  // veio do cronograma
    expect(linha.dataInicio).toMatch(DATA_BR); // idem
    expect(linha.valor).toBe(1000);                               // financeiro segue do snapshot
  });

  it('devolve vazio sem itens', () => {
    expect(hidratarSnapshot([], etapas)).toEqual([]);
    expect(hidratarSnapshot(null, etapas)).toEqual([]);
  });

  it('mantém a observação congelada, ou string vazia quando o item não tem', () => {
    const itensComNota = buildItensMedicao(etapas, MES, opts).map(i => (i.id === 'A' ? { ...i, observacao: 'Aguardando material' } : i));
    const totaisComNota = computeTotaisMedicao(itensComNota, 2500);
    const snapComNota = buildSnapshotFechamento(itensComNota, totaisComNota);
    const linhas = hidratarSnapshot(snapComNota.itens, [], { wbsMap, disciplinaInfo });
    expect(linhas.find(l => l.id === 'A').observacao).toBe('Aguardando material');
    expect(linhas.find(l => l.id === 'B').observacao).toBe('');
  });
});

describe('computeResumo', () => {
  const monthlyTotals = { '2026-06': 1000, '2026-07': 2000, '2026-08': 1000 }; // valorObra = 4000
  const mesRefKey = '2026-07';

  it('metaProgramada e previstoAcumulado vêm só de monthlyTotals', () => {
    const r = computeResumo({ monthlyTotals, mesRefKey });
    expect(r.valorObra).toBe(4000);
    expect(r.metaProgramada).toBeCloseTo((2000 / 4000) * 100, 5); // só o mês de referência
    expect(r.previstoAcumulado).toBeCloseTo((3000 / 4000) * 100, 5); // jun+jul, 75%
  });

  it('executadoAcumulado soma o previsto (mesma base do Uso da Tarefa) até o mês ANTERIOR, sem valorMedidoMes', () => {
    const r = computeResumo({ monthlyTotals, mesRefKey });
    expect(r.executadoMesPct).toBe(0);
    expect(r.executadoAcumulado).toBeCloseTo((1000 / 4000) * 100, 5); // só jun, mês anterior a jul: 25%
  });

  it('executadoMesPct é o valor medido em R$ como fração da OBRA INTEIRA, não do mês', () => {
    const r = computeResumo({ monthlyTotals, mesRefKey, valorMedidoMes: 1600 });
    expect(r.executadoMesPct).toBeCloseTo((1600 / 4000) * 100, 5); // 40% da obra, não do mês (2000)
  });

  it('executadoAcumulado soma o previsto do mês anterior + executadoMesPct, sem dividir de novo', () => {
    const r = computeResumo({ monthlyTotals, mesRefKey, valorMedidoMes: 1600 });
    expect(r.executadoAcumulado).toBeCloseTo(25 + 40, 5); // 25% (mês anterior) + 40% (executado do mês)
  });

  it('no primeiro mês do cronograma (sem mês anterior), executadoAcumulado é só o executadoMesPct', () => {
    const r = computeResumo({ monthlyTotals, mesRefKey: '2026-06', valorMedidoMes: 1200 });
    expect(r.executadoAcumulado).toBeCloseTo(r.executadoMesPct, 5);
  });

  it('sem valor total da obra, tudo fica zero mesmo com valorMedidoMes preenchido (sem dividir por zero)', () => {
    const r = computeResumo({ monthlyTotals: {}, mesRefKey, valorMedidoMes: 500 });
    expect(r).toEqual({ valorObra: 0, metaProgramada: 0, previstoAcumulado: 0, executadoMesPct: 0, executadoAcumulado: 0 });
  });
});

describe('computeArvoreForaDoMes', () => {
  it('injeta só os grupos ancestrais das candidatas, na ordem do cronograma', () => {
    const candidatas = listarTarefasForaDoMes(etapas, MES, opts); // só F, sob ESTACAS
    const linhas = computeArvoreForaDoMes(candidatas, etapas);
    expect(linhas.map(l => `${l.tipo}:${l.descricao}`)).toEqual(['grupo:ESTACAS', 'item:FUTURA']);
  });

  it('sobe por mais de um nível de grupo', () => {
    const etapasAninhadas = [
      { id: 'P1', etapa: 'TORRE', isGroup: true, nivel: 0, parentId: null },
      { id: 'P2', etapa: 'PAV 2', isGroup: true, nivel: 1, parentId: 'P1' },
      { id: 'L1', etapa: 'Alvenaria', isGroup: false, nivel: 2, parentId: 'P2' },
    ];
    const candidatas = [{ id: 'L1', wbs: '1.1.1', descricao: 'Alvenaria', disciplina: 'TORRE', pavimento: '—', valor: 100 }];
    const linhas = computeArvoreForaDoMes(candidatas, etapasAninhadas);
    expect(linhas.map(l => `${l.tipo}:${l.descricao}:${l.nivel}`)).toEqual([
      'grupo:TORRE:0', 'grupo:PAV 2:1', 'item:Alvenaria:2',
    ]);
  });

  it('omite grupo sem nenhuma candidata dentro', () => {
    const candidatas = listarTarefasForaDoMes(etapas, MES, opts).filter(c => c.id !== 'F');
    expect(computeArvoreForaDoMes(candidatas, etapas)).toEqual([]);
  });

  it('devolve vazio sem candidatas', () => {
    expect(computeArvoreForaDoMes([], etapas)).toEqual([]);
  });
});

describe('detectarDefasagem', () => {
  // Snapshot congelado no formato real (buildSnapshotFechamento também usa os mesmos
  // nomes de campo que buildItensMedicao — dataInicio/dataTermino/duracaoDias/valor/
  // percExecutado), pra comparar exatamente como a tela faz.
  const congelarAgora = (etapasAlvo, mesAlvo, optsAlvo) => buildItensMedicao(etapasAlvo, mesAlvo, optsAlvo);

  it('sem nenhuma mudança no cronograma, devolve vazio', () => {
    const congelado = congelarAgora(etapas, MES, opts);
    expect(detectarDefasagem(congelado, etapas, MES, opts)).toEqual([]);
  });

  it('tarefa com duração/data diferente entra como "alterado", com os campos que mudaram', () => {
    const congelado = congelarAgora(etapas, MES, opts);
    const etapasEditadas = etapas.map(e => (e.id === 'A' ? { ...e, dur: 20 } : e)); // A: 10 -> 20 dias
    const resultado = detectarDefasagem(congelado, etapasEditadas, MES, opts);
    expect(resultado).toHaveLength(1);
    expect(resultado[0]).toMatchObject({ id: 'A', tipo: 'alterado' });
    expect(resultado[0].campos).toEqual(expect.arrayContaining(['dataTermino', 'duracaoDias']));
  });

  it('tarefa que saiu do mês (monthlyDist não bate mais) entra como "removido"', () => {
    const congelado = congelarAgora(etapas, MES, opts);
    // B deixou de ter fatia no mês de referência — como se o cronograma tivesse mudado o
    // bastante pra ela sair do período (mesma fonte que buildItensMedicao já usa: noMes).
    const monthlyDistSemB = { ...monthlyDist, B: {} };
    const resultado = detectarDefasagem(congelado, etapas, MES, { ...opts, monthlyDist: monthlyDistSemB });
    expect(resultado).toEqual([{ id: 'B', wbs: wbsMap.B, descricao: 'Concreto', tipo: 'removido' }]);
  });

  it('tarefa nova no mês (passou a ter fatia) entra como "novo"', () => {
    // Congela só A e B (como se C ainda não tivesse fatia no mês na época do fechamento).
    const congelado = congelarAgora(etapas, MES, { ...opts, monthlyDist: { A: monthlyDist.A, B: monthlyDist.B } });
    const resultado = detectarDefasagem(congelado, etapas, MES, opts); // opts já tem C no mês
    expect(resultado).toEqual([{ id: 'C', wbs: wbsMap.C, descricao: 'pav1', tipo: 'novo' }]);
  });

  it('sem itens congelados (medição vazia), devolve vazio sem quebrar', () => {
    expect(detectarDefasagem([], etapas, MES, opts)).toEqual([]);
    expect(detectarDefasagem(null, etapas, MES, opts)).toEqual([]);
  });
});

describe('mesesDaMedicao', () => {
  const months = [{ key: '2026-07' }, { key: '2026-08' }, { key: '2026-09' }, { key: '2026-10' }];

  it('sem mês inicial devolve o cronograma inteiro', () => {
    expect(mesesDaMedicao(months, null)).toEqual(months);
  });

  it('corta os meses antes do mês inicial (lançamento retroativo)', () => {
    expect(mesesDaMedicao(months, '2026-09').map(m => m.key)).toEqual(['2026-09', '2026-10']);
  });
});

describe('mesesDoSeletor: meses antes do início não aparecem na lista', () => {
  const months = [{ key: '2026-07' }, { key: '2026-08' }, { key: '2026-09' }, { key: '2026-10' }];
  const keys = (l) => l.map(m => m.key);

  it('sem mês inicial lista o cronograma inteiro', () => {
    expect(mesesDoSeletor(months, null)).toEqual(months);
    expect(mesesDoSeletor(months, '', { '2026-07': 'rascunho' })).toEqual(months);
  });

  it('com mês inicial, tira os anteriores e mantém ele e os seguintes', () => {
    expect(keys(mesesDoSeletor(months, '2026-09'))).toEqual(['2026-09', '2026-10']);
    expect(keys(mesesDoSeletor(months, '2026-07'))).toEqual(['2026-07', '2026-08', '2026-09', '2026-10']);
  });

  it('mês anterior ao início que já tem medição continua na lista (registro não fica sem acesso)', () => {
    expect(keys(mesesDoSeletor(months, '2026-09', { '2026-08': 'fechada' }))).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(keys(mesesDoSeletor(months, '2026-10', { '2026-07': 'aprovada', '2026-09': 'rascunho' }))).toEqual(['2026-07', '2026-09', '2026-10']);
  });

  it('não altera a cadeia de aprovação (mesesDaMedicao) nem a lista recebida', () => {
    const copia = [...months];
    mesesDoSeletor(months, '2026-09', { '2026-08': 'fechada' });
    expect(months).toEqual(copia);
    expect(keys(mesesDaMedicao(months, '2026-09'))).toEqual(['2026-09', '2026-10']);
  });
});

describe('avaliarInicioMedicao: o que impede de mudar o início da medição', () => {
  // Cronograma de jan a abr/2026; o caso real da obra PULSE tinha uma medição aberta em
  // set/2025, mês que o cronograma atual não tem mais.
  const months = [{ key: '2026-01' }, { key: '2026-02' }, { key: '2026-03' }, { key: '2026-04' }];
  const orfa = { mes_referencia: '2025-09', status: 'rascunho' };
  const meses = (l) => l.map(m => m.mes);

  it('sem nenhuma medição, nada impede em nenhuma escolha', () => {
    expect(avaliarInicioMedicao({ escolha: '', mesInicial: null, mesesComMedicao: [], months }).impedem).toEqual([]);
    expect(avaliarInicioMedicao({ escolha: '2026-03', mesInicial: null, mesesComMedicao: [], months }).impedem).toEqual([]);
  });

  it('não bloqueia quando a escolha é o que já vale (sem mudança), mesmo com medição na obra', () => {
    // Era o aviso vermelho falso: o modal abre em "Primeiro mês do cronograma" (início null) e
    // a obra tem medição, mas nada está sendo alterado.
    const r = avaliarInicioMedicao({ escolha: '', mesInicial: null, mesesComMedicao: [orfa], months });
    expect(r.semMudanca).toBe(true);
    expect(r.impedem).toEqual([]);
    expect(r.voltandoAoCronograma).toBe(false);
    const r2 = avaliarInicioMedicao({ escolha: '2026-02', mesInicial: '2026-02', mesesComMedicao: [{ mes_referencia: '2026-02', status: 'fechada' }], months });
    expect(r2.semMudanca).toBe(true);
    expect(r2.impedem).toEqual([]);
  });

  it('proteção mantida: início num mês bloqueia se existe medição ANTES dele', () => {
    const l = [{ mes_referencia: '2026-01', status: 'fechada' }, { mes_referencia: '2026-03', status: 'rascunho' }];
    expect(meses(avaliarInicioMedicao({ escolha: '2026-02', mesInicial: null, mesesComMedicao: l, months }).impedem)).toEqual(['2026-01']);
    expect(meses(avaliarInicioMedicao({ escolha: '2026-04', mesInicial: null, mesesComMedicao: l, months }).impedem)).toEqual(['2026-01', '2026-03']);
  });

  it('medição no próprio mês escolhido ou depois dele não impede', () => {
    const l = [{ mes_referencia: '2026-02', status: 'rascunho' }, { mes_referencia: '2026-03', status: 'aprovada' }];
    expect(avaliarInicioMedicao({ escolha: '2026-02', mesInicial: null, mesesComMedicao: l, months }).impedem).toEqual([]);
  });

  it('proteção mantida: voltar ao primeiro mês do cronograma bloqueia se há qualquer medição', () => {
    const l = [{ mes_referencia: '2026-03', status: 'rascunho' }];
    const r = avaliarInicioMedicao({ escolha: '', mesInicial: '2026-03', mesesComMedicao: l, months });
    expect(r.voltandoAoCronograma).toBe(true);
    expect(meses(r.impedem)).toEqual(['2026-03']);
    // sem medição nenhuma, voltar é livre
    expect(avaliarInicioMedicao({ escolha: '', mesInicial: '2026-03', mesesComMedicao: [], months }).impedem).toEqual([]);
  });

  it('o caso da PULSE: medição só em mês fora do cronograma é nomeada, e continua impedindo (a RPC conta toda linha)', () => {
    const r = avaliarInicioMedicao({ escolha: '2026-03', mesInicial: null, mesesComMedicao: [orfa], months });
    expect(r.impedem).toEqual([{ mes: '2025-09', status: 'rascunho', foraDoCronograma: true }]);
    expect(meses(r.foraDoCronograma)).toEqual(['2025-09']);
  });

  it('foraDoCronograma lista só os meses sem correspondência no cronograma, em ordem', () => {
    const l = [
      { mes_referencia: '2026-02', status: 'fechada' },
      { mes_referencia: '2027-05', status: 'rascunho' },
      { mes_referencia: '2025-09', status: 'rascunho' },
    ];
    const r = avaliarInicioMedicao({ escolha: '', mesInicial: null, mesesComMedicao: l, months });
    expect(meses(r.foraDoCronograma)).toEqual(['2025-09', '2027-05']);
  });

  it('não depende da ordem em que o banco devolveu os meses e não altera a lista recebida', () => {
    const l = [{ mes_referencia: '2026-03', status: 'fechada' }, { mes_referencia: '2026-01', status: 'fechada' }];
    const copia = [...l];
    const r = avaliarInicioMedicao({ escolha: '2026-04', mesInicial: null, mesesComMedicao: l, months });
    expect(meses(r.impedem)).toEqual(['2026-01', '2026-03']);
    expect(l).toEqual(copia);
  });

  it('tolera lista ainda não carregada (sem argumentos opcionais)', () => {
    expect(avaliarInicioMedicao({ escolha: '2026-02', mesInicial: null })).toEqual({
      semMudanca: false, impedem: [], voltandoAoCronograma: false, foraDoCronograma: [],
    });
  });
});

describe('ordenarPavimentos', () => {
  it('segue a ordem de cadastro, não a alfabética', () => {
    const cadastro = ['Subsolo 1', 'Térreo', '1º tipo', '2º tipo', '10º tipo'];
    const usados = ['10º tipo', '1º tipo', 'Térreo', 'Subsolo 1', '2º tipo'];
    expect(ordenarPavimentos(usados, cadastro)).toEqual(cadastro);
  });

  it('só devolve os que as tarefas usam', () => {
    expect(ordenarPavimentos(['Térreo'], ['Subsolo 1', 'Térreo', 'Cobertura'])).toEqual(['Térreo']);
  });

  it('põe os não cadastrados depois, em ordem natural, e o "—" por último', () => {
    const usados = ['—', '10º tipo', '2º tipo', 'Térreo'];
    expect(ordenarPavimentos(usados, ['Térreo'])).toEqual(['Térreo', '2º tipo', '10º tipo', '—']);
  });

  it('nome da tarefa igual ao cadastrado (espaço nas pontas, maiúscula) não repete: prevalece o cadastro', () => {
    const cadastro = ['subsolo 1', 'PUC', '1° tipo/puc', 'garagem elevada'];
    const usados = [' subsolo 1', ' puc', '1° tipo/puc', ' 1° tipo/puc', 'garagem  elevada', 'subsolo 1'];
    expect(ordenarPavimentos(usados, cadastro)).toEqual(['subsolo 1', 'PUC', '1° tipo/puc', 'garagem elevada']);
  });

  it('só aparece o que tem nome diferente do cadastro, já sem espaço sobrando', () => {
    const r = ordenarPavimentos([' Mezanino', 'PUC', ' 3° tipo'], ['PUC', '3° tipo']);
    expect(r).toEqual(['PUC', '3° tipo', 'Mezanino']);
  });

  it('acento continua diferenciando (térreo x Terreo)', () => {
    expect(ordenarPavimentos(['térreo', 'Terreo'], ['térreo'])).toEqual(['térreo', 'Terreo']);
  });

  it('sem cadastro cai em ordem natural e ignora duplicados', () => {
    expect(ordenarPavimentos(['10', '2', '2', '1'], [])).toEqual(['1', '2', '10']);
    expect(ordenarPavimentos([], ['A'])).toEqual([]);
  });
});

describe('previstoDoRecorte (previsto do mês e acumulado seguem o filtro da tela)', () => {
  // Mês com 5,44% da obra e acumulado de 61,44% (o que vinha até o mês anterior é 56,00%).
  const base = { previstoMes: 5.44, previstoAcumulado: 61.44, valorTotalBase: 1000 };

  it('sem filtro (recorte com todo o previsto) devolve os valores originais', () => {
    expect(previstoDoRecorte({ ...base, valorPrevistoRecorte: 1000 })).toEqual({ mes: 5.44, acumulado: 61.44 });
  });

  it('recorte com 20% do previsto: o mês cai a 20% e o acumulado troca só a parte do mês', () => {
    const r = previstoDoRecorte({ ...base, valorPrevistoRecorte: 200 });
    expect(r.mes).toBeCloseTo(1.088, 6);
    // 56,00 (até o mês anterior, da obra inteira) + 1,088 (mês do recorte)
    expect(r.acumulado).toBeCloseTo(57.088, 6);
  });

  it('a diferença entre acumulado e mês continua sendo o que vinha até o mês anterior', () => {
    for (const valorPrevistoRecorte of [0, 120, 500, 999]) {
      const r = previstoDoRecorte({ ...base, valorPrevistoRecorte });
      expect(r.acumulado - r.mes).toBeCloseTo(56, 9);
    }
  });

  it('recorte só com itens fora do mês (sem previsto): mês 0 e acumulado igual ao do mês anterior', () => {
    const r = previstoDoRecorte({ ...base, valorPrevistoRecorte: 0 });
    expect(r.mes).toBe(0);
    expect(r.acumulado).toBeCloseTo(56, 9);
  });

  it('sem previsto nenhum no mês (valorTotalBase 0) não divide por zero e devolve o que veio', () => {
    expect(previstoDoRecorte({ previstoMes: 0, previstoAcumulado: 40, valorPrevistoRecorte: 0, valorTotalBase: 0 }))
      .toEqual({ mes: 0, acumulado: 40 });
  });

  it('casa com o executado do mês: executado de todo o recorte não passa do previsto do recorte', () => {
    // Recorte de 200 do total de 1000; executar 100% dele dá 200/1000 do mês.
    const r = previstoDoRecorte({ ...base, valorPrevistoRecorte: 200 });
    const executadoMesPct = (200 / 1000) * base.previstoMes; // mesma escala (% da obra)
    expect(executadoMesPct).toBeCloseTo(r.mes, 9);
  });
});

describe('previstoDefasado (previsto congelado x cronograma de hoje)', () => {
  const aberta = { status: 'rascunho', perc_previsto: 5.59, perc_previsto_acumulado: 32.53 };

  it('sem diferença não oferece nada', () => {
    expect(previstoDefasado(aberta, { percPrevisto: 5.59, percPrevistoAcumulado: 32.53 })).toBeNull();
  });

  it('diferença que nem aparece nos 2 decimais da tela não conta', () => {
    expect(previstoDefasado(aberta, { percPrevisto: 5.5949, percPrevistoAcumulado: 32.5349 })).toBeNull();
  });

  it('acumulado mudou: devolve congelado e atual só dele', () => {
    const r = previstoDefasado(aberta, { percPrevisto: 5.59, percPrevistoAcumulado: 34.1 });
    expect(r.acumulado).toEqual({ congelado: 32.53, atual: 34.1 });
    expect(r.mes).toBeNull();
  });

  it('mês mudou: devolve só o mês', () => {
    const r = previstoDefasado(aberta, { percPrevisto: 6.2, percPrevistoAcumulado: 32.53 });
    expect(r.mes).toEqual({ congelado: 5.59, atual: 6.2 });
    expect(r.acumulado).toBeNull();
  });

  it('o banco devolve numeric como texto às vezes: compara como número', () => {
    const r = previstoDefasado({ status: 'rascunho', perc_previsto: '5.59', perc_previsto_acumulado: '32.53' }, { percPrevisto: 5.59, percPrevistoAcumulado: 34 });
    expect(r.acumulado).toEqual({ congelado: 32.53, atual: 34 });
  });

  it('só vale para medição aberta: fechada e aprovada mudam pelo Reabrir', () => {
    const live = { percPrevisto: 9, percPrevistoAcumulado: 40 };
    expect(previstoDefasado({ ...aberta, status: 'fechada' }, live)).toBeNull();
    expect(previstoDefasado({ ...aberta, status: 'aprovada' }, live)).toBeNull();
    expect(previstoDefasado(null, live)).toBeNull();
  });

  it('nada congelado (registro antigo) ou mês ainda não comparável: não oferece aquele campo', () => {
    expect(previstoDefasado({ status: 'rascunho', perc_previsto: null, perc_previsto_acumulado: null }, { percPrevisto: 9, percPrevistoAcumulado: 40 })).toBeNull();
    // lista de itens ainda carregando: percPrevisto null, só o acumulado conta
    const r = previstoDefasado(aberta, { percPrevisto: null, percPrevistoAcumulado: 34 });
    expect(r.acumulado).not.toBeNull();
    expect(r.mes).toBeNull();
    expect(previstoDefasado(aberta, { percPrevisto: null, percPrevistoAcumulado: 32.53 })).toBeNull();
  });
});

describe('normalizarAnotacao', () => {
  it('tira o espaço e as linhas das pontas e unifica \\r\\n', () => {
    expect(normalizarAnotacao('  \n Primeira\r\nSegunda \r\n\r\n')).toBe('Primeira\nSegunda');
  });

  it('vazio, só espaço e nulo viram texto vazio', () => {
    expect(normalizarAnotacao('')).toBe('');
    expect(normalizarAnotacao('   \n  ')).toBe('');
    expect(normalizarAnotacao(null)).toBe('');
    expect(normalizarAnotacao(undefined)).toBe('');
  });

  it('corta no limite', () => {
    expect(normalizarAnotacao('a'.repeat(LIMITE_ANOTACAO + 50))).toHaveLength(LIMITE_ANOTACAO);
  });
});

describe('linhasDaAnotacao', () => {
  it('sem texto não gera linha nenhuma', () => {
    expect(linhasDaAnotacao('', 40)).toEqual([]);
    expect(linhasDaAnotacao('  \n ', 40)).toEqual([]);
    expect(linhasDaAnotacao(null, 40)).toEqual([]);
  });

  it('texto curto fica numa linha só', () => {
    expect(linhasDaAnotacao('Aguardando liberação do cliente', 40)).toEqual(['Aguardando liberação do cliente']);
  });

  it('quebra em espaço quando passa da largura', () => {
    expect(linhasDaAnotacao('um dois três quatro cinco', 10)).toEqual(['um dois', 'três', 'quatro', 'cinco']);
  });

  it('respeita as quebras de linha digitadas, inclusive a linha em branco', () => {
    expect(linhasDaAnotacao('Item 1\n\nItem 2', 40)).toEqual(['Item 1', '', 'Item 2']);
    expect(linhasDaAnotacao('Item 1\r\nItem 2', 40)).toEqual(['Item 1', 'Item 2']);
  });

  it('palavra maior que a linha é cortada em pedaços', () => {
    expect(linhasDaAnotacao('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(linhasDaAnotacao('oi abcdefghij', 4)).toEqual(['oi', 'abcd', 'efgh', 'ij']);
  });

  it('largura inválida não trava: usa 1 coluna', () => {
    expect(linhasDaAnotacao('ab', 0)).toEqual(['a', 'b']);
  });
});

describe('anotação formatada: negrito e cor', () => {
  const MARCADA = '<b>Atenção:</b> prazo <span style="color:#C62828">vermelho</span>\nlinha 2';
  const simples = (texto, negrito = false, cor = null) => ({ texto, negrito, cor });

  it('lerAnotacao separa parágrafos e trechos com o formato de cada um', () => {
    expect(lerAnotacao(MARCADA)).toEqual([
      [simples('Atenção:', true), simples(' prazo '), simples('vermelho', false, '#C62828')],
      [simples('linha 2')],
    ]);
  });

  it('texto simples de antes lê igual, com linha em branco como parágrafo vazio', () => {
    expect(lerAnotacao('Primeira\n\nTerceira')).toEqual([[simples('Primeira')], [], [simples('Terceira')]]);
    expect(lerAnotacao('Windows\r\nquebra')).toEqual([[simples('Windows')], [simples('quebra')]]);
    expect(lerAnotacao('')).toEqual([[]]);
    expect(lerAnotacao(null)).toEqual([[]]);
  });

  it('negrito e cor juntos, em qualquer ordem de aninhamento', () => {
    expect(lerAnotacao('<b><span style="color:#2E7D32">ok</span></b>')).toEqual([[simples('ok', true, '#2E7D32')]]);
    expect(lerAnotacao('<span style="color:#2E7D32"><b>ok</b></span>')).toEqual([[simples('ok', true, '#2E7D32')]]);
  });

  it('cor em minúscula é normalizada para a da paleta', () => {
    expect(lerAnotacao('<span style="color:#c62828">x</span>')[0][0].cor).toBe('#C62828');
  });

  it('só as cores da paleta valem: outra cor vira cor padrão, mantendo o texto', () => {
    expect(lerAnotacao('<span style="color:#123456">x</span>')).toEqual([[simples('x')]]);
    expect(PALETA_ANOTACAO.filter(c => c.hex).map(c => c.hex)).toEqual(['#C62828', '#1C4584', '#2E7D32', '#E65100']);
  });

  it('marca desconhecida e HTML solto são texto comum, nunca marca', () => {
    expect(textoPuroDaAnotacao('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
    expect(textoPuroDaAnotacao('<span style="color:red">x')).toBe('<span style="color:red">x'); // cor que não é #RRGGBB: abertura é texto
    expect(textoPuroDaAnotacao('<b class="x">y')).toBe('<b class="x">y');
    expect(textoPuroDaAnotacao('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    // ao gravar, os símbolos voltam escapados: no banco não fica nenhuma marca além das quatro
    expect(normalizarAnotacao('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('símbolos & < > : escapados no texto gravado, normais na leitura', () => {
    expect(textoPuroDaAnotacao('a &lt; b &amp; c &gt; d')).toBe('a < b & c > d');
    expect(escreverAnotacao([[simples('a < b & c > d')]])).toBe('a &lt; b &amp; c &gt; d');
    expect(textoPuroDaAnotacao('A & B < C')).toBe('A & B < C'); // texto antigo, sem escape, lê igual
    expect(normalizarAnotacao('A & B < C')).toBe('A &amp; B &lt; C');
  });

  it('marca de fechamento sem abertura é ignorada e marca aberta vale até o fim', () => {
    expect(textoPuroDaAnotacao('a</b>b</span>c')).toBe('abc');
    expect(lerAnotacao('<b>até o fim\nsegunda')).toEqual([[simples('até o fim', true)], [simples('segunda', true)]]);
  });

  it('escrever e ler dão a mesma coisa (ida e volta)', () => {
    expect(escreverAnotacao(lerAnotacao(MARCADA))).toBe(MARCADA);
    const paras = [[simples('a', true, '#1C4584'), simples('b', true, '#1C4584'), simples(' & c')], [], [simples('fim', false, '#E65100')]];
    expect(lerAnotacao(escreverAnotacao(paras))).toEqual([
      [simples('ab', true, '#1C4584'), simples(' & c')], [], [simples('fim', false, '#E65100')],
    ]);
  });

  it('textoPuroDaAnotacao devolve o que se vê, e anotacaoTemFormato diz se há formato', () => {
    expect(textoPuroDaAnotacao(MARCADA)).toBe('Atenção: prazo vermelho\nlinha 2');
    expect(anotacaoTemFormato(lerAnotacao(MARCADA))).toBe(true);
    expect(anotacaoTemFormato(lerAnotacao('só texto'))).toBe(false);
    expect(anotacaoTemFormato(lerAnotacao('<b></b>vazio'))).toBe(false);
    expect(anotacaoTemFormato(null)).toBe(false);
  });

  it('normalizarAnotacao tira linhas e espaços das pontas, também entre marcas', () => {
    expect(normalizarAnotacao('<b> \n</b>\n  <b>Título</b>  \n\n')).toBe('<b>Título</b>');
    expect(normalizarAnotacao('  <span style="color:#C62828"> x </span>  ')).toBe('<span style="color:#C62828">x</span>');
    expect(normalizarAnotacao('<b>   </b>')).toBe('');
  });

  it('o limite conta só o texto visível e não parte uma marca ao meio', () => {
    const longa = normalizarAnotacao(`<b>${'a'.repeat(LIMITE_ANOTACAO + 10)}</b>`);
    expect(textoPuroDaAnotacao(longa)).toHaveLength(LIMITE_ANOTACAO);
    expect(longa.startsWith('<b>') && longa.endsWith('</b>')).toBe(true);
    // marcas não consomem o limite: cabem exatamente LIMITE caracteres visíveis formatados
    const exata = `<b>${'a'.repeat(LIMITE_ANOTACAO)}</b>`;
    expect(normalizarAnotacao(exata)).toBe(exata);
    // cada quebra de linha conta como 1 caractere
    const comQuebra = normalizarAnotacao(`${'a'.repeat(LIMITE_ANOTACAO - 2)}\n<b>bbb</b>`);
    expect(textoPuroDaAnotacao(comQuebra)).toHaveLength(LIMITE_ANOTACAO);
    expect(textoPuroDaAnotacao(comQuebra).endsWith('\nb')).toBe(true);
    // se o corte cai logo depois da quebra, a linha em branco que sobraria no fim é descartada
    const sobraQuebra = normalizarAnotacao(`${'a'.repeat(LIMITE_ANOTACAO - 1)}\n<b>bbb</b>`);
    expect(textoPuroDaAnotacao(sobraQuebra)).toBe('a'.repeat(LIMITE_ANOTACAO - 1));
  });
});

describe('quebrarRunsEmLinhas (anotação no PDF)', () => {
  const medir = (t) => t.length; // 1 unidade por caractere
  const simples = (texto, negrito = false, cor = null) => ({ texto, negrito, cor });

  it('quebra em espaço mantendo o formato de cada pedaço', () => {
    const paras = [[simples('um dois três', true), simples(' quatro', false, '#C62828')]];
    expect(quebrarRunsEmLinhas(paras, 10, medir)).toEqual([
      [simples('um dois', true)],
      [simples('três', true)],
      [simples('quatro', false, '#C62828')],
    ]);
  });

  it('um pedaço formatado no meio da linha continua na mesma linha', () => {
    const paras = [[simples('ver '), simples('urgente', true, '#C62828'), simples(' hoje')]];
    expect(quebrarRunsEmLinhas(paras, 40, medir)).toEqual([
      [simples('ver '), simples('urgente', true, '#C62828'), simples(' hoje')],
    ]);
  });

  it('linha em branco digitada vira linha vazia, e espaço no começo da linha some', () => {
    expect(quebrarRunsEmLinhas([[simples('a')], [], [simples('b')]], 10, medir)).toEqual([[simples('a')], [], [simples('b')]]);
    expect(quebrarRunsEmLinhas([[simples('  oi')]], 10, medir)).toEqual([[simples('oi')]]);
  });

  it('palavra maior que a linha é cortada, e largura zero não trava', () => {
    expect(quebrarRunsEmLinhas([[simples('abcdefghij')]], 4, medir)).toEqual([[simples('abcd')], [simples('efgh')], [simples('ij')]]);
    expect(quebrarRunsEmLinhas([[simples('abcdefgh')]], 4, medir)).toEqual([[simples('abcd')], [simples('efgh')]]);
    expect(quebrarRunsEmLinhas([[simples('ab cd')]], 0, medir).length).toBeGreaterThan(0);
  });

  it('negrito mede mais largo: o medidor recebe se o trecho é negrito', () => {
    const medirBold = (t, negrito) => t.length * (negrito ? 2 : 1);
    expect(quebrarRunsEmLinhas([[simples('aa bb', true)]], 5, medirBold)).toEqual([[simples('aa', true)], [simples('bb', true)]]);
    expect(quebrarRunsEmLinhas([[simples('aa bb')]], 5, medirBold)).toEqual([[simples('aa bb')]]);
  });

  it('sem texto, nenhuma linha', () => {
    expect(quebrarRunsEmLinhas([], 10, medir)).toEqual([]);
    expect(quebrarRunsEmLinhas(null, 10, medir)).toEqual([]);
  });
});

describe('anotação formatada no Excel', () => {
  const simples = (texto, negrito = false, cor = null) => ({ texto, negrito, cor });

  it('siRicoDoExcel monta um trecho por formato, com negrito, cor e o prefixo em negrito', () => {
    const si = siRicoDoExcel([[simples('Atenção', true, '#C62828'), simples(' a < b')], [simples('fim')]], 'Anotações: ');
    expect(si.startsWith('<si>') && si.endsWith('</si>')).toBe(true);
    expect(si).toContain('<b/>');
    expect(si).toContain('<color rgb="FFC62828"/>');
    expect(si).toContain('Anotações: </t>');
    expect(si).toContain('Atenção</t>');
    expect(si).toContain('a &lt; b</t>'); // XML escapado
    expect(si).toContain('<t xml:space="preserve">\n</t>'); // quebra entre parágrafos
    expect((si.match(/<r>/g) || []).length).toBe(5);
  });

  it('aplicarTextoRicoNoXlsx troca a célula marcada dentro do zip', () => {
    const arquivos = {
      'xl/sharedStrings.xml': strToU8('<sst><si><t>Medição</t></si><si><t xml:space="preserve">@@ANOTACAO@@</t></si></sst>'),
      'xl/workbook.xml': strToU8('<workbook/>'),
    };
    const si = siRicoDoExcel([[simples('olá', true)]]);
    const novo = unzipSync(aplicarTextoRicoNoXlsx(zipSync(arquivos), '@@ANOTACAO@@', si, { unzipSync, zipSync, strFromU8, strToU8 }));
    expect(strFromU8(novo['xl/sharedStrings.xml'])).toBe(`<sst><si><t>Medição</t></si>${si}</sst>`);
    expect(strFromU8(novo['xl/workbook.xml'])).toBe('<workbook/>');
  });

  it('sem marcador ou sem tabela de textos, lança erro (quem chama exporta texto simples)', () => {
    const f = { unzipSync, zipSync, strFromU8, strToU8 };
    const semMarcador = zipSync({ 'xl/sharedStrings.xml': strToU8('<sst><si><t>x</t></si></sst>') });
    expect(() => aplicarTextoRicoNoXlsx(semMarcador, '@@ANOTACAO@@', '<si/>', f)).toThrow();
    expect(() => aplicarTextoRicoNoXlsx(zipSync({ 'a.xml': strToU8('<a/>') }), '@@ANOTACAO@@', '<si/>', f)).toThrow();
  });

  it('com planilha de verdade (xlsx-js-style): o arquivo continua abrindo e a célula traz o texto da anotação', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Título'], ['@@ANOTACAO_TESTE@@'], ['depois']]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Medição');
    const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array', bookSST: true });
    const si = siRicoDoExcel([[simples('Prazo', true, '#C62828'), simples(' curto')], [simples('segunda linha')]], 'Anotações: ');
    const novo = aplicarTextoRicoNoXlsx(bytes, '@@ANOTACAO_TESTE@@', si, { unzipSync, zipSync, strFromU8, strToU8 });
    const lido = XLSX.read(novo, { type: 'array' });
    const aba = lido.Sheets['Medição'];
    expect(aba.A2.v).toBe('Anotações: Prazo curto\nsegunda linha');
    expect(aba.A1.v).toBe('Título');
    expect(aba.A3.v).toBe('depois');
  });
});

describe('visto por tarefa', () => {
  it('mergePercMedido relê o visto salvo e não inventa em quem não tem', () => {
    const base = buildItensMedicao(etapas, MES, opts);
    const merged = mergePercMedido(base, [{ id: 'A', percMedido: 0, visto: true }, { id: 'B', percMedido: 10 }]);
    expect(merged.find(i => i.id === 'A').visto).toBe(true);
    expect(merged.find(i => i.id === 'A').percMedido).toBe(0);
    expect(merged.find(i => i.id === 'B')).not.toHaveProperty('visto');
  });

  it('o snapshot congela o visto e hidratarSnapshot devolve boolean', () => {
    const itens = buildItensMedicao(etapas, MES, opts).map(i => (i.id === 'A' ? { ...i, visto: true } : i));
    const snap = buildSnapshotFechamento(itens, computeTotaisMedicao(itens, 2500));
    expect(snap.itens.find(i => i.id === 'A').visto).toBe(true);
    expect(snap.itens.find(i => i.id === 'B')).not.toHaveProperty('visto');
    const linhas = hidratarSnapshot(snap.itens, [], { wbsMap, disciplinaInfo });
    expect(linhas.find(l => l.id === 'A').visto).toBe(true);
    expect(linhas.find(l => l.id === 'B').visto).toBe(false);
  });

  it('visto não muda nenhum total', () => {
    const base = buildItensMedicao(etapas, MES, opts);
    const comVisto = base.map(i => ({ ...i, visto: true }));
    expect(computeTotaisMedicao(comVisto, 2500)).toEqual(computeTotaisMedicao(base, 2500));
  });
});

describe('chavePavimento', () => {
  it('ignora espaço nas pontas/duplicado e maiúscula, e vazio vira traço', () => {
    expect(chavePavimento(' 1° tipo/puc ')).toBe(chavePavimento('1° tipo/puc'));
    expect(chavePavimento(' puc')).toBe(chavePavimento('PUC'));
    expect(chavePavimento('garagem   elevada')).toBe(chavePavimento('Garagem Elevada'));
    expect(chavePavimento('   ')).toBe('—');
    expect(chavePavimento(undefined)).toBe('—');
  });
});

describe('linhasPrevistoDefasado (linhas do modal de confirmação do Atualizar previsto)', () => {
  it('um item por campo que divergiu, acumulado primeiro, com de (congelado) e para (cronograma hoje)', () => {
    const r = linhasPrevistoDefasado({ acumulado: { congelado: 28.24, atual: 27.6 }, mes: { congelado: 5.17, atual: 4.53 } });
    expect(r).toEqual([
      { chave: 'acumulado', rotulo: 'Previsto acumulado', de: 28.24, para: 27.6 },
      { chave: 'mes', rotulo: 'Previsto do mês', de: 5.17, para: 4.53 },
    ]);
  });

  it('só o campo que mudou entra', () => {
    expect(linhasPrevistoDefasado({ acumulado: null, mes: { congelado: 5.17, atual: 4.53 } }).map(l => l.chave)).toEqual(['mes']);
    expect(linhasPrevistoDefasado({ acumulado: { congelado: 1, atual: 2 }, mes: null }).map(l => l.chave)).toEqual(['acumulado']);
  });

  it('sem diferença (null de previstoDefasado) não tem linha', () => {
    expect(linhasPrevistoDefasado(null)).toEqual([]);
    expect(linhasPrevistoDefasado(undefined)).toEqual([]);
  });

  it('parte de previstoDefasado: o que o aviso mostra é o que o modal lista', () => {
    const aberta = { status: 'rascunho', perc_previsto: 5.17, perc_previsto_acumulado: 28.24 };
    const r = linhasPrevistoDefasado(previstoDefasado(aberta, { percPrevisto: 4.53, percPrevistoAcumulado: 27.6 }));
    expect(r.map(l => [l.de, l.para])).toEqual([[28.24, 27.6], [5.17, 4.53]]);
  });
});

describe('ehDuploCliqueNaLinha (duplo clique na tarefa da Medição abre a Lista)', () => {
  // Elementos falsos (o vitest roda em node, sem DOM): `controle` é o que `closest` devolve para o alvo.
  const linhaCom = (...filhos) => ({ contains: (el) => filhos.includes(el) });
  const el = (controle = null) => ({ nodeType: 1, closest: () => controle });

  it('clique comum no texto ou nas células da linha vale', () => {
    const alvo = el();
    expect(ehDuploCliqueNaLinha({ alvo, linha: linhaCom(alvo) })).toBe(true);
  });

  it('clique no campo do % medido, no check, no + ou em qualquer controle da linha não vale', () => {
    const controle = el();
    const alvo = el(controle);
    expect(ehDuploCliqueNaLinha({ alvo, linha: linhaCom(alvo, controle) })).toBe(false);
  });

  it('a célula marcada data-sem-duplo-clique (o % ao lado do campo) também não vale', () => {
    const celula = el();
    const alvo = el(celula);
    expect(ehDuploCliqueNaLinha({ alvo, linha: linhaCom(alvo, celula) })).toBe(false);
  });

  it('clique fora da linha no DOM (janela da observação, por portal) não vale', () => {
    const alvo = el();
    expect(ehDuploCliqueNaLinha({ alvo, linha: linhaCom() })).toBe(false);
  });

  it('controle que envolve a tabela inteira (acima da linha) não tira o valor do clique', () => {
    const acimaDaLinha = el();
    const alvo = el(acimaDaLinha);
    expect(ehDuploCliqueNaLinha({ alvo, linha: linhaCom(alvo) })).toBe(true);
  });

  it('nó de texto usa o elemento pai; sem alvo ou sem linha não vale', () => {
    const pai = el();
    const texto = { nodeType: 3, parentElement: pai };
    expect(ehDuploCliqueNaLinha({ alvo: texto, linha: linhaCom(pai) })).toBe(true);
    expect(ehDuploCliqueNaLinha({ alvo: null, linha: linhaCom() })).toBe(false);
    expect(ehDuploCliqueNaLinha({ alvo: pai, linha: null })).toBe(false);
  });
});

describe('memória da Medição entre trocas de aba', () => {
  it('só devolve a memória da mesma obra', () => {
    const memoria = { obraId: 'A', busca: 'viaplus', pavimento: 'Subsolo' };
    expect(lerMemoriaMedicao(memoria, 'A')).toBe(memoria);
    expect(lerMemoriaMedicao(memoria, 'B')).toBeNull();
    expect(lerMemoriaMedicao(memoria, null)).toBeNull();
    expect(lerMemoriaMedicao({}, 'A')).toBeNull();
    expect(lerMemoriaMedicao(undefined, 'A')).toBeNull();
  });

  it('gravar guarda o estado com o id da obra e mantém a mesma referência do objeto', () => {
    const memoria = {};
    gravarMemoriaMedicao(memoria, 'A', { busca: 'x', mesRefKey: '2026-10' });
    expect(memoria).toEqual({ obraId: 'A', busca: 'x', mesRefKey: '2026-10' });
    expect(lerMemoriaMedicao(memoria, 'A').mesRefKey).toBe('2026-10');
  });

  it('gravar outra obra substitui tudo: nada da obra anterior sobra', () => {
    const memoria = {};
    gravarMemoriaMedicao(memoria, 'A', { busca: 'x', pavimento: 'Subsolo', filtrosColuna: { dur: {} } });
    gravarMemoriaMedicao(memoria, 'B', { busca: 'y' });
    expect(memoria).toEqual({ obraId: 'B', busca: 'y' });
    expect(lerMemoriaMedicao(memoria, 'A')).toBeNull();
  });

  it('sem objeto ou sem obra não faz nada nem quebra', () => {
    expect(() => gravarMemoriaMedicao(undefined, 'A', { busca: 'x' })).not.toThrow();
    const memoria = { obraId: 'A', busca: 'x' };
    gravarMemoriaMedicao(memoria, null, { busca: 'y' });
    expect(memoria).toEqual({ obraId: 'A', busca: 'x' });
  });
});

describe('escolherMesDaMedicao (mês com que a Medição abre)', () => {
  const months = [{ key: '2026-09' }, { key: '2026-10' }, { key: '2026-11' }];

  it('o mês lembrado (a pessoa estava nele) ganha de todos', () => {
    expect(escolherMesDaMedicao({ lembrado: '2026-09', salvo: '2026-10', months, padrao: '2026-11' })).toBe('2026-09');
  });

  it('lembrado que não existe mais no cronograma cai no salvo no navegador', () => {
    expect(escolherMesDaMedicao({ lembrado: '2025-01', salvo: '2026-10', months, padrao: '2026-11' })).toBe('2026-10');
  });

  it('sem lembrado nem salvo válido, usa o padrão', () => {
    expect(escolherMesDaMedicao({ lembrado: undefined, salvo: null, months, padrao: '2026-11' })).toBe('2026-11');
    expect(escolherMesDaMedicao({ lembrado: null, salvo: '2020-01', months, padrao: '2026-11' })).toBe('2026-11');
  });
});
