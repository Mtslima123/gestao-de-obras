// Leitura da planilha de feriados (colunas Data e Descrição), sem React nem a biblioteca de Excel:
// recebe a matriz de linhas x colunas já lida.

const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// AAAA-MM-DD só se a data existir no calendário (31/02 não existe).
function montarISO(ano, mes, dia) {
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  const existe = d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
  return existe && ano >= 1900 && ano <= 2200 ? d.toISOString().slice(0, 10) : null;
}

// Célula de data: número de série do Excel, ou texto DD/MM/AAAA (ano com 2 dígitos vale 20AA)
// ou AAAA-MM-DD. `base1904`: pastas salvas no calendário 1904 (Excel antigo do Mac).
export function lerDataDaCelula(valor, base1904 = false) {
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor) || valor <= 0) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + (Math.floor(valor) + (base1904 ? 1462 : 0)) * 86400000);
    return Number.isNaN(d.getTime()) ? null : montarISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const t = String(valor ?? '').trim();
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) return montarISO(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1]));
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? montarISO(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

// Devolve { novos, repetidas, invalidas }. `repetidas`: data já cadastrada ou duas vezes na
// planilha (vale a primeira). `invalidas`: números das linhas sem data legível ou sem descrição.
export function lerFeriadosDaPlanilha(matriz, existentes = [], { base1904 = false } = {}) {
  const linhas = (matriz || []).map((r, i) => ({ r: r || [], numero: i + 1 }))
    .filter(({ r }) => r.some(c => String(c ?? '').trim() !== ''));
  const cabecalho = (linhas[0]?.r || []).map(norm);
  let colData = cabecalho.findIndex(h => /^(data|dia)\b/.test(h));
  let colDesc = cabecalho.findIndex(h => /^(descri|nome|feriado)/.test(h));
  const temCabecalho = colData >= 0 || colDesc >= 0;
  if (colData < 0) colData = colDesc === 0 ? 1 : 0;
  if (colDesc < 0) colDesc = colData === 0 ? 1 : 0;

  const vistas = new Set(existentes.map(d => d.data));
  const novos = [];
  const invalidas = [];
  let repetidas = 0;
  linhas.slice(temCabecalho ? 1 : 0).forEach(({ r, numero }) => {
    const data = lerDataDaCelula(r[colData], base1904);
    const descricao = String(r[colDesc] ?? '').trim();
    if (!data || !descricao) { invalidas.push(numero); return; }
    if (vistas.has(data)) { repetidas += 1; return; }
    vistas.add(data);
    novos.push({ data, descricao });
  });
  return { novos, repetidas, invalidas };
}
