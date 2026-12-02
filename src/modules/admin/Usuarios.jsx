import React from 'react';
import { Icon } from '../../components/Icons';
import { useToast } from '../../components/Modals';
import { AppData } from '../../utils/data';
import { usuariosService } from './usuarios.service';
import { logger } from '../../services/logger';
import { friendlyError } from '../../utils/friendlyError';
import { MODULOS as TODOS_MODULOS, MODULOS_IDS as TODOS_MODULOS_IDS, MODULO_ABAS } from '../../config/modulos';
import { GerenciarFuncoesModal } from './GerenciarFuncoesModal';
import { nomeDaFuncao, ordenarFuncoes } from './funcoesPure';

const MOCK_USUARIOS = [
  { id: 'USR-001', nome: 'Administrador Sistema', email: 'admin@empresa.com.br', telefone: '', perfil: 'admin', obrasIds: [], status: 'ativo', dataCadastro: '10/01/2024', ultimoAcesso: '24/05/2024 09:15' },
  { id: 'USR-002', nome: 'João da Silva', email: 'joao.silva@empresa.com.br', telefone: '(11) 99999-0001', perfil: 'usuario', obrasIds: ['OB-001', 'OB-002'], status: 'ativo', dataCadastro: '15/01/2024', ultimoAcesso: '23/05/2024 16:40' },
  { id: 'USR-003', nome: 'Maria Oliveira', email: 'maria.oliveira@empresa.com.br', telefone: '(11) 99999-0002', perfil: 'usuario', obrasIds: ['OB-001', 'OB-003', 'OB-004'], status: 'ativo', dataCadastro: '20/01/2024', ultimoAcesso: '22/05/2024 11:30' },
  { id: 'USR-004', nome: 'Carlos Souza', email: 'carlos.souza@empresa.com.br', telefone: '(11) 99999-0003', perfil: 'usuario', obrasIds: ['OB-002'], status: 'inativo', dataCadastro: '05/02/2024', ultimoAcesso: '10/05/2024 08:20' },
  { id: 'USR-005', nome: 'Fernanda Lima', email: 'fernanda.lima@empresa.com.br', telefone: '(11) 99999-0004', perfil: 'usuario', obrasIds: ['OB-001', 'OB-002', 'OB-003', 'OB-005'], status: 'ativo', dataCadastro: '12/02/2024', ultimoAcesso: '24/05/2024 07:50' },
];

// TODOS_MODULOS, TODOS_MODULOS_IDS e MODULO_ABAS vêm da fonte única em
// config/modulos.js — assim menu e cadastro nunca ficam dessincronizados.

// Novo usuário começa SEM nada marcado (obras e módulos): quem cadastra libera o que for preciso.
// Cuidado: lista de módulos vazia significa "todos" no banco e em permissions.js (convenção antiga),
// por isso o salvar de usuário comum exige ao menos um módulo marcado (ver handleSalvar).
// funcaoId é texto ('' = sem função) porque vem de um <select>; é só rótulo, não mexe em permissão.
const FORM_VAZIO = { nome: '', email: '', telefone: '', status: 'ativo', perfil: 'usuario', funcaoId: '', obrasIds: [], modulosIds: [], abasIds: [], modulosReadonlyIds: [], abasReadonlyIds: [] };
const PER_PAGE = 10;

const BadgePerfil = ({ perfil }) => (
  <span style={{
    display: 'inline-block', padding: '2px 10px', borderRadius: 20, fontSize: 12, fontWeight: 600,
    background: perfil === 'admin' ? 'var(--brand-tint)' : '#f1f5f9',
    color: perfil === 'admin' ? 'var(--brand)' : '#64748b',
    border: `1px solid ${perfil === 'admin' ? 'var(--brand)' : '#e2e8f0'}`,
  }}>
    {perfil === 'admin' ? 'Administrador' : 'Usuário'}
  </span>
);

const BadgeStatus = ({ status }) => (
  <span style={{
    display: 'inline-block', padding: '2px 10px', borderRadius: 20, fontSize: 12, fontWeight: 600,
    background: status === 'ativo' ? '#dcfce7' : '#fee2e2',
    color: status === 'ativo' ? '#15803d' : '#b91c1c',
  }}>
    {status === 'ativo' ? 'Ativo' : 'Inativo'}
  </span>
);

const transformar = (u) => ({
  ...u,
  obrasIds: (u.user_obras || []).map(uo => uo.obra_id),
  modulosIds: u.modulos_ids?.length ? u.modulos_ids : TODOS_MODULOS_IDS,
  abasIds: u.abas_ids || [],
  modulosReadonlyIds: u.modulos_readonly_ids || [],
  abasReadonlyIds: u.abas_readonly_ids || [],
  dataCadastro: u.created_at ? new Date(u.created_at).toLocaleDateString('pt-BR') : '—',
  ultimoAcesso: u.ultimo_acesso ? new Date(u.ultimo_acesso).toLocaleString('pt-BR') : '—',
  ultimaAtualizacao: u.updated_at ? new Date(u.updated_at).toLocaleString('pt-BR') : '—',
});

