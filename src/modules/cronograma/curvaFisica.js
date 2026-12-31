// Curva S (Curva Física) — cálculo das séries e escolha padrão de Linha de Base,
// compartilhados entre a aba Curva Física do Cronograma e o Dashboard Executivo.
// Os dois precisam mostrar exatamente os mesmos números pra mesma obra,
// então a fórmula mora aqui, em um lugar só.
import { computeMonthlyDist } from './scheduleEngine';
import { computeCustoOrcadoMap } from './ganttUtils';

// Soma a distribuição mensal por tarefa ({ tarefaId: { 'AAAA-MM': valor } }) num total
// por mês ({ 'AAAA-MM': valor }).
export function agregarDist(distPorTarefa) {
  const agg = {};
  Object.values(distPorTarefa || {}).forEach(d =>
    Object.entries(d).forEach(([k, v]) => { agg[k] = (agg[k] || 0) + v; })
  );
  return agg;
}

// Distribuição mensal agregada de um retrato congelado do cronograma (Linha de Base ou
// Reprogramação), com o peso de Custo Orçado recalculado sobre as etapas do retrato.
export function distDeRetrato(etapasRetrato, valorVinculadoMap) {
  if (!etapasRetrato) return null;
  return agregarDist(computeMonthlyDist(etapasRetrato, computeCustoOrcadoMap(etapasRetrato, valorVinculadoMap)));
}

// Distribuição mensal de uma Linha de Base: os % lançados à mão (distManual) valem sobre o
// retrato; sem nenhum dos dois, null (não há o que comparar).
export function distDeBaseline(baseline, valorVinculadoMap) {
  if (!baseline) return null;
  if (baseline.distManual && Object.keys(baseline.distManual).length > 0) return baseline.distManual;
  if (!baseline.etapas?.length) return null;
  return distDeRetrato(baseline.etapas, valorVinculadoMap);
}

// Séries mensais (M) e acumuladas (A), em pontos percentuais 0..100:
//  bl  = Linha de Base (relativa ao total da própria linha de base)
//  rr  = Real (plano ao vivo, igual ao Uso da Tarefa)
// `planned` é o plano ao vivo agregado por mês; `baselineDist` pode ser null.
export function computeCurvaSeries({ months, planned, baselineDist = null }) {
  const totalPlanned = months.reduce((s, m) => s + (planned[m.key] || 0), 0);
  const hasBL  = baselineDist != null;
  const baselineTotal = hasBL ? months.reduce((s, m) => s + (baselineDist[m.key] || 0), 0) : null;
  const refBLT = baselineTotal || totalPlanned || 1;
  const refRR  = totalPlanned || 1;
  let apBL = 0, apRR = 0;
  const blM = [], blA = [], rrM = [], rrA = [], difBL = [];
  months.forEach(m => {
    const vBL = hasBL ? (baselineDist[m.key] || 0) : 0;
    const vRR = planned[m.key] || 0;
    apBL += vBL; apRR += vRR;
    blM.push(vBL / refBLT * 100); blA.push(apBL / refBLT * 100);
    rrM.push(vRR / refRR * 100);  rrA.push(apRR  / refRR  * 100);
    difBL.push(hasBL ? rrA[rrA.length - 1] - blA[blA.length - 1] : null);
  });
  return { blM, blA, rrM, rrA, difBL, baselineTotal };
}

// Entre as linhas de base, a mais recente por criadaEm; lista vazia, null.
export function defaultBlId(baselines) {
  if (!baselines.length) return null;
  return baselines.reduce((best, b) => (!best || b.criadaEm > best.criadaEm) ? b : best, null)?.id ?? null;
}

// Seleção visível da Curva (Linha de Base / mês de referência), persistida por obra.
export function carregarBlVisivel(obraId) {
  try { return localStorage.getItem('crono_bl_visivel_' + obraId) || null; } catch { return null; }
}
export function carregarMesRef(obraId) {
  try { return localStorage.getItem('crono_mesref_' + obraId) || null; } catch { return null; }
}
export function mesAtualKey() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
}

// % planejado acumulado até `hoje` numa distribuição mensal ({ 'AAAA-MM': valor }), em
// pontos percentuais 0..100 do total dela: meses anteriores inteiros + a fração do mês
// atual proporcional aos dias corridos. Distribuição vazia/sem total, null.
export function percentualPlanejadoAte(dist, hoje = new Date()) {
  if (!dist) return null;
  const total = Object.values(dist).reduce((s, v) => s + (v || 0), 0);
  if (!total) return null;
  const chave = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
  const diasNoMes = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).getDate();
  let acc = 0;
  Object.entries(dist).forEach(([k, v]) => {
    if (k < chave) acc += v || 0;
    else if (k === chave) acc += (v || 0) * hoje.getDate() / diasNoMes;
  });
  return acc / total * 100;
}
