// linhasGravadasPure.js — transforma "o banco não gravou nada" em erro de verdade.
//
// Quando o RLS recusa um UPDATE ou DELETE, o PostgREST NÃO devolve erro: devolve zero linhas.
// Sem conferir isso, a tela mostra "salvo", a auditoria registra que a pessoa editou e o banco
// continua como estava (foi o que escondeu o caso de um admin sem o grupo do Entra). Quem usa
// pede `.select('id')` na escrita para o banco devolver as linhas afetadas e passa o resultado
// por aqui; a mensagem deve começar por "Sem permissão" porque friendlyError.js traduz esse
// texto para "Você não tem permissão para realizar esta ação.".
//
// Erro do banco passa intacto: ele já diz o que houve (FK, chave duplicada, rede...).
export function exigirLinhasGravadas(res, mensagem) {
  if (!res || res.error) return res;
  if (Array.isArray(res.data) && res.data.length > 0) return res;
  return { ...res, data: null, error: new Error(mensagem) };
}
