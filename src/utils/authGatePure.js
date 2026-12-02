// authGatePure.js — decide o que fazer com o resultado de getSession()/onAuthStateChange
// no boot do app (App.jsx). Extraído porque a árvore de decisão é sutil e fácil de
// quebrar sem perceber.
//
// Regra central: o cache local da última autorização (gm_auth_cache, ver App.jsx) só é
// usado quando NÃO há rede pra confirmar a sessão de verdade. Com rede, sem sessão real
// vai pro login — fechar o navegador de propósito continua exigindo login de novo, e
// ninguém fica "logado" pelo cache sem conseguir carregar dado nenhum.
//
// Por que cada caso:
// - INITIAL_SESSION é ignorado: chega sem o erro real (GoTrueClient#_emitInitialSession
//   engole o erro e repassa null) e é redundante com a chamada direta a getSession()
//   que restaurarSessao faz no boot, que tem o erro e decide sozinha.
// - Depois do botão Sair, nada reautentica até a página recarregar: um refresh de token
//   que já estava em voo pode terminar DEPOIS do Sair, regravar a sessão e emitir
//   TOKEN_REFRESHED — sem esta regra, a pessoa clicava Sair e voltava logada (num tablet
//   compartilhado de obra, o próximo usuário herdava a sessão). Um login novo sempre
//   chega por redirect do SSO, que recarrega a página e zera essa marca.
// - SIGNED_OUT sem ser pelo botão Sair (o SDK também dispara sozinho: sessão guardada
//   falhando a checagem estrutural, refresh token recusado) só derruba com rede.
//
// Parâmetros: session (ou null); event (só em onAuthStateChange); temCache (snapshot não
// expirado existe); deslogamentoDeliberado (a pessoa clicou Sair nesta página); erroDeRede
// (getSession falhou por rede); offline (navigator.onLine === false).
// Retorna 'sessao' | 'cache' | 'deslogado' | 'ignorar'.
// Aviso do botão Sair, ou null quando pode sair direto (com rede e nada pendente). Sem
// rede, sair tranca a pessoa do lado de fora até a conexão voltar (login Microsoft precisa
// de internet); com fotos ou medição ainda na fila do aparelho, sair apaga o que não subiu.
export function avisoAoSair({ semRede = false, fotos = 0, medicoes = 0 } = {}) {
  const pendentes = fotos + medicoes;
  if (!semRede && !pendentes) return null;
  const partes = [];
  if (semRede) partes.push('Você está sem internet. Se sair agora, só vai conseguir entrar de novo quando a conexão voltar.');
  if (pendentes) {
    const itens = [];
    if (fotos) itens.push(fotos === 1 ? '1 foto' : `${fotos} fotos`);
    if (medicoes) itens.push(medicoes === 1 ? 'o preenchimento de 1 medição' : `o preenchimento de ${medicoes} medições`);
    partes.push(pendentes === 1
      ? `Há 1 item não enviado neste aparelho (${itens[0]}). Se sair, ele será apagado.`
      : `Há ${pendentes} itens não enviados neste aparelho (${itens.join(' e ')}). Se sair, eles serão apagados.`);
  }
  return {
    titulo: semRede ? 'Sair sem internet?' : 'Sair com itens não enviados?',
    texto: partes.join(' '),
    confirmar: pendentes ? 'Sair e apagar' : 'Sair mesmo assim',
  };
}

// Resposta de supabase.rpc('has_app_access'): a pessoa entrou e tem perfil ativo, mas o login
// dela não traz o grupo do Entra que o banco exige. Sem ele toda tabela volta vazia (até para
// admin) e o app mostrava menu e listas vazias sem explicar nada. Só vale como "sem grupo" a
// resposta CERTA do servidor (sem erro e data === false): erro, timeout ou resposta vazia
// nunca bloqueiam, senão uma rede ruim em campo trancaria quem tem acesso de verdade.
export function acessoSemGrupo({ data, error } = {}) {
  return !error && data === false;
}

export function decidirFonteDeSessao({ session, event, temCache, deslogamentoDeliberado, erroDeRede, offline }) {
  if (event === 'INITIAL_SESSION') return 'ignorar';
  if (deslogamentoDeliberado) return 'deslogado';
  if (session?.user) return 'sessao';
  if (temCache && (erroDeRede || offline)) return 'cache';
  return 'deslogado';
}