const UsuariosScreen = ({ obras = [] }) => {
  const toast = useToast();
  const listaObras = obras.length > 0 ? obras : AppData.obras;

  const [usuarios, setUsuarios] = React.useState([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [erroCarregar, setErroCarregar] = React.useState(null);
  const [editando, setEditando] = React.useState(null);
  const [search, setSearch] = React.useState('');
  const [filterStatus, setFilterStatus] = React.useState('todos');
  const [pagina, setPagina] = React.useState(1);
  const [form, setForm] = React.useState(FORM_VAZIO);
  const [obraSearch, setObraSearch] = React.useState('');
  const [salvando, setSalvando] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(null);
  const [conviteEnviado, setConviteEnviado] = React.useState(null);
  // Catálogo de funções. `funcoesOk` fica falso quando a leitura falha (migration ainda não aplicada
  // no banco): aí a coluna, o filtro e o campo somem e nada de funcao_id vai nas requisições,
  // em vez de quebrar a tela inteira de usuários.
  const [funcoes, setFuncoes] = React.useState([]);
  const [funcoesOk, setFuncoesOk] = React.useState(false);
  const [filterFuncao, setFilterFuncao] = React.useState(''); // '' = todas, 'sem' = sem função, ou o id
  const [gerenciandoFuncoes, setGerenciandoFuncoes] = React.useState(false);
  const formRef = React.useRef(null);

  const carregarFuncoes = React.useCallback(async () => {
    const { data, error } = await usuariosService.listarFuncoes();
    if (error) {
      logger.warn('funções de usuário indisponíveis (migration aplicada?)', { module: 'admin', action: 'listarFuncoes', err: error });
      setFuncoesOk(false);
      setFuncoes([]);
      return;
    }
    setFuncoes(ordenarFuncoes(data || []));
    setFuncoesOk(true);
  }, []);
  React.useEffect(() => { carregarFuncoes(); }, [carregarFuncoes]);

  // Função excluída que estava no filtro: volta para "todas" (senão a lista ficaria vazia sem explicação).
  React.useEffect(() => {
    if (funcoesOk && filterFuncao && filterFuncao !== 'sem' && !funcoes.some(f => String(f.id) === filterFuncao)) setFilterFuncao('');
  }, [funcoes, funcoesOk, filterFuncao]);

  const carregarUsuarios = React.useCallback(async () => {
    setLoading(true);
    const { data, error, count } = await usuariosService.listar({ page: pagina, perPage: PER_PAGE, busca: search, status: filterStatus, funcaoId: funcoesOk ? filterFuncao : '' });
    if (error) {
      logger.error('erro ao carregar usuarios', { module: 'admin', action: 'listarUsuarios', err: error });
      setErroCarregar(friendlyError(error));
      setUsuarios(MOCK_USUARIOS);
      setTotal(MOCK_USUARIOS.length);
    } else {
      setErroCarregar(null);
      setUsuarios((data || []).map(transformar));
      setTotal(count ?? 0);
    }
    setLoading(false);
  }, [pagina, search, filterStatus, filterFuncao, funcoesOk]);

  // Debounce (busca no servidor por tecla) + refetch em mudança de página/filtro
  React.useEffect(() => {
    const t = setTimeout(carregarUsuarios, 250);
    return () => clearTimeout(t);
  }, [carregarUsuarios]);

  // Filtro e paginação são no servidor; a página já vem pronta.
  const totalPaginas = Math.max(1, Math.ceil(total / PER_PAGE));
  const paginaAtual = pagina;
  const paginados = usuarios;

  React.useEffect(() => { setPagina(1); }, [search, filterStatus, filterFuncao]);

  const obrasFiltradas = React.useMemo(() =>
    obraSearch ? listaObras.filter(o => o.nome.toLowerCase().includes(obraSearch.toLowerCase())) : listaObras,
    [listaObras, obraSearch]
  );

  const todasSelecionadas = obrasFiltradas.length > 0 && obrasFiltradas.every(o => form.obrasIds.includes(o.id));

  const abrirForm = (usuario) => {
    if (usuario === 'novo') {
      setForm({ ...FORM_VAZIO });
    } else {
      setForm({ nome: usuario.nome, email: usuario.email, telefone: usuario.telefone || '', status: usuario.status, perfil: usuario.perfil, funcaoId: usuario.funcao_id != null ? String(usuario.funcao_id) : '', obrasIds: [...(usuario.obrasIds || [])], modulosIds: [...(usuario.modulosIds || TODOS_MODULOS_IDS)], abasIds: [...(usuario.abasIds || [])], modulosReadonlyIds: [...(usuario.modulosReadonlyIds || [])], abasReadonlyIds: [...(usuario.abasReadonlyIds || [])] });
    }
    setEditando(usuario);
    setObraSearch('');
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  const fecharForm = () => { setEditando(null); setForm(FORM_VAZIO); setObraSearch(''); };

  const handleSalvar = async () => {
    if (!form.nome.trim() || !form.email.trim()) return;
    const email = form.email.trim();
    // Formato básico + domínio corporativo — o cadastro só autoriza o e-mail pro SSO
    // (a conta é criada no 1º login Microsoft, ver comentário abaixo), então um e-mail
    // com formato errado ou fora do domínio nunca vai conseguir entrar de verdade.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast('Informe um e-mail válido.', { tone: 'error', icon: 'alert' });
      return;
    }
    if (!email.toLowerCase().endsWith('@soter.com.br')) {
      toast('O e-mail deve ser do domínio corporativo (@soter.com.br).', { tone: 'error', icon: 'alert' });
      return;
    }
    // Lista vazia vira "todos os módulos" (permissions.js moduloLiberado e o cadastro de usuários
    // antigos): salvar um usuário comum sem módulo marcado daria acesso a tudo, o oposto do que o
    // formulário mostra. Admin não depende da lista.
    if (form.perfil !== 'admin' && form.modulosIds.length === 0) {
      toast('Marque ao menos um módulo para o usuário.', { tone: 'error', icon: 'alert' });
      return;
    }
    setSalvando(true);
    const payload = {
      nome: form.nome.trim(),
      email,
      telefone: form.telefone.trim() || null,
      perfil: form.perfil,
      status: form.status,
      modulos_ids: form.modulosIds,
      abas_ids: form.abasIds,
      modulos_readonly_ids: form.modulosReadonlyIds,
      abas_readonly_ids: form.abasReadonlyIds,
      // Só com o catálogo disponível: sem a coluna no banco, mandar a chave faria o salvar falhar.
      ...(funcoesOk ? { funcao_id: form.funcaoId === '' ? null : Number(form.funcaoId) } : {}),
    };
    try {
      if (editando === 'novo') {
        // SSO: apenas autoriza o e-mail (perfil + obras). Conta criada no 1º login Microsoft.
        const { data: novo, error } = await usuariosService.criar(payload, form.obrasIds);
        if (error) throw error;
        setConviteEnviado({ email: novo?.email || payload.email });
      } else {
        const { error } = await usuariosService.atualizar(editando.id, payload);
        if (error) throw error;
        // Confere o erro dos dois passos: antes um vínculo recusado pelo banco passava como
        // salvo. Se der erro o formulário continua aberto e salvar de novo refaz o par.
        const { error: desvincErr } = await usuariosService.desvincularObras(editando.id);
        if (desvincErr) throw desvincErr;
        if (form.obrasIds.length > 0) {
          const { error: vincErr } = await usuariosService.vincularObras(editando.id, form.obrasIds);
          if (vincErr) throw vincErr;
        }
      }
      await carregarUsuarios();
      fecharForm();
    } catch (err) {
      logger.error('erro ao salvar usuario', { module: 'admin', action: 'salvarUsuario', err });
      toast('Erro ao salvar. ' + friendlyError(err), { tone: 'error', icon: 'alert' });
    }
    setSalvando(false);
  };

  const handleExcluir = async (u) => {
    const { error } = await usuariosService.excluir(u.id);
    if (error) {
      logger.error('erro ao excluir usuario', { module: 'admin', action: 'excluirUsuario', err: error });
      toast('Erro ao excluir. ' + friendlyError(error), { tone: 'error', icon: 'alert' });
      return;
    }
    setConfirmDelete(null);
    if (editando && editando !== 'novo' && editando.id === u.id) fecharForm();
    await carregarUsuarios();
  };

  const toggleModulo = (id) => {
    setForm(f => ({
      ...f,
      modulosIds: f.modulosIds.includes(id) ? f.modulosIds.filter(m => m !== id) : [...f.modulosIds, id],
      // Módulo desmarcado não faz sentido ficar marcado como "somente visualização"
      // (nem no módulo inteiro, nem em nenhuma aba dele — evita vínculo órfão)
      modulosReadonlyIds: f.modulosIds.includes(id) ? f.modulosReadonlyIds.filter(m => m !== id) : f.modulosReadonlyIds,
      abasReadonlyIds: f.modulosIds.includes(id) ? f.abasReadonlyIds.filter(a => !a.startsWith(`${id}.`)) : f.abasReadonlyIds,
    }));
  };

  // Define se um módulo é "somente visualização" (true) ou "editar" (false) para o usuário
  const setModuloReadonly = (modId, readonly) => {
    setForm(f => ({
      ...f,
      modulosReadonlyIds: readonly
        ? [...new Set([...f.modulosReadonlyIds, modId])]
        : f.modulosReadonlyIds.filter(m => m !== modId),
    }));
  };

  // Verifica se uma aba está habilitada para o usuário
  const isAbaChecked = (modId, abaId) => {
    const hasAnyForMod = form.abasIds.some(a => a.startsWith(`${modId}.`));
    if (!hasAnyForMod) return true; // sem restrição → tudo habilitado
    return form.abasIds.includes(`${modId}.${abaId}`);
  };

  // Alterna a restrição de uma aba específica
  const toggleAba = (modId, abaId) => {
    const key = `${modId}.${abaId}`;
    const abas = MODULO_ABAS[modId] || [];
    const hasAnyForMod = form.abasIds.some(a => a.startsWith(`${modId}.`));
    if (!hasAnyForMod) {
      // Primeira restrição neste módulo: inicializa com todas as abas exceto a desmarcada
      // Aba desmarcada (escondida) não faz sentido ficar com "somente visualização" pendente.
      const permitidas = abas.filter(a => a.id !== abaId).map(a => `${modId}.${a.id}`);
      setForm(f => ({ ...f, abasIds: [...f.abasIds, ...permitidas], abasReadonlyIds: f.abasReadonlyIds.filter(a => a !== key) }));
    } else {
      const ficaVisivel = !form.abasIds.includes(key);
      setForm(f => ({
        ...f,
        abasIds: f.abasIds.includes(key)
          ? f.abasIds.filter(a => a !== key)
          : [...f.abasIds, key],
        abasReadonlyIds: ficaVisivel ? f.abasReadonlyIds : f.abasReadonlyIds.filter(a => a !== key),
      }));
    }
  };

  // Remove todas as restrições de abas de um módulo (libera tudo)
  const liberarTodasAbas = (modId) =>
    setForm(f => ({ ...f, abasIds: f.abasIds.filter(a => !a.startsWith(`${modId}.`)) }));

  // Define se uma aba específica é "somente visualização" (true) ou "editar" (false)
  const isAbaReadonly = (modId, abaId) => form.abasReadonlyIds.includes(`${modId}.${abaId}`);
  const toggleAbaReadonly = (modId, abaId, readonly) => {
    const key = `${modId}.${abaId}`;
    setForm(f => ({
      ...f,
      abasReadonlyIds: readonly
        ? [...new Set([...f.abasReadonlyIds, key])]
        : f.abasReadonlyIds.filter(a => a !== key),
    }));
  };

  const toggleObra = (obraId) => {
    setForm(f => ({
      ...f,
      obrasIds: f.obrasIds.includes(obraId) ? f.obrasIds.filter(id => id !== obraId) : [...f.obrasIds, obraId],
    }));
  };

  const toggleTodas = () => {
    const ids = obrasFiltradas.map(o => o.id);
    setForm(f => ({
      ...f,
      obrasIds: todasSelecionadas ? f.obrasIds.filter(id => !ids.includes(id)) : [...new Set([...f.obrasIds, ...ids])],
    }));
  };

  // A coluna "Função" entra logo depois de "Perfil" e só quando o catálogo está disponível.
  const colunas = ['Nome', 'E-mail', 'Perfil', ...(funcoesOk ? ['Função'] : []), 'Obras Liberadas', 'Status', 'Data de Cadastro', 'Último Acesso', 'Última Atualização', 'Ações'];

  const obrasLabel = (u) => {
    if (u.perfil === 'admin') return 'Todas as obras';
    // Conta só vínculos que ainda apontam pra uma obra existente — user_obras
    // acumula linhas órfãs quando uma obra é excluída (sem FK/cascade hoje).
    const idsValidos = new Set(listaObras.map(o => o.id));
    const n = (u.obrasIds || []).filter(id => idsValidos.has(id)).length;
    return n === 0 ? 'Nenhuma' : n === 1 ? '1 obra' : `${n} obras`;
  };

  return (
    <div>
      {/* Banner de acesso autorizado */}
      {conviteEnviado && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: '#dcfce7', border: '1px solid #86efac', borderRadius: 10, padding: '14px 18px', marginBottom: 20 }}>
          <Icon name="check" size={18} style={{ color: '#15803d', flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <strong style={{ fontSize: 14, color: '#14532d' }}>Acesso autorizado!</strong>
            <div style={{ fontSize: 13, color: '#15803d', marginTop: 2 }}>
              <strong>{conviteEnviado?.email}</strong> já pode entrar pelo login corporativo Microsoft. Não é necessária senha.
            </div>
          </div>
          <button onClick={() => setConviteEnviado(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#15803d', padding: 4 }}>
            <Icon name="x" size={16} />
          </button>
        </div>
      )}

      {/* Cabeçalho */}
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div style={{ width: 44, height: 44, borderRadius: 12, background: 'var(--brand-tint)', color: 'var(--brand)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
            <Icon name="user" size={22} />
          </div>
          <div>
            <h1 className="page-title">Configurações / Usuários</h1>
            <div className="page-subtitle">Gerencie os usuários do sistema e defina o acesso às obras.</div>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => abrirForm('novo')}>
            <Icon name="plus" size={15} /> Novo Usuário
          </button>
        </div>
      </div>

      {/* Lista */}
      <div className="card" style={{ marginBottom: 24, padding: '24px 24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Lista de Usuários</h3>
          {loading && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Carregando...</span>}
          {erroCarregar && <span style={{ fontSize: 12, color: '#b91c1c' }}>Usando dados locais — {erroCarregar}</span>}
        </div>
        <div className="row" style={{ gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 220, maxWidth: 380 }}>
            <Icon name="search" size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
            <input className="input" style={{ paddingLeft: 32, width: '100%' }} placeholder="Buscar por nome ou e-mail..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <select className="input" style={{ width: 180 }} value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
            <option value="todos">Todos os status</option>
            <option value="ativo">Ativo</option>
            <option value="inativo">Inativo</option>
          </select>
          {funcoesOk && (
            <>
              <select className="input" style={{ width: 200 }} value={filterFuncao} onChange={e => setFilterFuncao(e.target.value)} aria-label="Filtrar por função">
                <option value="">Todas as funções</option>
                <option value="sem">Sem função</option>
                {funcoes.map(f => <option key={f.id} value={String(f.id)}>{f.nome}</option>)}
              </select>
              <button className="btn btn-ghost" onClick={() => setGerenciandoFuncoes(true)}>
                <Icon name="cog" size={14} /> Gerenciar funções
              </button>
            </>
          )}
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border)' }}>
                {colunas.map(h => (
                  <th key={h} style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 600, color: 'var(--text-muted)', whiteSpace: 'nowrap', fontSize: 12.5 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginados.length === 0 ? (
                <tr><td colSpan={colunas.length} style={{ padding: '48px 12px', textAlign: 'center', color: 'var(--text-muted)' }}>Nenhum usuário encontrado.</td></tr>
              ) : paginados.map((u, i) => (
                <tr key={u.id} style={{ borderBottom: '1px solid var(--border)', background: i % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.012)' }}>
                  <td style={{ padding: '11px 12px', fontWeight: 500 }}>{u.nome}</td>
                  <td style={{ padding: '11px 12px', color: 'var(--text-muted)' }}>{u.email}</td>
                  <td style={{ padding: '11px 12px' }}><BadgePerfil perfil={u.perfil} /></td>
                  {funcoesOk && (
                    <td style={{ padding: '11px 12px', whiteSpace: 'nowrap', color: nomeDaFuncao(funcoes, u.funcao_id) ? 'var(--text)' : 'var(--text-muted)' }}>
                      {nomeDaFuncao(funcoes, u.funcao_id) || '—'}
                    </td>
                  )}
                  <td style={{ padding: '11px 12px', color: 'var(--text-muted)' }}>{obrasLabel(u)}</td>
                  <td style={{ padding: '11px 12px' }}><BadgeStatus status={u.status} /></td>
                  <td style={{ padding: '11px 12px', color: 'var(--text-muted)' }}>{u.dataCadastro}</td>
                  <td style={{ padding: '11px 12px', color: 'var(--text-muted)' }}>{u.ultimoAcesso}</td>
                  <td style={{ padding: '11px 12px', color: 'var(--text-muted)' }}>{u.ultimaAtualizacao}</td>
                  <td style={{ padding: '11px 12px' }}>
                    <div className="row" style={{ gap: 4 }}>
                      <button className="icon-btn" title="Editar" onClick={() => abrirForm(u)}>
                        <Icon name="edit" size={15} style={{ color: 'var(--brand)' }} />
                      </button>
                      <button className="icon-btn" title="Excluir" onClick={() => setConfirmDelete(u)}>
                        <Icon name="trash" size={15} style={{ color: '#b91c1c' }} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Paginação */}
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 14, flexWrap: 'wrap', gap: 8 }}>
          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Mostrando {total === 0 ? 0 : (paginaAtual - 1) * PER_PAGE + 1}–{Math.min(paginaAtual * PER_PAGE, total)} de {total} usuário{total !== 1 ? 's' : ''}
          </span>
          {totalPaginas > 1 && (
            <div className="row" style={{ gap: 4 }}>
              <button className="icon-btn" disabled={paginaAtual === 1} onClick={() => setPagina(1)}><Icon name="chevron-left" size={13} /><Icon name="chevron-left" size={13} style={{ marginLeft: -6 }} /></button>
              <button className="icon-btn" disabled={paginaAtual === 1} onClick={() => setPagina(p => p - 1)}><Icon name="chevron-left" size={14} /></button>
              {Array.from({ length: Math.min(5, totalPaginas) }, (_, i) => {
                const pg = Math.max(1, Math.min(totalPaginas - 4, paginaAtual - 2)) + i;
                if (pg > totalPaginas) return null;
                return (
                  <button key={pg} onClick={() => setPagina(pg)}
                    style={{ minWidth: 32, height: 32, borderRadius: 6, border: '1px solid var(--border)', background: pg === paginaAtual ? 'var(--brand)' : 'transparent', color: pg === paginaAtual ? '#fff' : 'var(--text)', cursor: 'pointer', fontSize: 13, fontWeight: pg === paginaAtual ? 600 : 400 }}>
                    {pg}
                  </button>
                );
              })}
              <button className="icon-btn" disabled={paginaAtual === totalPaginas} onClick={() => setPagina(p => p + 1)}><Icon name="chevron-right" size={14} /></button>
              <button className="icon-btn" disabled={paginaAtual === totalPaginas} onClick={() => setPagina(totalPaginas)}><Icon name="chevron-right" size={13} /><Icon name="chevron-right" size={13} style={{ marginLeft: -6 }} /></button>
            </div>
          )}
        </div>
      </div>

      {/* Formulário Cadastro / Edição */}
      {editando && (
        <div ref={formRef} className="card" style={{ padding: '24px 24px' }}>
          <h3 style={{ margin: '0 0 20px', fontSize: 15, fontWeight: 600 }}>
            {editando === 'novo' ? 'Cadastro de Usuário' : 'Edição de Usuário'}
          </h3>

          <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr 300px 260px', gridTemplateRows: 'auto auto', gap: 20 }}>

            {/* Coluna 1 — Dados Básicos */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '20px 18px', gridColumn: 1, gridRow: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 16 }}>Dados Básicos</div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 5 }}>Nome <span style={{ color: '#b91c1c' }}>*</span></label>
                <input className="input" style={{ width: '100%' }} placeholder="Nome completo" value={form.nome} onChange={e => setForm(f => ({ ...f, nome: e.target.value }))} />
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 5 }}>E-mail <span style={{ color: '#b91c1c' }}>*</span></label>
                <input className="input" style={{ width: '100%' }} type="email" placeholder="email@empresa.com.br" value={form.email}
                  onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
              </div>
              <div style={{ marginBottom: funcoesOk ? 12 : 0 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 5 }}>Status <span style={{ color: '#b91c1c' }}>*</span></label>
                <select className="input" style={{ width: '100%' }} value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}>
                  <option value="ativo">Ativo</option>
                  <option value="inativo">Inativo</option>
                </select>
              </div>
              {funcoesOk && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 5 }}>
                    <label htmlFor="usuario-funcao" style={{ fontSize: 13, fontWeight: 500 }}>Função</label>
                    <button type="button" style={{ background: 'none', border: 'none', color: 'var(--brand)', fontSize: 12.5, cursor: 'pointer', padding: 0, fontWeight: 500 }}
                      onClick={() => setGerenciandoFuncoes(true)}>
                      Gerenciar funções
                    </button>
                  </div>
                  <select id="usuario-funcao" className="input" style={{ width: '100%' }} value={form.funcaoId} onChange={e => setForm(f => ({ ...f, funcaoId: e.target.value }))}>
                    <option value="">Sem função</option>
                    {funcoes.map(f => <option key={f.id} value={String(f.id)}>{f.nome}</option>)}
                  </select>
                  <div style={{ marginTop: 5, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                    Só identifica o usuário na lista. Não muda o que ele acessa.
                  </div>
                </div>
              )}
              {editando === 'novo' && (
                <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  O acesso é feito pela conta Microsoft da organização. Ao autorizar o e-mail,
                  o usuário entra direto pelo login corporativo, sem senha.
                </div>
              )}
            </div>

            {/* Coluna 2 — Perfil de Acesso */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '20px 18px', gridColumn: 2, gridRow: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 16 }}>Perfil de Acesso</div>
              {[
                { value: 'admin', icon: 'shield', label: 'Administrador', desc: 'Acesso total ao sistema. Visualiza todas as obras, módulos e configurações, poderá gerenciar usuários.' },
                { value: 'usuario', icon: 'user', label: 'Usuário', desc: 'Acesso restrito às obras liberadas. Selecione as obras que o usuário poderá acessar.' },
              ].map(opt => (
                <div key={opt.value} onClick={() => setForm(f => ({ ...f, perfil: opt.value }))}
                  style={{ border: `2px solid ${form.perfil === opt.value ? 'var(--brand)' : 'var(--border)'}`, borderRadius: 10, padding: '14px 16px', marginBottom: 10, cursor: 'pointer', background: form.perfil === opt.value ? 'var(--brand-tint)' : 'var(--surface)', transition: 'border-color 0.15s, background 0.15s' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    <div style={{ width: 18, height: 18, borderRadius: '50%', border: `2px solid ${form.perfil === opt.value ? 'var(--brand)' : 'var(--border)'}`, background: form.perfil === opt.value ? 'var(--brand)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      {form.perfil === opt.value && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff' }} />}
                    </div>
                    <Icon name={opt.icon} size={16} style={{ color: form.perfil === opt.value ? 'var(--brand)' : 'var(--text-muted)' }} />
                    <strong style={{ fontSize: 14, color: form.perfil === opt.value ? 'var(--brand)' : 'var(--text)' }}>{opt.label}</strong>
                  </div>
                  <p style={{ margin: '0 0 0 28px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>{opt.desc}</p>
                </div>
              ))}
            </div>

            {/* Coluna 3 — Obras Permitidas */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '20px 18px', gridColumn: 3, gridRow: 1, opacity: form.perfil === 'admin' ? 0.45 : 1, pointerEvents: form.perfil === 'admin' ? 'none' : 'auto', transition: 'opacity 0.2s', display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                Obras Permitidas
                {form.perfil === 'admin' && <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--brand)', textTransform: 'none' }}>— Todas (admin)</span>}
              </div>
              <div style={{ position: 'relative', marginBottom: 10, flexShrink: 0 }}>
                <Icon name="search" size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                <input className="input" style={{ paddingLeft: 28, width: '100%' }} placeholder="Buscar obra..." value={obraSearch} onChange={e => setObraSearch(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexShrink: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, cursor: 'pointer', userSelect: 'none' }}>
                  <input type="checkbox" checked={todasSelecionadas} onChange={toggleTodas} style={{ cursor: 'pointer', accentColor: 'var(--brand)' }} />
                  Selecionar todas
                </label>
                <button style={{ background: 'none', border: 'none', color: 'var(--brand)', fontSize: 12.5, cursor: 'pointer', padding: 0, fontWeight: 500 }} onClick={() => setForm(f => ({ ...f, obrasIds: [] }))}>
                  Limpar seleção
                </button>
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'auto', height: 220, flexShrink: 0 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid var(--border)' }}>
                      <th style={{ padding: '8px 10px', width: 36, textAlign: 'center', fontWeight: 600, color: 'var(--text-muted)', fontSize: 12 }}>Sel.</th>
                      <th style={{ padding: '8px 10px', width: 70, fontWeight: 600, color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>Código</th>
                      <th style={{ padding: '8px 10px', fontWeight: 600, color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>Obra</th>
                    </tr>
                  </thead>
                  <tbody>
                    {obrasFiltradas.length === 0 ? (
                      <tr><td colSpan={3} style={{ padding: '20px 10px', textAlign: 'center', color: 'var(--text-muted)' }}>Nenhuma obra encontrada.</td></tr>
                    ) : obrasFiltradas.map((o, i) => {
                      const sel = form.obrasIds.includes(o.id);
                      return (
                        <tr key={o.id} onClick={() => toggleObra(o.id)}
                          style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer', background: sel ? 'var(--brand-tint)' : 'transparent' }}>
                          <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                            <input type="checkbox" checked={sel} onChange={() => toggleObra(o.id)} onClick={e => e.stopPropagation()} style={{ cursor: 'pointer', accentColor: 'var(--brand)' }} />
                          </td>
                          <td style={{ padding: '8px 10px', color: 'var(--text-muted)', fontFamily: 'monospace', fontSize: 12, textAlign: 'center' }}>{o.id}</td>
                          <td style={{ padding: '8px 10px', fontWeight: sel ? 500 : 400, textAlign: 'center' }}>{o.nome}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {form.obrasIds.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--brand)', marginTop: 6, fontWeight: 500 }}>
                  {form.obrasIds.length} obra{form.obrasIds.length !== 1 ? 's' : ''} selecionada{form.obrasIds.length !== 1 ? 's' : ''}
                </div>
              )}
            </div>

            {/* Coluna 4 — Painel informativo — ocupa as 2 linhas */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, gridColumn: 4, gridRow: '1 / 3' }}>
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '14px 16px', background: '#f8fafc' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <Icon name="shield" size={16} style={{ color: 'var(--brand)' }} />
                  <strong style={{ fontSize: 13 }}>Regras de Acesso</strong>
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-muted)' }}>
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--text)', marginBottom: 3 }}>
                      <Icon name="crown" size={14} style={{ color: '#d97706' }} />
                      Administrador
                    </div>
                    Acessa todas as obras e todos os módulos sem restrições.
                  </div>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--text)', marginBottom: 3 }}>
                      <Icon name="user" size={14} style={{ color: '#16a34a' }} />
                      Usuário
                    </div>
                    Acessa apenas as obras selecionadas. As obras não autorizadas não aparecerão em nenhum módulo.
                  </div>
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '14px 16px', background: '#f8fafc' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <Icon name="shield" size={16} style={{ color: 'var(--brand)' }} />
                  <strong style={{ fontSize: 13 }}>Como funciona o acesso</strong>
                </div>
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.9 }}>
                  <li>Cadastre o usuário informando o e-mail corporativo (@soter.com.br).</li>
                  <li>Defina o perfil, as obras e as telas permitidas.</li>
                  <li>Salve o cadastro.</li>
                  <li>O usuário entra pelo login corporativo Microsoft, sem senha.</li>
                  <li>Quem não estiver cadastrado é bloqueado no acesso.</li>
                </ol>
              </div>

              <div style={{ border: '1px solid #fde68a', borderRadius: 10, padding: '14px 16px', background: '#fffbeb', marginTop: 'auto' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <Icon name="alert" size={16} style={{ color: '#d97706' }} />
                  <strong style={{ fontSize: 13, color: '#92400e' }}>Auditoria</strong>
                </div>
                <div style={{ fontSize: 12.5, color: '#92400e', lineHeight: 1.6 }}>
                  Todas as alterações são registradas:
                  <ul style={{ margin: '6px 0 0', paddingLeft: 16, lineHeight: 1.9 }}>
                    <li>Usuário criado, editado ou desativado</li>
                    <li>Obras adicionadas ou removidas</li>
                    <li>Perfil alterado</li>
                    <li>Responsável, data e hora da alteração</li>
                  </ul>
                </div>
              </div>
            </div>

            {/* Módulos Permitidos — linha 2, colunas 1–3 */}
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '20px 18px', gridColumn: '1 / 4', gridRow: 2, opacity: form.perfil === 'admin' ? 0.45 : 1, pointerEvents: form.perfil === 'admin' ? 'none' : 'auto', transition: 'opacity 0.2s' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: 8 }}>
                Módulos Permitidos
                {form.perfil === 'admin' && <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--brand)', textTransform: 'none' }}>— Todos (admin)</span>}
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <button style={{ background: 'none', border: 'none', color: 'var(--brand)', fontSize: 12.5, cursor: 'pointer', padding: 0, fontWeight: 500 }}
                  onClick={() => setForm(f => ({ ...f, modulosIds: TODOS_MODULOS_IDS }))}>
                  Selecionar todos
                </button>
                <button style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 12.5, cursor: 'pointer', padding: 0, fontWeight: 500 }}
                  onClick={() => setForm(f => ({ ...f, modulosIds: [] }))}>
                  Limpar seleção
                </button>
              </div>
            </div>
            <div style={{ height: 210, overflowY: 'auto', paddingRight: 4 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {TODOS_MODULOS.map(mod => {
                const ativo = form.modulosIds.includes(mod.id);
                const isReadonly = form.modulosReadonlyIds.includes(mod.id);
                return (
                  <div key={mod.id} onClick={() => toggleModulo(mod.id)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', border: `1px solid ${ativo ? 'var(--brand)' : 'var(--border)'}`, borderRadius: 8, cursor: 'pointer', background: ativo ? 'var(--brand-tint)' : 'var(--surface)', transition: 'all 0.15s' }}>
                    <input type="checkbox" checked={ativo} readOnly onClick={e => { e.stopPropagation(); toggleModulo(mod.id); }} style={{ accentColor: 'var(--brand)', cursor: 'pointer', flexShrink: 0 }} />
                    <Icon name={mod.icon} size={14} style={{ color: ativo ? 'var(--brand)' : 'var(--text-muted)', flexShrink: 0 }} />
                    <span style={{ fontSize: 13, fontWeight: ativo ? 500 : 400, color: ativo ? 'var(--brand)' : 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0 }}>{mod.label}</span>
                    {ativo && form.perfil !== 'admin' && (
                      <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                        <button
                          type="button"
                          title="Pode criar, editar e excluir"
                          onClick={() => setModuloReadonly(mod.id, false)}
                          style={{ fontSize: 10.5, fontWeight: 600, padding: '3px 7px', borderRadius: 5, border: `1px solid ${!isReadonly ? 'var(--brand)' : 'var(--border)'}`, background: !isReadonly ? 'var(--brand)' : 'var(--surface)', color: !isReadonly ? '#fff' : 'var(--text-muted)', cursor: 'pointer' }}
                        >Editar</button>
                        <button
                          type="button"
                          title="Só pode visualizar, sem criar/editar/excluir"
                          onClick={() => setModuloReadonly(mod.id, true)}
                          style={{ fontSize: 10.5, fontWeight: 600, padding: '3px 7px', borderRadius: 5, border: `1px solid ${isReadonly ? 'var(--brand)' : 'var(--border)'}`, background: isReadonly ? 'var(--brand)' : 'var(--surface)', color: isReadonly ? '#fff' : 'var(--text-muted)', cursor: 'pointer' }}
                        >Visualizar</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            </div>
            {form.perfil !== 'admin' && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
                {form.modulosIds.length} de {TODOS_MODULOS.length} módulo{form.modulosIds.length !== 1 ? 's' : ''} liberado{form.modulosIds.length !== 1 ? 's' : ''}
                {form.modulosIds.length === 0 && <span style={{ color: 'var(--danger)', marginLeft: 8 }}>Marque ao menos um módulo para poder salvar.</span>}
              </div>
            )}
            </div>
          </div>

          {/* Restrições de Abas por Módulo */}
          {(() => {
            const modulosComAbas = form.modulosIds.filter(id => MODULO_ABAS[id]);
            if (form.perfil === 'admin' || modulosComAbas.length === 0) return null;
            return (
              <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '20px 18px', marginTop: 20 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                      Restrições de Abas
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                      Defina quais abas de cada módulo este usuário pode acessar. Abas marcadas = acesso liberado.
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {modulosComAbas.map(modId => {
                    const mod = TODOS_MODULOS.find(m => m.id === modId);
                    const abas = MODULO_ABAS[modId];
                    const hasRestriction = form.abasIds.some(a => a.startsWith(`${modId}.`));
                    const abasMarcadas = abas.filter(a => isAbaChecked(modId, a.id)).length;
                    return (
                      <div key={modId} style={{ border: `1px solid ${hasRestriction ? '#fde68a' : 'var(--border)'}`, borderRadius: 9, padding: '14px 16px', background: hasRestriction ? '#fffbeb' : 'var(--surface)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Icon name={mod?.icon || 'layers'} size={15} style={{ color: 'var(--brand)' }} />
                            <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>{mod?.label}</span>
                            <span style={{ fontSize: 11.5, color: hasRestriction ? '#d97706' : 'var(--text-muted)', background: hasRestriction ? '#fef3c7' : 'var(--surface-muted)', border: `1px solid ${hasRestriction ? '#fde68a' : 'var(--border)'}`, borderRadius: 5, padding: '1px 7px', fontWeight: 500 }}>
                              {hasRestriction ? `${abasMarcadas}/${abas.length} abas liberadas` : 'Todas as abas liberadas'}
                            </span>
                          </div>
                          {hasRestriction && (
                            <button style={{ background: 'none', border: 'none', color: 'var(--brand)', fontSize: 12, cursor: 'pointer', padding: 0, fontWeight: 500 }}
                              onClick={() => liberarTodasAbas(modId)}>
                              Liberar todas
                            </button>
                          )}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {abas.map(aba => {
                            const checked = isAbaChecked(modId, aba.id);
                            const abaReadonly = isAbaReadonly(modId, aba.id);
                            return (
                              <div key={aba.id}
                                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px 7px 12px', border: `1.5px solid ${checked ? 'var(--brand)' : 'var(--border)'}`, borderRadius: 8, background: checked ? 'var(--brand-tint)' : 'var(--surface)', fontSize: 12.5, fontWeight: checked ? 500 : 400, color: checked ? 'var(--brand)' : 'var(--text-muted)', transition: 'all 0.12s', userSelect: 'none' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                                  <input type="checkbox" checked={checked} onChange={() => toggleAba(modId, aba.id)} style={{ accentColor: 'var(--brand)', cursor: 'pointer' }} />
                                  {aba.label}
                                </label>
                                {checked && form.perfil !== 'admin' && !form.modulosReadonlyIds.includes(modId) && (
                                  <div style={{ display: 'flex', gap: 2 }}>
                                    <button
                                      type="button"
                                      title="Pode editar esta aba"
                                      onClick={() => toggleAbaReadonly(modId, aba.id, false)}
                                      style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 5, border: `1px solid ${!abaReadonly ? 'var(--brand)' : 'var(--border)'}`, background: !abaReadonly ? 'var(--brand)' : 'var(--surface)', color: !abaReadonly ? '#fff' : 'var(--text-muted)', cursor: 'pointer' }}
                                    >Editar</button>
                                    <button
                                      type="button"
                                      title="Só pode visualizar esta aba"
                                      onClick={() => toggleAbaReadonly(modId, aba.id, true)}
                                      style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 5, border: `1px solid ${abaReadonly ? 'var(--brand)' : 'var(--border)'}`, background: abaReadonly ? 'var(--brand)' : 'var(--surface)', color: abaReadonly ? '#fff' : 'var(--text-muted)', cursor: 'pointer' }}
                                    >Visualizar</button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Rodapé do formulário */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 24, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
            <button className="btn btn-ghost" onClick={fecharForm}>Cancelar</button>
            <button className="btn btn-primary" onClick={handleSalvar} disabled={salvando || !form.nome.trim() || !form.email.trim()}>
              {salvando
                ? <><span className="login-spinner" style={{ width: 14, height: 14 }} /> Salvando...</>
                : <><Icon name="check" size={15} /> Salvar Usuário</>
              }
            </button>
          </div>
        </div>
      )}

      {gerenciandoFuncoes && (
        <GerenciarFuncoesModal funcoes={funcoes} setFuncoes={setFuncoes}
          onAlterado={() => { carregarFuncoes(); carregarUsuarios(); }}
          onClose={() => setGerenciandoFuncoes(false)} />
      )}

      {/* Modal de confirmação de exclusão */}
      {confirmDelete && (
        <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 14, padding: '28px 32px', maxWidth: 420, width: '100%', boxShadow: '0 24px 64px rgba(0,0,0,0.25)' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 17 }}>Excluir usuário?</h3>
            <p style={{ margin: '0 0 22px', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.6 }}>
              O usuário <strong>{confirmDelete.nome}</strong> será removido permanentemente do sistema. Esta ação não pode ser desfeita.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn btn-ghost" onClick={() => setConfirmDelete(null)}>Cancelar</button>
              <button className="btn" style={{ background: '#b91c1c', color: '#fff', borderColor: '#b91c1c' }} onClick={() => handleExcluir(confirmDelete)}>
                <Icon name="trash" size={14} /> Excluir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export { UsuariosScreen };
