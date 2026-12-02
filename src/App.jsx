import React from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { AppData } from './utils/data';
import { Icon } from './components/Icons';
import { Modal, ToastProvider, useToast, NovaObraModal, NovaMedicaoModal, SolicitarCompraModal, NovoOrcamentoModal } from './components/Modals';
import { Sidebar, Topbar } from './Chrome';
import { LoginScreen } from './modules/auth/Login';
import { AcessoNaoAutorizado } from './modules/auth/AcessoNaoAutorizado';
import { authService } from './modules/auth/auth.service';
import { supabase } from './services/supabase';
import { moduloLiberado, obraLiberada, obrasPermitidas } from './utils/permissions';
import { obrasService, obraDeleteErrorMessage } from './modules/obras/obras.service';
import { mesclarObra } from './modules/obras/obraPatchPure';
import { logger, setContext, clearContext } from './services/logger';
import { friendlyError } from './utils/friendlyError';
import { isNetworkError, connectivity, useRetryOnReconnect } from './utils/connectivity';
import { decidirFonteDeSessao, avisoAoSair, acessoSemGrupo } from './utils/authGatePure';
import { OfflineFallback } from './components/OfflineFallback';
import { offlineCache } from './services/offlineCache';
import { offlineQueue } from './services/offlineQueue';
import { pavimentosFotosService } from './services/pavimentosFotos.service';
import { useIsMobile, useIsTouchDevice, ehSiteDeComputadorNoToque, lerAmbienteDeTela } from './utils/useIsMobile';
import { MobileGate } from './modules/mobile/MobileGate';
import { MobileFullHeader, MobileFullNav, LegadoMobile, TelaMobile, lerChaveMobileFull } from './modules/mobile/full/MobileFullChrome';
import { modoMobileCompleto as calcularModoMobileCompleto, telaDeRetornoDoFoco, telaJaAdaptada } from './modules/mobile/full/mobileFullPure';
// Telas pesadas carregadas sob demanda (code-splitting) — reduz o bundle inicial.
// Renderizadas dentro de <Suspense> no corpo do App.
const Dashboard                 = React.lazy(() => import('./modules/dashboard/Dashboard').then(m => ({ default: m.Dashboard })));
const ObrasList                 = React.lazy(() => import('./modules/obras/ObrasList').then(m => ({ default: m.ObrasList })));
const ObraDetail                = React.lazy(() => import('./modules/obras/ObraDetail').then(m => ({ default: m.ObraDetail })));
const OrcamentosScreen          = React.lazy(() => import('./modules/financeiro/Orcamentos').then(m => ({ default: m.OrcamentosScreen })));
const CronogramaFull            = React.lazy(() => import('./modules/cronograma/Cronograma').then(m => ({ default: m.CronogramaFull })));
const OrcamentoCronogramaScreen = React.lazy(() => import('./modules/financeiro/OrcamentoCronograma').then(m => ({ default: m.OrcamentoCronogramaScreen })));
const UsuariosScreen            = React.lazy(() => import('./modules/admin/Usuarios').then(m => ({ default: m.UsuariosScreen })));
const AuditoriaScreen           = React.lazy(() => import('./modules/admin/Auditoria').then(m => ({ default: m.AuditoriaScreen })));
const FisicoFinanceiroList      = React.lazy(() => import('./modules/fisicoFinanceiro/FisicoFinanceiroList').then(m => ({ default: m.FisicoFinanceiroList })));
const FisicoFinanceiroDetail    = React.lazy(() => import('./modules/fisicoFinanceiro/FisicoFinanceiroDetail').then(m => ({ default: m.FisicoFinanceiroDetail })));
const MaoDeObraEfetivo          = React.lazy(() => import('./modules/maoDeObra/efetivo/MaoDeObraEfetivo').then(m => ({ default: m.MaoDeObraEfetivo })));
// Variantes da casca mobile do Sistema Completo (só carregadas quando usadas)
const DashboardMobile           = React.lazy(() => import('./modules/mobile/full/dashboard/DashboardMobile').then(m => ({ default: m.DashboardMobile })));
import { useTweaks, TweaksPanel, TweakSection, TweakRadio, TweakSelect, TweakColor, TweakButton } from './components/TweaksPanel';

// Um módulo (React.lazy) que já estava carregado na aba e o site foi atualizado (novo
// deploy) deixa de conseguir buscar o .js antigo — o navegador ainda tenta o arquivo com
// o hash da versão anterior, que o deploy novo já não tem mais. "Failed to fetch
// dynamically imported module" é a mensagem que os browsers dão nesse caso; sem tratar
// à parte, caía na regra genérica de "falha de conexão", que é enganosa aqui (o problema
// não é a internet do usuário, é a aba estar com a versão antiga do app).
const CHUNK_LOAD_ERROR_RE = /dynamically imported module|failed to fetch dynamically|importing a module script failed|chunkloaderror/i;
const isChunkLoadError = (error) => CHUNK_LOAD_ERROR_RE.test(String(error?.message || error?.name || ''));

// Mão de Obra > Efetivo tem URL própria: /mao-de-obra/efetivo/:obraId (o app não tem roteador;
// a URL acompanha a tela por history.replaceState e um link direto abre a obra certa).
// null = a URL não é do módulo; '' = é do módulo, sem obra na URL.
const MO_URL_RE = /^\/mao-de-obra\/efetivo(?:\/([^/]+))?\/?$/;
const obraIdDaUrlMO = () => {
  try {
    const m = window.location.pathname.match(MO_URL_RE);
    return m ? decodeURIComponent(m[1] || '') : null;
  } catch { return null; }
};

// Captura erros de render e exibe mensagem em vez de tela branca
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) {
    logger.fatal('erro de renderizacao', { module: 'react', action: 'render', err: error, componentStack: info?.componentStack });
    // React.lazy() guarda a promise da importação pra sempre — clicar em "Tentar
    // novamente" não re-busca o arquivo, só re-lança o mesmo erro. Só uma recarga de
    // verdade (window.location.reload) busca o index.html novo e resolve. Recarrega
    // automaticamente UMA vez (guarda por sessionStorage: se persistir após a recarga,
    // não é isso — evita ficar recarregando em loop). Offline não recarrega: a falha é
    // falta de rede, não versão nova, e recarregar só tiraria a pessoa do app.
    if (isChunkLoadError(error) && navigator.onLine !== false) {
      try {
        if (!sessionStorage.getItem('gm_reload_chunk_error')) {
          sessionStorage.setItem('gm_reload_chunk_error', '1');
          window.location.reload();
        }
      } catch { /* sessionStorage indisponível: só mostra o botão manual abaixo */ }
    }
  }
  render() {
    if (this.state.error) {
      const chunkError = isChunkLoadError(this.state.error);
      const semRede = chunkError && navigator.onLine === false;
      return (
        <div style={{ padding: 40, textAlign: 'center', fontFamily: 'system-ui' }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>⚠️</div>
          <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>{semRede ? 'Sem conexão' : chunkError ? 'Nova versão disponível' : 'Erro ao carregar este módulo'}</h2>
          <p style={{ color: '#b91c1c', fontSize: 13.5, textAlign: 'center', maxWidth: 460,
                      margin: '16px auto', background: '#fef2f2',
                      padding: '10px 16px', borderRadius: 8, border: '1px solid #fecaca' }}>
            {semRede
              ? 'Esta parte do sistema não está disponível sem internet. Conecte-se e tente novamente.'
              : chunkError ? 'O sistema foi atualizado. Recarregue a página para continuar.' : friendlyError(this.state.error)}
          </p>
          <button
            onClick={() => chunkError ? window.location.reload() : this.setState({ error: null })}
            style={{ padding: '8px 20px', background: 'var(--brand,#014386)', color: '#fff',
                     border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 14 }}
          >
            {chunkError ? 'Recarregar página' : 'Tentar novamente'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Main App — Gestão de Obras
const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "theme": "light",
  "density": "default",
  "accent": "#014386"
}/*EDITMODE-END*/;

// Último usuário+perfil autorizado com sucesso, usado SÓ quando não há rede pra
// confirmar a sessão de verdade (ver decidirFonteDeSessao em utils/authGatePure.js):
// sem isto, recarregar offline derrubava pro login, que também não funciona sem rede
// (SSO Microsoft). Em localStorage (não sessionStorage, onde fica a sessão real do
// Supabase — ver services/supabase.js) pra sobreviver ao celular encerrar a aba em
// segundo plano. Com rede, nunca é usado: sem sessão real, vai pro login — fechar o
// navegador de propósito continua exigindo login de novo. Sem rede, libera a consulta ao
// que ESTE usuário deixou guardado no aparelho (services/offlineCache.js, só leitura);
// nada vai pro servidor sem sessão real (RLS/JWT validados lá). Expira em 30 dias pra não
// exibir perfil, permissões e dados ultrapassados num aparelho esquecido sem internet.
const AUTH_CACHE_KEY = 'gm_auth_cache';
const AUTH_CACHE_MAX_IDADE_MS = 30 * 24 * 60 * 60 * 1000;

const lerAuthCache = () => {
  try {
    const snap = JSON.parse(localStorage.getItem(AUTH_CACHE_KEY) || 'null');
    if (!snap) return null;
    if (Date.now() - (snap.salvoEm || 0) > AUTH_CACHE_MAX_IDADE_MS) { limparAuthCache(); return null; }
    return snap;
  } catch { return null; }
};
const salvarAuthCache = (snap) => {
  try { localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify({ ...snap, salvoEm: Date.now() })); } catch { /* ignore */ }
};
const limparAuthCache = () => {
  try { localStorage.removeItem(AUTH_CACHE_KEY); } catch { /* ignore */ }
};
const estaOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
// AuthRetryableFetchError (auth-js) cobre falha de fetch e 502/503/504 — servidor
// inalcançável, não sessão inválida.
const ehErroDeRede = (error) => !!error && (isNetworkError(error) || error.name === 'AuthRetryableFetchError');

const AppInner = () => {
  // Limpa a guarda de "já recarreguei uma vez por erro de chunk" (ver ErrorBoundary/
  // isChunkLoadError) pra deploys seguintes na mesma sessão também ganharem a recarga
  // automática — mas só depois de o app rodar estável um tempo. Limpar logo no mount
  // anulava a guarda: um chunk que falha sempre (ex.: lazy aberto logo no boot) virava
  // recarga infinita, porque a guarda sumia antes do erro acontecer.
  React.useEffect(() => {
    const t = setTimeout(() => { try { sessionStorage.removeItem('gm_reload_chunk_error'); } catch { /* ignore */ } }, 15000);
    return () => clearTimeout(t);
  }, []);
  // true só entre o clique em "Sair" e o SIGNED_OUT que ele provoca chegar — é o que
  // diferencia um logout de verdade (deve sempre derrubar, mesmo com cache disponível)
  // de um SIGNED_OUT disparado pelo próprio SDK sem ação nenhuma da pessoa (ver
  // decidirFonteDeSessao). Só volta a false com a página recarregando: o login SSO
  // sempre chega por redirect.
  const deslogamentoDeliberadoRef = React.useRef(false);
  const sessaoGenRef = React.useRef(0); // ver aplicarSessao
  const toast = useToast();
  const [authed, setAuthed]           = React.useState(false);
  // Aviso do Sair ({ titulo, texto, confirmar, pendentes }, ver pedirSair) e a checagem
  // de rede/fila em andamento.
  const [avisoSair, setAvisoSair] = React.useState(null);
  const verificandoSairRef = React.useRef(false);
  // false até a primeira decisão de sessão (real, cache ou login). Antes disso mostra
  // "Verificando acesso…" em vez da tela de login: offline ela aparecia por vários
  // segundos, com o botão do SSO que tiraria a pessoa do app.
  const [sessaoVerificada, setSessaoVerificada] = React.useState(false);
  const [acessoNegado, setAcessoNegado] = React.useState(false); // sessão válida, mas e-mail não autorizado
  // Por que o acesso foi negado: 'sem-perfil' (e-mail sem cadastro ativo) ou 'sem-grupo'
  // (cadastro ok, mas o login não traz o grupo do Entra e o banco devolveria tudo vazio).
  const [motivoNegado, setMotivoNegado] = React.useState('sem-perfil');
  const [user,   setUser]             = React.useState(null);
  const [userProfile, setUserProfile] = React.useState(null);
  const [view, setView] = React.useState(() => {
    if (obraIdDaUrlMO() !== null) return 'mao-de-obra';
    const saved = sessionStorage.getItem('nav_view');
    return (saved && saved !== 'obra-detail' && saved !== 'fisico-financeiro-detail') ? saved : 'dashboard';
  });
  // Modo foco Fotos: um reload (o Android recarrega a aba ao voltar da câmera) precisa da
  // obra já no 1º render; senão ObraDetail abria com a obra de exemplo (AppData) e buscava
  // dados dela antes do efeito de restauração logo abaixo.
  const [selectedObra, setSelectedObra] = React.useState(() => {
    try {
      if (sessionStorage.getItem('mobile_focus') === 'fotos') return JSON.parse(sessionStorage.getItem('nav_obra') || 'null');
    } catch { /* sessionStorage indisponível */ }
    return null;
  });
  const [selectedObraFF, setSelectedObraFF] = React.useState(null);
  const [moObraId, setMoObraId] = React.useState(() => {
    try { return obraIdDaUrlMO() || sessionStorage.getItem('nav_obra_mo') || null; } catch { return null; }
  });
  const [modal, setModal] = React.useState(null);
  const [tweaks, setTweak] = useTweaks(TWEAK_DEFAULTS);

  const [obras, setObras] = React.useState(() => []);
  const [refreshOrcamentos, setRefreshOrcamentos] = React.useState(0);
  const [cronogramaObraId, setCronogramaObraId] = React.useState(() => {
    // Só recupera se o motivo do reload foi ficar em modo foco na Medição (ver mobileFocus
    // abaixo) — navegação normal pelo Cronograma clássico continua sem persistir isto.
    try {
      if (sessionStorage.getItem('mobile_focus') === 'medicao') {
        return sessionStorage.getItem('mobile_focus_obra_id') || null;
      }
    } catch { /* ignore */ }
    return null;
  });
  const [obrasLoaded,     setObrasLoaded]     = React.useState(false);
  const [obrasOffline,    setObrasOffline]    = React.useState(false); // erro de REDE (não qualquer erro) ao buscar a lista
  const [obrasDoAparelho, setObrasDoAparelho] = React.useState(null); // salvoEm da lista guardada em uso (sem rede), ou null
  const obrasReaisRef = React.useRef(false); // a lista real já chegou pelo menos uma vez nesta página
  const [obrasRetryTick,  setObrasRetryTick]  = React.useState(0);
  const [cronogramaTab,   setCronogramaTab]   = React.useState(() => sessionStorage.getItem('nav_cronograma_tab') || 'gantt');
  const [adminTab,        setAdminTab]        = React.useState(() => sessionStorage.getItem('nav_admin_tab') || 'usuarios');
  const [sidebarPinned,   setSidebarPinned]   = React.useState(false); // menu fixado aberto (sem persistir)
  const isMobile = useIsMobile();
  const isTouch = useIsTouchDevice();
  // A lista de obras só é guardada no aparelho no fluxo de celular/tablet (MobileGate e
  // modo foco), onde o modo offline existe: no desktop seria dado retido à toa (LGPD).
  const fluxoMobileRef = React.useRef(false);
  fluxoMobileRef.current = isMobile || isTouch;
  const [mobileGateBypassed, setMobileGateBypassed] = React.useState(() => {
    try { return sessionStorage.getItem('mobile_gate_ok') === '1'; } catch { return false; }
  });
  // Chave de teste da casca mobile do Sistema Completo (?mobile=novo liga, ?mobile=antigo desliga).
  // Desligada, o app se comporta exatamente como antes. Ver modules/mobile/full.
  const [mobileFullChave] = React.useState(lerChaveMobileFull);
  // Deep links "de uma vez só" para dentro dos módulos — ver handleOpenCronograma/handleOpenObra abaixo.
  const [cronogramaInitialTab, setCronogramaInitialTab] = React.useState(null);
  // Alvo do atalho "Distribuir pesos" do menu da Lista: { obraId, etapaId }. Vale para uma navegação só: o
  // Orçamento × Cronograma o consome (abre o modal) ou o App descarta ao sair do Cronograma.
  const [alvoPesos, setAlvoPesos] = React.useState(null);
  const [selectedObraInitialTab, setSelectedObraInitialTab] = React.useState('cronograma');
  // Visão do card de cronograma dentro da obra (Gantt/Lista). Junto com a aba acima é guardada em
  // sessionStorage, para o "Atualizar" do aviso de versão nova (que recarrega a página) voltar para
  // onde a pessoa estava: antes a obra reabria sempre em Cronograma/Gantt, mesmo com Fotos aberta.
  const [selectedObraInitialCronoView, setSelectedObraInitialCronoView] = React.useState('gantt');
  // "Modo foco" do Mobile Gate: tela cheia sem Sidebar/Topbar/cabeçalho próprio do
  // módulo, só o conteúdo pedido (Medição ou Fotos) + um botão de sair. Diferente de
  // "Acessar sistema completo" (que usa mobileGateBypassed e mostra o shell inteiro).
  // Persiste em sessionStorage (ver efeito abaixo): o Android às vezes descarta/recarrega
  // a aba ao voltar da câmera (FAB de Fotos), e sem persistir isto o reload perdia o
  // mobileFocus (state puro) mas mantinha um mobileGateBypassed antigo de sessionStorage,
  // caindo sem querer no sistema completo em vez de voltar ao modo foco.
  const [mobileFocus, setMobileFocus] = React.useState(() => {
    try {
      const saved = sessionStorage.getItem('mobile_focus');
      return (saved === 'medicao' || saved === 'fotos') ? saved : null;
    } catch { return null; }
  }); // null | 'medicao' | 'fotos'
  React.useEffect(() => {
    try {
      if (mobileFocus) sessionStorage.setItem('mobile_focus', mobileFocus);
      else { sessionStorage.removeItem('mobile_focus'); sessionStorage.removeItem('mobile_focus_obra_id'); }
    } catch { /* ignore */ }
  }, [mobileFocus]);
  // Sub-abas persistem na sessão para o F5 reabrir na mesma aba
  React.useEffect(() => { sessionStorage.setItem('nav_cronograma_tab', cronogramaTab); }, [cronogramaTab]);
  React.useEffect(() => { sessionStorage.setItem('nav_admin_tab', adminTab); }, [adminTab]);

  // Carrega obras do Supabase ao autenticar; mock serve só de fallback se a consulta falhar
  React.useEffect(() => {
    if (!authed) return;
    let decidido = false;  // timeout ou primeira resposta já definiram o estado
    let cancelado = false; // efeito desmontado/refeito (logout, retry)
    // Sem rede: a última lista carregada neste aparelho (offlineCache), com a data dela,
    // pra Medição continuar abrindo em campo; sem nada guardado, lista vazia + "Sem
    // conexão". Nunca o mock (AppData): antes um usuário via obras de demonstração como se
    // fossem reais. Se a lista real já está na tela (ex.: retry de reconexão que falhou),
    // mantém o que a pessoa está vendo. Termina marcando a lista como carregada.
    const falhaDeRede = async () => {
      connectivity.reportError({ message: 'Failed to fetch' });
      if (!obrasReaisRef.current) {
        const guardado = fluxoMobileRef.current ? await offlineCache.ler('obras') : null;
        if (cancelado || obrasReaisRef.current) return; // efeito refeito ou a lista real chegou
        setObras(guardado ? guardado.dados : []);
        setObrasDoAparelho(guardado ? guardado.salvoEm : null);
        setObrasOffline(true);
      }
      setObrasLoaded(true);
    };
    // Modo avião: o navegador já sabe que não há rede, não adianta esperar os 8s abaixo.
    // A volta da conexão dispara o evento `online` e o retry de baixo (useRetryOnReconnect).
    if (estaOffline()) {
      falhaDeRede();
      return () => { cancelado = true; };
    }
    // Rede real "sem sinal" pode ficar PENDENTE por muito tempo em vez de rejeitar na
    // hora (diferente do DevTools Offline, que rejeita instantâneo) — sem isto, o Mobile
    // Gate ficava preso em "Carregando obras…" pra sempre.
    const timeoutId = setTimeout(() => {
      if (decidido || cancelado) return;
      decidido = true;
      logger.warn('obras: timeout esperando a rede', { module: 'obras', action: 'listar' });
      falhaDeRede();
    }, 8000);
    obrasService.listar()
      .then(({ data, error }) => {
        if (cancelado) return;
        if (!error && data) {
          // Mesmo depois do timeout: se a lista chegou atrasada, troca o aviso pelos dados.
          decidido = true;
          clearTimeout(timeoutId);
          obrasReaisRef.current = true;
          AppData.obras = data;
          setObras(data);
          setObrasOffline(false);
          setObrasDoAparelho(null);
          if (fluxoMobileRef.current) {
            offlineCache.gravar('obras', '-', data);
            // Pavimentos das Fotos de todas as obras, numa consulta só: sem internet a foto
            // exige escolher um, e a pessoa pode não ter aberto as Fotos daquela obra antes.
            pavimentosFotosService.listarPorObras(data.map(o => o.id)).then(({ data: porObra, error: e }) => {
              if (e || cancelado) return;
              Object.entries(porObra).forEach(([obraId, nomes]) => offlineCache.gravar('pavimentosFotos', obraId, nomes));
            });
          }
          connectivity.reportSuccess();
          setObrasLoaded(true);
          return;
        }
        if (decidido) return;
        decidido = true;
        clearTimeout(timeoutId);
        if (isNetworkError(error) || error?.status === 0 || estaOffline()) { falhaDeRede(); return; }
        setObras([...AppData.obras]); // erro que não é de rede: comportamento anterior
        setObrasLoaded(true);
      })
      .catch((err) => {
        if (cancelado || decidido) return;
        decidido = true;
        clearTimeout(timeoutId);
        logger.error('falha inesperada ao listar obras', { module: 'obras', action: 'listar', err });
        if (isNetworkError(err) || estaOffline()) { falhaDeRede(); return; }
        setObras([...AppData.obras]);
        setObrasLoaded(true);
      });
    return () => { cancelado = true; clearTimeout(timeoutId); };
  }, [authed, obrasRetryTick]);
  useRetryOnReconnect(() => setObrasRetryTick((t) => t + 1));

  const handleObraCreate = async (nova) => {
    const { data, error } = await obrasService.criar(nova, user?.id);
    if (error) {
      logger.error('erro ao criar obra', { module: 'obras', action: 'criar', err: error });
      toast('Erro ao criar obra. ' + friendlyError(error), { tone: 'danger' });
      return false;
    }
    const novaComId = (Array.isArray(data) ? data[0] : data) || nova;
    const novas = [...obras, novaComId];
    AppData.obras = novas;
    setObras(novas);
    toast('Obra criada com sucesso', { tone: 'success', icon: 'check' });
    return true;
  };
  // `patch` = { id, ...só os campos alterados }. Gravar a obra inteira a partir do estado da
  // tela desfazia o que outra tela/pessoa tinha mudado (BUG-016); aqui só vai o que mudou e a
  // linha devolvida pelo banco (a mais atual) vira a obra no estado.
  const handleObraUpdate = async (patch) => {
    const { id, ...campos } = patch;
    if (!Object.keys(campos).length) return true; // nada mudou: não grava nem avisa
    const { data, error } = await obrasService.atualizar(id, campos);
    if (error) {
      logger.error('erro ao atualizar obra', { module: 'obras', action: 'atualizar', err: error });
      toast('Erro ao atualizar obra. ' + friendlyError(error), { tone: 'danger' });
      return false;
    }
    const atual = obras.find(o => o.id === id) || (selectedObra?.id === id ? selectedObra : null);
    const updated = mesclarObra(atual, campos, data);
    const novas = obras.map(o => o.id === id ? updated : o);
    AppData.obras = novas;
    setObras(novas);
    if (selectedObra?.id === id) {
      setSelectedObra(updated);
      try { sessionStorage.setItem('nav_obra', JSON.stringify(updated)); } catch { /* ignore */ }
    }
    toast('Obra atualizada com sucesso', { tone: 'success', icon: 'check' });
    return true;
  };
  const handleObraDelete = async (id) => {
    const { error } = await obrasService.excluir(id);
    if (error) {
      toast(obraDeleteErrorMessage(error), { tone: 'danger', icon: 'alert' });
      return;
    }
    const novas = obras.filter(o => o.id !== id);
    AppData.obras = novas;
    setObras(novas);
    if (selectedObra?.id === id) { setSelectedObra(null); setView('obras'); sessionStorage.setItem('nav_view', 'obras'); }
  };

  // Carrega o perfil de permissões depois da autenticação, pro portão de acesso decidir
  // se libera a entrada. Retorna { perfil, doCache }: doCache=true quando o servidor não
  // pôde ser consultado (sem rede) e o perfil veio do último snapshot autorizado. Só
  // retorna; quem grava o estado é aplicarSessao, depois de conferir que a chamada ainda
  // é a vigente.
  const loadUserProfile = async (email) => {
    if (!email) return { perfil: null, doCache: false, confirmado: false };
    const cache = lerAuthCache();
    const cacheDesteEmail = cache?.email === email ? cache : null;
    const consulta = supabase
      .from('user_profiles')
      .select('id, perfil, status, modulos_ids, modulos_readonly_ids, abas_ids, abas_readonly_ids, user_obras(obra_id)')
      .eq('email', email)
      .single();
    // Limite de 8s só quando há perfil em cache pra cair: offline o postgrest-js ainda
    // tenta de novo várias vezes antes de desistir, e com rede "sem sinal" pode nem
    // responder. Sem cache não há alternativa a esperar a resposta de verdade.
    const SEM_RESPOSTA = { message: 'sem resposta do servidor' };
    const { data, error, status } = cacheDesteEmail
      ? await Promise.race([consulta, new Promise((r) => setTimeout(() => r({ data: null, error: SEM_RESPOSTA, status: 0 }), 8000))])
      : await consulta;
    // PGRST116 = 0 linhas (usuário sem perfil cadastrado) — caso legítimo, não é erro.
    if (error && error.code !== 'PGRST116') {
      if (error !== SEM_RESPOSTA) logger.error('falha ao carregar perfil do usuario', { module: 'app', action: 'loadUserProfile', err: error });
      // status 0 = o fetch nem chegou ao servidor (postgrest-js), seja qual for a
      // mensagem que o navegador deu.
      if (error === SEM_RESPOSTA || isNetworkError(error) || status === 0 || estaOffline()) {
        connectivity.reportError({ message: 'Failed to fetch' });
        if (cacheDesteEmail) return { perfil: cacheDesteEmail.perfil, doCache: true, confirmado: false };
      }
    }
    // confirmado: o servidor respondeu de fato (perfil lido, ou PGRST116 = sem perfil).
    // Só assim um "não autorizado" pode apagar o que está guardado no aparelho.
    return { perfil: data ?? null, doCache: false, confirmado: !error || error.code === 'PGRST116' };
  };

  // O login traz o grupo do Entra que o banco exige? (ver acessoSemGrupo em utils/authGatePure.js).
  // Nunca rejeita e não espera mais de 8s: resposta que não veio vira "não sei", que não
  // bloqueia ninguém. Roda junto com o perfil em aplicarSessao, então não atrasa o login.
  const consultarGrupo = () => Promise.race([
    Promise.resolve(authService.consultarAcessoAoGrupo()).catch((error) => ({ data: null, error })),
    new Promise((r) => setTimeout(() => r({ data: null, error: { message: 'sem resposta do servidor' } }), 8000)),
  ]);

  // Portão de acesso app-wide: só entra quem tem perfil cadastrado e ativo.
  // Centraliza a regra para valer tanto no restore de sessão quanto no login SSO.
  // O grupo de acesso do Azure AD (G-SOTER-<App>) é validado fora deste app: gate no
  // Enterprise Application ("Assignment required" + grupo atribuído), gerenciado pelo
  // Appiá — quem não está no grupo nem completa o login (AADSTS50105, tratado em
  // Login.jsx). Não há checagem de grupo em runtime aqui de propósito.
  // limparCache: só no Sair. Fora dele (sem sessão com rede, refresh recusado) vai pro
  // login mas preserva o cache: numa rede "sem sinal" com navigator.onLine true, apagar
  // deixaria a pessoa trancada pra fora quando ficasse offline de verdade logo depois.
  const aplicarSessao = async (session, { limparCache = false } = {}) => {
    // Cada chamada invalida as anteriores ainda esperando o perfil: sem isto, uma que
    // começou antes do Sair terminava depois e deixava a pessoa logada de novo.
    const gen = ++sessaoGenRef.current;
    if (!session?.user) {
      setAuthed(false);
      setAcessoNegado(false);
      setMotivoNegado('sem-perfil');
      setUser(null);
      setUserProfile(null);
      clearContext(); // some o userId dos logs após logout
      offlineCache.definirUsuario(null);
      offlineQueue.definirSessao({});
      if (limparCache) {
        limparAuthCache();
        offlineCache.limparTudo(); // tablet compartilhado: nada da pessoa fica pro próximo
      }
      // Some junto com a sessão — próximo login (mesma aba) deve mostrar o Mobile Gate de novo.
      try { sessionStorage.removeItem('mobile_gate_ok'); } catch { /* ignore */ }
      setMobileGateBypassed(false);
      setMobileFocus(null);
      setSessaoVerificada(true);
      return;
    }
    setUser(session.user);
    setContext({ userId: session.user.id, userEmail: session.user.email }); // enriquece os logs

    const [{ perfil, doCache, confirmado }, resGrupo] = await Promise.all([
      loadUserProfile(session.user.email),
      consultarGrupo(),
    ]);
    if (gen !== sessaoGenRef.current || deslogamentoDeliberadoRef.current) return;
    const autorizado = !!perfil && perfil.status === 'ativo';
    // Cadastro ativo, mas o login não traz o grupo: o banco devolveria tudo vazio (até para
    // admin). Em vez de deixar entrar numa casca vazia, mostra a tela explicando. Perfil
    // vindo do cache (sem rede) nunca entra aqui: não houve resposta do servidor.
    const semGrupo = autorizado && !doCache && acessoSemGrupo(resGrupo);
    // Antes do setAuthed: as telas que montam a seguir já leem/gravam o cache deste usuário.
    offlineCache.definirUsuario(autorizado ? session.user.id : null);
    // Sessão real (mesmo com o perfil vindo do cache): a fila pode enviar o que ficou guardado.
    offlineQueue.definirSessao(autorizado ? { userId: session.user.id, real: true } : {});
    setUserProfile(perfil);
    setAuthed(autorizado && !semGrupo);
    setAcessoNegado(!autorizado || semGrupo); // mantém a sessão para exibir o e-mail na tela de bloqueio
    setMotivoNegado(semGrupo ? 'sem-grupo' : 'sem-perfil');
    setSessaoVerificada(true);
    // Perfil do cache (sem rede): não renova o salvoEm — o teto de 30 dias continua
    // contando — e não adianta chamar o servidor.
    if (doCache) return;
    if (autorizado) {
      // Login confirmado pelo servidor: o que outra pessoa deixou neste aparelho sai.
      offlineCache.limparOutrosUsuarios(session.user.id);
      offlineQueue.limparVencidosDeOutros(session.user.id).catch(() => {});
      // Sem o grupo não grava o snapshot de "autorizado": ele deixaria entrar offline numa
      // casca sem dado nenhum. Nada do aparelho é apagado (pode ser claim passageiro).
      if (!semGrupo) salvarAuthCache({ userId: session.user.id, email: session.user.email, perfil });
      // Fire-and-forget: RLS não deixa o usuário comum dar UPDATE direto na própria
      // linha, por isso passa por função SECURITY DEFINER estreita (só grava esta coluna).
      supabase.rpc('registrar_ultimo_acesso').then(({ error }) => {
        if (error) logger.error('falha ao registrar ultimo acesso', { module: 'app', action: 'registrarUltimoAcesso', err: error });
      });
    } else if (confirmado) {
      // Desativado ou sem perfil, confirmado pelo servidor: não pode continuar entrando
      // offline pelo snapshot antigo (que ainda diz 'ativo'), nem ver os dados guardados.
      // Erro passageiro do servidor (5xx etc.) não chega aqui: não apaga nada.
      limparAuthCache();
      offlineCache.limparUsuario(session.user.id);
      offlineQueue.limparDoUsuario(session.user.id).catch(() => {});
    }
  };

  // Restaura o último perfil autorizado (ver salvarAuthCache em aplicarSessao) quando
  // decidirFonteDeSessao (utils/authGatePure.js) manda usar o cache: só sem rede.
  const aplicarSessaoDoCache = () => {
    const cache = lerAuthCache();
    if (!cache || deslogamentoDeliberadoRef.current) return;
    ++sessaoGenRef.current;
    offlineCache.definirUsuario(cache.userId, { sessaoReal: false }); // só lê, ver offlineCache
    offlineQueue.definirSessao({ userId: cache.userId, real: false }); // mostra a fila, não envia
    setUser({ id: cache.userId, email: cache.email });
    setContext({ userId: cache.userId, userEmail: cache.email });
    setUserProfile(cache.perfil);
    setAuthed(true);
    setAcessoNegado(false);
    setMotivoNegado('sem-perfil');
    setSessaoVerificada(true);
  };

  // Sem sessão a aplicar. No Sair, limpa também a sessão do aparelho: um refresh de token
  // que já estava em voo pode ter regravado a sessão depois do clique.
  const encerrarSessao = () => {
    const deliberado = deslogamentoDeliberadoRef.current;
    if (deliberado) {
      authService.limparSessaoLocal();
      // Tablet compartilhado: navegação, obra aberta e abas da pessoa anterior não podem
      // ficar pro próximo usuário.
      try { sessionStorage.clear(); } catch { /* storage indisponível */ }
    }
    aplicarSessao(null, { limparCache: deliberado });
  };

  // Extraído do efeito de boot pra poder rodar de novo sozinho quando a conexão voltar
  // (useRetryOnReconnect abaixo) — sem isto, alguém que caiu no cache/login por falta de
  // rede só revalidava de verdade numa recarga manual da página.
  const restaurarSessao = React.useCallback(() => {
    // getSession() espera o refresh do token quando ele venceu, e com rede "sem sinal"
    // isso pode não responder por minutos. Depois de 8s trata como falha de rede (cai no
    // cache, se houver). Se o refresh terminar depois, o SDK emite TOKEN_REFRESHED e o
    // onAuthStateChange abaixo aplica a sessão real.
    const SEM_RESPOSTA = { message: 'getSession sem resposta' };
    Promise.race([
      authService.getSession(),
      new Promise((r) => setTimeout(() => r({ data: { session: null }, error: SEM_RESPOSTA }), 8000)),
    ]).then(({ data: { session }, error }) => {
      const erroDeRede = error === SEM_RESPOSTA || ehErroDeRede(error);
      if (erroDeRede) connectivity.reportError({ message: 'Failed to fetch' });
      const fonte = decidirFonteDeSessao({
        session, temCache: !!lerAuthCache(), erroDeRede, offline: estaOffline(),
        deslogamentoDeliberado: deslogamentoDeliberadoRef.current,
      });
      if (fonte === 'sessao') aplicarSessao(session);
      else if (fonte === 'cache') aplicarSessaoDoCache();
      // Com rede e sem sessão real: login de verdade. Também derruba quem rodava pelo
      // cache e reconectou sem sessão (ex.: navegador fechado nesse meio-tempo) — sem
      // isto ficaria "logado" sem conseguir carregar nada até o cache expirar.
      else encerrarSessao();
    }).catch(err => {
      logger.error('falha ao restaurar sessao', { module: 'app', action: 'getSession', err });
      const erroDeRede = ehErroDeRede(err);
      if (erroDeRede) connectivity.reportError(err);
      const fonte = decidirFonteDeSessao({
        session: null, temCache: !!lerAuthCache(), erroDeRede, offline: estaOffline(),
        deslogamentoDeliberado: deslogamentoDeliberadoRef.current,
      });
      if (fonte === 'cache') aplicarSessaoDoCache();
      else setSessaoVerificada(true); // erro inesperado: libera a tela de login em vez de travar no "Verificando acesso"
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useRetryOnReconnect(restaurarSessao);

  React.useEffect(() => {
    // Sem rede e com cache: entra na hora, sem passar pela tela de login — ela tem o
    // botão do SSO, que offline tiraria a pessoa do app. Em seguida restaurarSessao
    // promove pra sessão real, se houver uma guardada.
    if (estaOffline() && lerAuthCache()) aplicarSessaoDoCache();
    restaurarSessao();
    const { data: { subscription } } = authService.onAuthStateChange((event, session) => {
      const fonte = decidirFonteDeSessao({
        session, event, temCache: !!lerAuthCache(),
        deslogamentoDeliberado: deslogamentoDeliberadoRef.current, offline: estaOffline(),
      });
      if (fonte === 'ignorar') return;
      if (fonte === 'sessao') aplicarSessao(session);
      else if (fonte === 'cache') aplicarSessaoDoCache();
      else encerrarSessao();
    });
    return () => subscription.unsubscribe();
  }, []);

  // Restaura obra-detail após reload
  React.useEffect(() => {
    if (sessionStorage.getItem('nav_view') === 'obra-detail') {
      try {
        const obra = JSON.parse(sessionStorage.getItem('nav_obra') || 'null');
        if (obra) {
          setSelectedObra(obra);
          setSelectedObraInitialTab(sessionStorage.getItem('nav_obra_tab') || 'cronograma');
          setSelectedObraInitialCronoView(sessionStorage.getItem('nav_obra_crono_view') || 'gantt');
          setView('obra-detail');
        } else setView('obras');
      } catch { setView('obras'); }
    }
  }, []);

  // O snapshot de sessionStorage restaurado acima pode estar velho (nome editado, capa enviada,
  // mês inicial da medição mudado depois que ele foi gravado). Assim que a lista de obras
  // chega do banco, troca pelo registro fresco, para a tela e a edição partirem do que existe
  // hoje (BUG-016). Só age quando é outro objeto: após handleObraUpdate/abrir pela lista o
  // selectedObra já é o mesmo da lista e não faz nada.
  React.useEffect(() => {
    if (!obrasLoaded || !selectedObra) return;
    const fresca = obras.find(o => o.id === selectedObra.id);
    if (!fresca || fresca === selectedObra) return;
    setSelectedObra(fresca);
    try { sessionStorage.setItem('nav_obra', JSON.stringify(fresca)); } catch { /* ignore */ }
  }, [obrasLoaded, obras]); // eslint-disable-line react-hooks/exhaustive-deps

  // Restaura fisico-financeiro-detail após reload (mesmo mecanismo de obra-detail acima,
  // chave própria — nav_obra_ff não colide com o nav_obra de Obras).
  React.useEffect(() => {
    if (sessionStorage.getItem('nav_view') === 'fisico-financeiro-detail') {
      try {
        const obra = JSON.parse(sessionStorage.getItem('nav_obra_ff') || 'null');
        if (obra) { setSelectedObraFF(obra); setView('fisico-financeiro-detail'); }
        else setView('fisico-financeiro');
      } catch { setView('fisico-financeiro'); }
    }
  }, []);

  // Mantém a URL do módulo Mão de Obra em sincronia com a tela; ao sair dele, volta para "/".
  React.useEffect(() => {
    try {
      const { pathname, search, hash } = window.location;
      if (view === 'mao-de-obra') {
        const alvo = `/mao-de-obra/efetivo${moObraId ? '/' + encodeURIComponent(moObraId) : ''}`;
        if (pathname !== alvo) window.history.replaceState(null, '', alvo + search + hash);
      } else if (pathname.startsWith('/mao-de-obra')) {
        window.history.replaceState(null, '', '/' + search + hash);
      }
    } catch { /* history indisponível: a tela funciona sem URL própria */ }
  }, [view, moObraId]);

  // Reseta a rolagem ao trocar de tela/obra — sem isso a janela mantinha a
  // posição de scroll anterior (nenhum container tem overflow próprio, quem
  // rola é o window), fazendo a tela nova abrir "no meio".
  React.useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, selectedObra?.id]);

  const handleLogout = async () => {
    deslogamentoDeliberadoRef.current = true;
    // Lido antes de qualquer limpeza, pra ainda poder revogar no servidor abaixo.
    const accessToken = authService.lerAccessTokenLocal();
    // supabase.auth.signOut() revoga no SERVIDOR antes de limpar localmente
    // (GoTrueClient#_signOut chama admin.signOut primeiro). Offline ou em rede lenta isso
    // falha ou fica pendurado, o SDK não dispara SIGNED_OUT nem limpa nada, e "Sair"
    // parecia não fazer nada. Se não concluir em 4s, limpa o aparelho e manda a revogação
    // em segundo plano.
    const pendente = authService.signOut().catch((e) => ({ error: e }));
    // A cadeia do signOut continua depois do timeout: se ela falhar no fim (ex.: um
    // refresh regravou a sessão e a revogação não passou), limpa o aparelho de novo.
    pendente.then((r) => { if (r?.error) authService.limparSessaoLocal(); });
    const PENDURADO = { pendurado: true };
    const res = await Promise.race([pendente, new Promise((resolve) => setTimeout(() => resolve({ error: PENDURADO }), 4000))]);
    if (res?.error) {
      authService.limparSessaoLocal();
      if (accessToken) authService.revogarNoServidor(accessToken);
      encerrarSessao();
    }
  };

  // Botões Sair do MobileGate e do menu. Pede confirmação quando sair tem consequência
  // (ver avisoAoSair): sem internet, ou com fotos/medição ainda na fila do aparelho. Com
  // internet, tenta mandar o que está guardado antes de perguntar.
  const pedirSair = async () => {
    if (verificandoSairRef.current) return;
    verificandoSairRef.current = true;
    try {
      const temRede = await authService.servidorAlcancavel();
      const contar = async () => {
        const porTipo = await offlineQueue.contarPorTipo(user?.id).catch(() => ({}));
        return { fotos: porTipo.foto || 0, medicoes: porTipo['medicao-rascunho'] || 0 };
      };
      let pend = await contar();
      if (temRede && (pend.fotos || pend.medicoes)) {
        await Promise.race([offlineQueue.flush(), new Promise((r) => setTimeout(r, 10000))]);
        pend = await contar();
      }
      const aviso = avisoAoSair({ semRede: !temRede, ...pend });
      if (aviso) setAvisoSair({ ...aviso, pendentes: pend.fotos + pend.medicoes });
      else handleLogout();
    } finally {
      verificandoSairRef.current = false;
    }
  };
  const confirmarSair = async () => {
    const pendentes = avisoSair?.pendentes;
    setAvisoSair(null);
    // A pessoa escolheu sair mesmo assim: o que não foi enviado sai do aparelho junto.
    if (pendentes && user?.id) await offlineQueue.limparDoUsuario(user.id).catch(() => {});
    handleLogout();
  };
  // Estável: o Modal registra o Esc uma vez só, com o onClose do primeiro render.
  const fecharAvisoSair = React.useCallback(() => setAvisoSair(null), []);

  const bypassMobileGate = () => {
    try { sessionStorage.setItem('mobile_gate_ok', '1'); } catch { /* ignore */ }
    setMobileGateBypassed(true);
  };

  // apply theme + density + accent to root
  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', tweaks.theme);
    document.documentElement.setAttribute('data-density', tweaks.density);
    document.documentElement.style.setProperty('--brand', tweaks.accent);
  }, [tweaks.theme, tweaks.density, tweaks.accent]);

  const handleNavigate = (v) => {
    sessionStorage.setItem('nav_view', v);
    setSelectedObra(null);
    setSelectedObraFF(null);
    setView(v);
  };

  const handleOpenObra = (obra, tab = 'cronograma') => {
    sessionStorage.setItem('nav_view', 'obra-detail');
    try { sessionStorage.setItem('nav_obra', JSON.stringify(obra)); } catch {}
    // Entrar numa obra começa sempre limpo (Cronograma/Gantt, ou a aba pedida pelo atalho); só o
    // reload mantém a aba e a visão guardadas.
    try { sessionStorage.setItem('nav_obra_tab', tab); sessionStorage.removeItem('nav_obra_crono_view'); } catch {}
    setSelectedObra(obra);
    setSelectedObraInitialTab(tab);
    setSelectedObraInitialCronoView('gantt');
    setView('obra-detail');
  };

  const handleOpenObraFF = (obra) => {
    sessionStorage.setItem('nav_view', 'fisico-financeiro-detail');
    try { sessionStorage.setItem('nav_obra_ff', JSON.stringify(obra)); } catch {}
    setSelectedObraFF(obra);
    setView('fisico-financeiro-detail');
  };

  const handleTrocarObraMO = React.useCallback((id) => {
    setMoObraId(id);
    try { sessionStorage.setItem('nav_obra_mo', id); } catch { /* ignore */ }
  }, []);

  // Lista (botão direito) > "Distribuir pesos": troca para a aba Orç. × Cronograma já com a obra e a tarefa
  // escolhidas. A view continua sendo 'cronograma', só a aba muda, então a obra guardada para o F5 não se perde.
  const handleAbrirDistribuicao = (alvo) => {
    setAlvoPesos(alvo);
    setCronogramaTab('orc-x-cron');
  };
  // Se a pessoa sair do Cronograma antes de o alvo ser usado (ex.: o chunk ainda carregava), não deixa o pedido
  // velho abrir um modal numa visita futura.
  React.useEffect(() => { if (view !== 'cronograma') setAlvoPesos(null); }, [view]);

  const handleOpenCronograma = (obraId, tab) => {
    setCronogramaObraId(obraId);
    // "Ir para Cronograma" sempre quer dizer o Gantt/Lista — só o Mobile Gate passa
    // um `tab` explícito (ex.: 'medicao') pra abrir direto numa sub-aba.
    setCronogramaTab('gantt');
    if (tab) setCronogramaInitialTab(tab);
    handleNavigate('cronograma');
  };

  // Zera o deep link só ao SAIR do Cronograma (não logo depois de setar): CronogramaFull
  // é React.lazy, então o mount real pode ficar suspenso até o chunk carregar — resetar no
  // efeito seguinte ao clique apagava o valor antes do componente nascer com ele, e a
  // Medição sempre caía no Gantt. Zerando só na saída, o deep link sobrevive ao carregamento
  // do chunk e uma futura navegação comum pela Sidebar ainda não reabre na sub-aba antiga.
  // Vale o mesmo para a obra: o deep link e a obra guardada na sessão (que serve ao F5) são zerados ao sair,
  // para entrar de novo pela Sidebar abrir o Cronograma sem obra selecionada. O reload não passa por aqui
  // (o ref nasce com a tela atual), então F5 dentro do Cronograma continua na mesma obra.
  const cronogramaViewAnteriorRef = React.useRef(view);
  React.useEffect(() => {
    if (cronogramaViewAnteriorRef.current === 'cronograma' && view !== 'cronograma') {
      setCronogramaInitialTab(null);
      setCronogramaObraId(null);
      try { sessionStorage.removeItem('cronograma_obra'); } catch { /* ignore */ }
    }
    cronogramaViewAnteriorRef.current = view;
  }, [view]);

  // Casca mobile do Sistema Completo: duas ações da gaveta "Mais".
  // 1) Voltar ao início simplificado (MobileGate): até hoje a única saída era sair da conta.
  const voltarAoInicioSimplificado = () => {
    try { sessionStorage.removeItem('mobile_gate_ok'); } catch { /* ignore */ }
    setMobileGateBypassed(false);
  };
  // 2) Medição e Fotos abrem o modo foco que já existe (mesmos handlers do MobileGate, nada novo nele).
  // O atalho navega por baixo (Cronograma/Obra); ao sair do foco volta à tela em que a pessoa estava, senão
  // ela cairia no Cronograma ou na Obra que o atalho abriu. Só vale para foco aberto pela gaveta: pelo
  // MobileGate a ref fica vazia e o comportamento segue o de sempre.
  const telaAntesDoFocoRef = React.useRef(null);
  const abrirFocoNoCelular = (destino, obra) => {
    telaAntesDoFocoRef.current = view;
    if (destino === 'medicao') {
      try { sessionStorage.setItem('mobile_focus_obra_id', obra.id); } catch { /* ignore */ }
      handleOpenCronograma(obra.id, 'medicao');
      setMobileFocus('medicao');
    } else {
      handleOpenObra(obra, 'fotos');
      setMobileFocus('fotos');
    }
  };
  // Fotos pela própria Obra detalhe: ao sair do foco volta para ESTA obra (e não para a lista de Obras, que é a
  // volta de quem abriu o atalho pela gaveta de outra tela).
  const obraAoVoltarDoFocoRef = React.useRef(null);
  const abrirFotosDaObraAberta = (obra) => {
    obraAoVoltarDoFocoRef.current = obra;
    abrirFocoNoCelular('fotos', obra);
  };
  React.useEffect(() => {
    if (mobileFocus || !telaAntesDoFocoRef.current) return;
    const volta = telaDeRetornoDoFoco(telaAntesDoFocoRef.current);
    telaAntesDoFocoRef.current = null;
    const obraDeVolta = obraAoVoltarDoFocoRef.current;
    obraAoVoltarDoFocoRef.current = null;
    setCronogramaInitialTab(null);
    if (obraDeVolta) handleOpenObra(obraDeVolta);
    else handleNavigate(volta);
  }, [mobileFocus]); // eslint-disable-line react-hooks/exhaustive-deps

  const screenLabels = {
    'dashboard':  '01 Dashboard',
    'obras':      '02 Obras — Lista',
    'obra-detail':'03 Obra — Detalhe',
    'orcamentos': '05 Orçamentos',
    'cronograma': '06 Cronograma',
    'admin':      'Administração',
    'fisico-financeiro':        'Físico Financeiro — Lista',
    'fisico-financeiro-detail': 'Físico Financeiro — Detalhe',
    'mao-de-obra': 'Mão de Obra — Efetivo',
  };

  const buildBreadcrumb = () => {
    const home = { label: 'Início', onClick: () => handleNavigate('dashboard') };
    if (view === 'dashboard') return [{ label: 'Início' }, { label: 'Dashboard' }];
    if (view === 'obra-detail') return [
      home,
      { label: 'Obras', onClick: () => handleNavigate('obras') },
      { label: selectedObra ? selectedObra.nome : AppData.obraAtual.nome },
    ];
    if (view === 'fisico-financeiro-detail') return [
      home,
      { label: 'Físico Financeiro', onClick: () => handleNavigate('fisico-financeiro') },
      { label: selectedObraFF ? selectedObraFF.nome : AppData.obraAtual.nome },
    ];
    if (view === 'mao-de-obra') return [home, { label: 'Mão de Obra' }, { label: 'Efetivo' }];
    const map = {
      obras: 'Obras',
      orcamentos: 'Orçamentos', cronograma: 'Cronogramas',
      admin: 'Administração',
      'fisico-financeiro': 'Físico Financeiro',
    };
    return [home, { label: map[view] || view }];
  };

  // Obras visíveis conforme as obras autorizadas do usuário (admin vê todas)
  const obrasVisiveis = React.useMemo(() => {
    const permitidas = obrasPermitidas(userProfile);
    if (permitidas === null) return obras;
    return obras.filter(o => permitidas.includes(o.id));
  }, [obras, userProfile]);

  // Mapa view -> módulo, para bloquear telas não liberadas ao usuário
  const VIEW_MODULO = {
    dashboard: 'dashboard', obras: 'obras', 'obra-detail': 'obras',
    orcamentos: 'orcamentos', cronograma: 'cronograma',
    'fisico-financeiro': 'fisico-financeiro', 'fisico-financeiro-detail': 'fisico-financeiro',
    'mao-de-obra': 'mao-de-obra',
  };
  const moduloDaView = VIEW_MODULO[view];
  const viewBloqueada = !!moduloDaView && !moduloLiberado(userProfile, moduloDaView);
  const primeiraViewLiberada =
    ['dashboard', 'obras', 'orcamentos', 'cronograma', 'fisico-financeiro', 'mao-de-obra']
      .find(v => moduloLiberado(userProfile, v)) || 'dashboard';

  // Tablet de obra (toque como entrada principal) também usa os atalhos de Medição/Fotos,
  // que é onde o modo offline vale; pela largura sozinha um tablet de 10" cairia no
  // sistema completo.
  const showMobileGate = (isMobile || isTouch) && !mobileGateBypassed && !mobileFocus;
  // Sistema Completo no celular com a casca própria (barra inferior no lugar da Sidebar). Falso no desktop,
  // no tablet em retrato, no MobileGate, no modo foco e com a chave de teste desligada.
  const modoMobileCompleto = calcularModoMobileCompleto({
    chaveAtiva: mobileFullChave, isMobile, gateLiberado: mobileGateBypassed, mobileFocus,
  });

  return (
    <>
      {avisoSair && (
        <Modal
          title={avisoSair.titulo}
          size="sm"
          onClose={fecharAvisoSair}
          footer={<>
            <button type="button" className="btn btn-ghost" onClick={fecharAvisoSair}>Cancelar</button>
            <button type="button" className="btn btn-danger" onClick={confirmarSair}>{avisoSair.confirmar}</button>
          </>}
        >
          <p style={{ margin: 0, lineHeight: 1.5 }}>{avisoSair.texto}</p>
        </Modal>
      )}
      {!authed && !acessoNegado && (
        sessaoVerificada ? <LoginScreen /> : (
          <div className="content-loading" style={{ flexDirection: 'column', gap: 12, minHeight: '100vh' }}>
            <span className="spinner" />
            <span className="text-muted" style={{ fontSize: 13 }}>Verificando acesso…</span>
          </div>
        )
      )}
      {acessoNegado && (
        <AcessoNaoAutorizado email={user?.email} motivo={motivoNegado} onSair={handleLogout} />
      )}
      {authed && !acessoNegado && showMobileGate && (
        <ErrorBoundary>
          <MobileGate
            obras={obrasVisiveis}
            obrasLoaded={obrasLoaded}
            obrasOffline={obrasOffline}
            obrasDoAparelho={obrasDoAparelho}
            onRetryObras={() => setObrasRetryTick((t) => t + 1)}
            userProfile={userProfile}
            onLogout={pedirSair}
            onEnterFull={bypassMobileGate}
            onGoMedicao={(obraId) => {
              try { sessionStorage.setItem('mobile_focus_obra_id', obraId); } catch { /* ignore */ }
              handleOpenCronograma(obraId, 'medicao');
              setMobileFocus('medicao');
            }}
            onGoFotos={(obra) => { handleOpenObra(obra, 'fotos'); setMobileFocus('fotos'); }}
          />
        </ErrorBoundary>
      )}
      {authed && !acessoNegado && !showMobileGate && mobileFocus && (
        <div className="mobile-focus-shell">
          <div className="mobile-focus-header">
            <span className="mobile-focus-brand">
              <img src="/assets/soter-mark-white.png" alt="" style={{ width: 18, height: 18 }} />
              Soter · Gestão de Obras
            </span>
            <button type="button" className="icon-btn" title="Voltar" onClick={() => setMobileFocus(null)}>
              <Icon name="chevron-left" size={18} />
            </button>
          </div>
          <div className="mobile-focus-body">
            {/* Esta tela não tinha ErrorBoundary nenhum (diferente das views normais,
                remontadas com key={view} dentro de um por módulo) — uma exceção aqui
                antes só derrubava o conteúdo em branco, sem aviso nem recuperação. */}
            <ErrorBoundary>
              <React.Suspense fallback={<div className="content-loading" style={{ flexDirection: 'column', gap: 12 }}><span className="spinner" /><span className="text-muted" style={{ fontSize: 13 }}>Carregando…</span></div>}>
                {mobileFocus === 'medicao' && (
                  <CronogramaFull
                    initialObraId={cronogramaObraId}
                    initialTab="medicao"
                    obras={obrasVisiveis}
                    userProfile={userProfile}
                    hideChrome
                  />
                )}
                {mobileFocus === 'fotos' && (
                  <ObraDetail
                    obra={selectedObra}
                    initialTab="fotos"
                    userProfile={userProfile}
                    onBack={() => setMobileFocus(null)}
                    onObraUpdate={handleObraUpdate}
                    onObraDelete={handleObraDelete}
                    onOpenCronograma={handleOpenCronograma}
                    hideChrome
                  />
                )}
              </React.Suspense>
            </ErrorBoundary>
          </div>
        </div>
      )}
      {authed && !acessoNegado && !showMobileGate && !mobileFocus && (
    <div className={'app' + (sidebarPinned ? ' sidebar-pinned' : '')} data-screen-label={screenLabels[view] || view}>
      {modoMobileCompleto ? (
        <MobileFullNav
          view={view}
          cronogramaTab={cronogramaTab}
          adminTab={adminTab}
          user={user}
          userProfile={userProfile}
          obras={obrasVisiveis}
          onNavigate={handleNavigate}
          onCronogramaTabChange={setCronogramaTab}
          onAdminTabChange={setAdminTab}
          onAbrirFoco={abrirFocoNoCelular}
          onVoltarInicio={voltarAoInicioSimplificado}
          onLogout={pedirSair}
        />
      ) : (
      <Sidebar
        currentView={view === 'obra-detail' ? 'obras' : view === 'fisico-financeiro-detail' ? 'fisico-financeiro' : view}
        onNavigate={handleNavigate}
        user={user}
        userProfile={userProfile}
        onLogout={pedirSair}
        cronogramaTab={cronogramaTab}
        onCronogramaTabChange={setCronogramaTab}
        adminTab={adminTab}
        onAdminTabChange={setAdminTab}
        pinned={sidebarPinned}
        onPinChange={setSidebarPinned}
      />
      )}
      <div className="main">
        {modoMobileCompleto ? (
          <MobileFullHeader breadcrumb={buildBreadcrumb()} />
        ) : (
        <Topbar
          breadcrumb={buildBreadcrumb()}
        />
        )}
        <div className="content">
          <ErrorBoundary key={view}>
          {!obrasLoaded ? (
            <div className="content-loading" style={{ flexDirection: 'column', gap: 12 }}>
              <span className="spinner" />
              <span className="text-muted" style={{ fontSize: 13 }}>Carregando obras…</span>
            </div>
          ) : viewBloqueada ? (
            <AcessoNegado onVoltar={() => handleNavigate(primeiraViewLiberada)} />
          ) : (
          <React.Suspense fallback={<div className="content-loading"><span className="spinner" /></div>}>
          <LegadoMobile ativo={modoMobileCompleto && !telaJaAdaptada(view)}>
          {view === 'dashboard' && (
            // Sem a lista de obras (sem rede) o Dashboard diria "Nenhuma obra liberada
            // para o seu usuário", que é falso — mostra o aviso de conexão no lugar.
            obrasOffline && !obrasVisiveis.length
              ? <OfflineFallback onRetry={() => setObrasRetryTick((t) => t + 1)} />
              : (modoMobileCompleto
                  ? <TelaMobile ativo nome="dashboard"><DashboardMobile obras={obrasVisiveis} /></TelaMobile>
                  : <Dashboard obras={obrasVisiveis} onOpenObra={handleOpenObra} />)
          )}
          {view === 'obras' && (
            obrasOffline
              ? <OfflineFallback onRetry={() => setObrasRetryTick((t) => t + 1)} />
              : <TelaMobile ativo={modoMobileCompleto} nome="obras"><ObrasList onOpenObra={handleOpenObra} obras={obrasVisiveis} onObraCreate={handleObraCreate} onObraUpdate={handleObraUpdate} onObraDelete={handleObraDelete} userProfile={userProfile} /></TelaMobile>
          )}
          {view === 'obra-detail' && (
            <ObraDetail
              obra={selectedObra}
              userProfile={userProfile}
              onBack={() => handleNavigate('obras')}
              onObraUpdate={handleObraUpdate}
              onObraDelete={handleObraDelete}
              onOpenCronograma={handleOpenCronograma}
              initialTab={selectedObraInitialTab}
              initialCronoView={selectedObraInitialCronoView}
              onTabChange={(t) => { try { sessionStorage.setItem('nav_obra_tab', t); } catch { /* ignore */ } }}
              onCronoViewChange={(v) => { try { sessionStorage.setItem('nav_obra_crono_view', v); } catch { /* ignore */ } }}
              layoutMobileCompleto={modoMobileCompleto}
              onAbrirFotosMobile={abrirFotosDaObraAberta}
            />
          )}
          {view === 'orcamentos' && (
            <TelaMobile ativo={modoMobileCompleto} nome="orcamentos">
              <OrcamentosScreen
                onNovoOrcamento={() => setModal('novo-orcamento')}
                obras={obrasVisiveis}
                refreshKey={refreshOrcamentos}
                user={user}
                userProfile={userProfile}
                layoutMobileCompleto={modoMobileCompleto}
              />
            </TelaMobile>
          )}
          {view === 'cronograma' && (
            <>
              {cronogramaTab === 'gantt'      && <CronogramaFull initialObraId={cronogramaObraId} obras={obrasVisiveis} userProfile={userProfile} initialTab={cronogramaInitialTab} layoutMobileCompleto={modoMobileCompleto} onAbrirMedicaoMobile={(obraId) => abrirFocoNoCelular('medicao', { id: obraId })} onAbrirDistribuicao={moduloLiberado(userProfile, 'orc-x-cron') ? handleAbrirDistribuicao : undefined} />}
              {cronogramaTab === 'orc-x-cron' && moduloLiberado(userProfile, 'orc-x-cron') && <OrcamentoCronogramaScreen obras={obrasVisiveis} user={user} userProfile={userProfile} layoutMobileCompleto={modoMobileCompleto} alvoInicial={alvoPesos} onAlvoConsumido={() => setAlvoPesos(null)} />}
            </>
          )}
          {view === 'fisico-financeiro' && (
            <TelaMobile ativo={modoMobileCompleto} nome="fisico-financeiro"><FisicoFinanceiroList onOpenObra={handleOpenObraFF} obras={obrasVisiveis} /></TelaMobile>
          )}
          {view === 'fisico-financeiro-detail' && (
            <FisicoFinanceiroDetail
              obra={selectedObraFF}
              userProfile={userProfile}
              onBack={() => handleNavigate('fisico-financeiro')}
            />
          )}
          {view === 'mao-de-obra' && (
            <MaoDeObraEfetivo
              obras={obrasVisiveis}
              obraId={moObraId}
              onTrocarObra={handleTrocarObraMO}
              userProfile={userProfile}
              layoutMobileCompleto={modoMobileCompleto}
            />
          )}
          {/* 🔒 SEGURANÇA [VULN-3]: telas admin bloqueadas para não-admin no frontend */}
          {view === 'admin' && (
            userProfile?.perfil === 'admin' ? (
              <>
                <div className="tabs" style={{ marginBottom: 16 }}>
                  <button className={'tab' + (adminTab === 'usuarios'  ? ' active' : '')} onClick={() => setAdminTab('usuarios')}>Usuários</button>
                  <button className={'tab' + (adminTab === 'auditoria' ? ' active' : '')} onClick={() => setAdminTab('auditoria')}>Auditoria do Sistema</button>
                </div>
                {adminTab === 'usuarios'  && <UsuariosScreen obras={obras} user={user} />}
                {adminTab === 'auditoria' && <AuditoriaScreen obras={obras} user={user} />}
              </>
            ) : <AcessoNegado onVoltar={() => handleNavigate('dashboard')} />
          )}
          {view !== 'dashboard' && view !== 'obra-detail' && view !== 'obras' &&
           view !== 'orcamentos' &&
           view !== 'cronograma' && view !== 'admin' &&
           view !== 'fisico-financeiro' && view !== 'fisico-financeiro-detail' && view !== 'mao-de-obra' && (
            <PlaceholderModule view={view} onOpenObra={handleOpenObra} />
          )}
          </LegadoMobile>
          </React.Suspense>
          )}
          </ErrorBoundary>
        </div>
      </div>

      {/* Modals */}
      {modal === 'nova-obra' && <NovaObraModal onClose={() => setModal(null)} />}
      {modal === 'nova-medicao' && <NovaMedicaoModal onClose={() => setModal(null)} />}
      {modal === 'novo-orcamento' && (
        <NovoOrcamentoModal
          onClose={() => setModal(null)}
          obras={obras}
          user={user}
          onCreated={() => setRefreshOrcamentos(k => k + 1)}
        />
      )}
      {modal && typeof modal === 'object' && modal.type === 'compra' && (
        <SolicitarCompraModal insumo={modal.insumo} onClose={() => setModal(null)} />
      )}

      {/* Tweaks panel */}
      <TweaksPanel title="Tweaks">
        <TweakSection label="Aparência" />
        <TweakRadio label="Tema" value={tweaks.theme} onChange={v => setTweak('theme', v)}
          options={[{ value: 'light', label: 'Claro' }, { value: 'dark', label: 'Escuro' }]} />
        <TweakSelect label="Densidade" value={tweaks.density} onChange={v => setTweak('density', v)}
          options={[
            { value: 'compact', label: 'Compacta' },
            { value: 'default', label: 'Padrão' },
            { value: 'comfortable', label: 'Confortável' },
          ]} />
        <TweakColor label="Cor principal" value={tweaks.accent} onChange={v => setTweak('accent', v)}
          options={['#014386', '#0b5e8c', '#1d4ed8', '#0f766e', '#7c2d12']} />

        <TweakSection label="Navegação" />
        <TweakButton label="Dashboard" onClick={() => handleNavigate('dashboard')} />
        <TweakButton label="Obras" onClick={() => handleNavigate('obras')} />
        <TweakButton label="Detalhe da Obra A" onClick={() => handleOpenObra(AppData.obraAtual)} />
        <TweakButton label="Orçamentos" onClick={() => handleNavigate('orcamentos')} />
        <TweakButton label="Cronograma" onClick={() => handleNavigate('cronograma')} />

        <TweakSection label="Modais" />
        <TweakButton label="Nova obra" onClick={() => setModal('nova-obra')} secondary />
        <TweakButton label="Nova medição" onClick={() => setModal('nova-medicao')} secondary />
        <TweakButton label="Sair (voltar ao login)" onClick={() => setAuthed(false)} secondary />
      </TweaksPanel>
    </div>
      )}
    </>
  );
};

// Primeiro toque/tecla desde que a página abriu: depois disso o app não recarrega sozinho
// (a pessoa pode estar no meio de algo que ainda não foi guardado, ex.: fotos escolhidas
// no modal antes de salvar).
let interagiuDesdeQueAbriu = false;
if (typeof window !== 'undefined') {
  const marcar = () => { interagiuDesdeQueAbriu = true; };
  window.addEventListener('pointerdown', marcar, { once: true, capture: true });
  window.addEventListener('keydown', marcar, { once: true, capture: true });
}
// Janela "acabou de abrir" em que dá pra trocar de versão sem atrapalhar.
const JANELA_ATUALIZAR_AO_ABRIR_MS = 20000;
// A página veio da rede, não da cópia guardada: o service worker ativo não atende pedidos
// (os quebrados das v4.18.2 a v4.18.12, que não guardavam nada). A versão nova então é a
// mesma que está na tela: ativar já, SEM recarregar (ver onNeedReload), deixa o aparelho
// pronto pra abrir sem internet. Sem isso ele podia ir pra obra sem cópia offline e abrir
// em branco lá. Só no Chrome/Chromium (Android, Samsung, Edge), onde workerStart = 0 foi
// conferido nesse caso; Firefox e Safari dão 0 até com o SW bom atendendo.
const paginaVeioDaRede = (() => {
  try {
    if (!/Chrome\/\d+/.test(navigator.userAgent)) return false;
    const nav = performance.getEntriesByType('navigation')[0];
    return !!navigator.serviceWorker?.controller && !!nav && nav.workerStart === 0;
  } catch { return false; }
})();

// Nova versão do app (service worker atualizado em segundo plano). O botão "Atualizar"
// sozinho não bastava: no celular o aviso passava despercebido (ficava atrás da faixa de
// totais e do botão da câmera) e o aparelho seguia dias na versão antiga. Agora:
// - versão nova pronta logo que o app abre, antes de a pessoa tocar em qualquer coisa:
//   aplica sozinha (recarrega uma vez). O que foi preenchido já está guardado no aparelho
//   (fila de envio) e o reload volta pra mesma tela (sessionStorage);
// - versão nova chegando com o app em uso: não recarrega debaixo da pessoa. Fica o aviso
//   no topo da tela e, se ela não tocar, aplica na próxima abertura (a versão nova fica
//   esperando instalada e cai no primeiro caso).
const PwaUpdateBanner = () => {
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onOfflineReady() {
      logger.info('app shell disponível offline (1ª visita concluída)', { module: 'pwa' });
    },
    // Chamado quando a versão nova assume. Com a página vinda da rede ela já é a versão
    // nova: não recarrega (nada some da tela, nem com a câmera aberta).
    onNeedReload() {
      if (paginaVeioDaRede) return;
      window.location.reload();
    },
  });
  const acabouDeAbrir = paginaVeioDaRede || (!interagiuDesdeQueAbriu && performance.now() < JANELA_ATUALIZAR_AO_ABRIR_MS);
  React.useEffect(() => {
    if (needRefresh && acabouDeAbrir) {
      logger.info('versão nova aplicada ao abrir o app', { module: 'pwa', paginaVeioDaRede });
      updateServiceWorker(true);
    }
  }, [needRefresh]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!needRefresh || acabouDeAbrir) return null;
  return (
    <div className="card" style={{ position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, width: 'calc(100% - 24px)', maxWidth: 420 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, padding: 14 }}>
        <Icon name="download" size={16} />
        <span style={{ flex: 1 }}>Nova versão disponível. Toque em Atualizar (ou ela entra sozinha na próxima vez que abrir o app).</span>
        <button className="btn btn-primary" style={{ padding: '4px 12px', flexShrink: 0 }} onClick={() => updateServiceWorker(true)}>
          Atualizar
        </button>
      </div>
    </div>
  );
};

// Celular com a página em tamanho de computador (janela de ~980px encolhida na tela): "Versão para
// computador" do Chrome, que vale por site e sobrevive a atualizar puxando a tela. Não dá para corrigir
// por dentro da página (nesse modo o navegador ignora o viewport), então só avisa como desligar. Fica
// no TOPO (embaixo, o gesto do Android e overlays cobrem) e volta depois de recarregar enquanto o
// problema continuar: "Entendi" só fecha até a próxima carga. Como a janela é larga e vai encolhida na
// tela, o aviso é ampliado pela mesma proporção para ficar legível.
const AvisoSiteDeComputador = () => {
  const [ativo, setAtivo] = React.useState(() => ehSiteDeComputadorNoToque(lerAmbienteDeTela()));
  const [dispensado, setDispensado] = React.useState(false);
  React.useEffect(() => {
    const atualizar = () => setAtivo(ehSiteDeComputadorNoToque(lerAmbienteDeTela()));
    window.addEventListener('resize', atualizar);
    return () => window.removeEventListener('resize', atualizar);
  }, []);
  if (!ativo || dispensado) return null;
  const amb = lerAmbienteDeTela();
  const larguraTela = amb.larguraTela || amb.menorLadoTela;
  const escala = Math.min(3, Math.max(1, amb.largura / larguraTela));
  return (
    <div style={{ position: 'fixed', left: 0, top: 0, zIndex: 1001, width: `${100 / escala}%`, transform: `scale(${escala})`, transformOrigin: 'top left' }}>
      <div className="card" style={{ margin: 8, borderColor: 'var(--warning)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, padding: 12 }}>
          <span style={{ flex: 1 }}>
            A tela está em tamanho de computador (tudo pequeno). No Chrome, abra o menu (três pontos) e desmarque "Versão para computador". Se usa o app instalado, faça isso no Chrome e abra o app de novo.
          </span>
          <button className="btn btn-primary" style={{ padding: '4px 12px', flexShrink: 0 }} onClick={() => setDispensado(true)}>
            Entendi
          </button>
        </div>
      </div>
    </div>
  );
};

const App = () => (
  <ToastProvider>
    <AppInner />
    <PwaUpdateBanner />
    <AvisoSiteDeComputador />
  </ToastProvider>
);

// Placeholder for modules not yet built
const PlaceholderModule = ({ view, onOpenObra }) => {
  const titles = {};
  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">{titles[view] || view}</h1>
          <div className="page-subtitle">Módulo disponível em breve</div>
        </div>
      </div>
      <div className="card" style={{ padding: '80px 24px', textAlign: 'center' }}>
        <div style={{
          width: 72, height: 72, borderRadius: 16,
          background: 'var(--brand-tint)', color: 'var(--brand)',
          display: 'grid', placeItems: 'center', margin: '0 auto 18px',
        }}>
          <Icon name="layers" size={32} />
        </div>
        <h2 style={{ margin: '0 0 6px', fontSize: 18, letterSpacing: '-0.01em' }}>Módulo em desenvolvimento</h2>
        <div className="text-muted" style={{ maxWidth: 420, margin: '0 auto', fontSize: 13.5 }}>
          Este módulo será disponibilizado em uma próxima sprint. Por enquanto, explore as outras telas pelo menu lateral.
        </div>
      </div>
    </>
  );
};

const AcessoNegado = ({ onVoltar }) => (
  <div style={{ padding: '80px 24px', textAlign: 'center' }}>
    <div style={{
      width: 72, height: 72, borderRadius: 16,
      background: '#fef2f2', color: '#b91c1c',
      display: 'grid', placeItems: 'center', margin: '0 auto 18px',
    }}>
      <Icon name="shield" size={32} />
    </div>
    <h2 style={{ margin: '0 0 6px', fontSize: 18 }}>Acesso restrito</h2>
    <p style={{ color: 'var(--text-muted)', maxWidth: 360, margin: '0 auto 24px', fontSize: 13.5 }}>
      Esta área é exclusiva para administradores do sistema.
    </p>
    <button
      onClick={onVoltar}
      style={{ padding: '8px 20px', background: 'var(--brand,#014386)', color: '#fff',
               border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 14 }}
    >
      Voltar ao Dashboard
    </button>
  </div>
);

export { App };
