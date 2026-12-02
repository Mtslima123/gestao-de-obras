import React from 'react';
import { Icon } from '../../components/Icons';
import { Modal, useToast } from '../../components/Modals';
import { formatBRL, formatNum } from '../../utils/formatters';
import { offsetToDate, dateToExcelSerial } from './cronogramaDateUtils';
import { mesAtualOuUltimo, mesesComReprogramacao } from './scheduleEngine';
import { medicaoMensalService } from './medicaoMensal.service';
import { useIsMobile } from '../../utils/useIsMobile';
import { isNetworkError, connectivity, useRetryOnReconnect, useSemRede } from '../../utils/connectivity';
import { medicaoSync } from './medicaoSync';
import { offlineQueue } from '../../services/offlineQueue';
import { logger } from '../../services/logger';
import { OfflineFallback, AvisoOffline } from '../../components/OfflineFallback';
import { offlineCache } from '../../services/offlineCache';
import { quandoFoiGuardado } from '../../utils/offlinePure';
import {
  XLSX_HEADER_STYLE, XLSX_GROUP_ROW_STYLE, XLSX_TOTAL_ROW_STYLE, XLSX_TITLE_STYLE,
  XLSX_SUBTITLE_STYLE, aplicarEstiloLinha, ColumnHeaderFilterMenu,
} from './cronogramaShared';
import { passaFiltrosDeColuna } from './filtroColunasPure';
import InputPercMedido from './InputPercMedido';
import { OrdemPavimentosModal } from './cronogramaModais';
import { pavimentosDoCronograma } from '../../utils/pavimentos';
import {
  fmtPct100, computeDisciplinaInfo, buildItensMedicao, listarTarefasForaDoMes,
  parsePercInput, derivarStatus, computeArvoreMedicao, gruposParaNivel, computeTotaisMedicao,
  computeResumo, validarFechamento, validarAbertura, mergePercMedido, buildSnapshotFechamento, snapshotDeFechamento,
  hidratarSnapshot, computeArvoreForaDoMes, detectarDefasagem, mesesDaMedicao, mesesDoSeletor, avaliarInicioMedicao, ordenarPavimentos, chavePavimento,
  aplicarAlteracoes, serializarItensRascunho, resultadoGravacaoCondicional, MSG_ERRO_CARGA_MEDICAO,
  previstoDefasado, LIMITE_ANOTACAO, normalizarAnotacao, linhasDaAnotacao,
  lerAnotacao, textoPuroDaAnotacao, anotacaoTemFormato, quebrarRunsEmLinhas, siRicoDoExcel, aplicarTextoRicoNoXlsx,
  linhasPrevistoDefasado, ehDuploCliqueNaLinha, lerMemoriaMedicao, gravarMemoriaMedicao, escolherMesDaMedicao,
  previstoDoRecorte,
} from './medicaoMensalPure';
import { usePosicaoDaTela } from './usePosicaoDaTela';
import { EditorAnotacao } from './EditorAnotacao';

// Medição Mensal — aba do módulo Cronograma. Gera a medição físico-financeira do
// mês a partir dos itens do cronograma agendados no mês de referência (mesma
// distribuição mensal usada em Uso da Tarefa/Curva Física), permite ajustar o
// % medido de cada item e consolidar (fechar) a medição do mês.
//
// A tabela renderiza a hierarquia REAL do cronograma (N1/N2/N3): grupos indentados e
// recolhíveis, folhas medíveis. O colapso é estado LOCAL desta tela — diferente da
// Lista, que grava `e.collapsed` no cronograma; aqui a Medição só lê o cronograma.

// Colunas da tabela principal, na ordem em que aparecem — larguras ajustáveis (arrastar a
// borda direita do cabeçalho), mesmo padrão de ListaInterativa.jsx (colWidths/getColW/
// startColResize), persistidas por obra.
const MEDICAO_COL_IDS = ['servico', 'descricao', 'pavimento', 'inicio', 'termino', 'dur', 'peso', 'executado', 'medido', 'valorAMedir', 'valorMedido'];
const MEDICAO_COL_DEFWIDTH = {
  servico: 110, descricao: 220, pavimento: 100, inicio: 100, termino: 100, dur: 70,
  peso: 90, executado: 160, medido: 110, valorAMedir: 130, valorMedido: 130,
};

// Mesmos ids de MEDICAO_COL_IDS — usado pelo seletor "Colunas" do Exportar (Excel/PDF) e
// pelo cabeçalho dos dois arquivos, ver linhasExport/exportarExcel/exportarPDF, abaixo.
const MEDICAO_EXPORT_LABELS = {
  servico: 'SERVIÇO', descricao: 'DESCRIÇÃO', pavimento: 'PAVIMENTO', inicio: 'INÍCIO',
  termino: 'TÉRMINO', dur: 'DUR.', peso: 'PESO %', executado: '% EXECUTADO',
  medido: '% MEDIDO', valorAMedir: 'VALOR A MEDIR', valorMedido: 'VALOR MEDIDO',
};
// Tipo de cada coluna para o menu de filtro do cabeçalho (lista de valores ou condição, como na Lista).
const MEDICAO_TIPO_COL = {
  servico: 'text', descricao: 'text', pavimento: 'text', inicio: 'date', termino: 'date',
  dur: 'number', peso: 'number', executado: 'number', medido: 'number', valorAMedir: 'number', valorMedido: 'number',
};
// Formato numérico Excel por coluna — só as que precisam (texto/número cru não entra aqui).
const MEDICAO_EXCEL_FORMATO = {
  inicio: 'DD/MM/YYYY', termino: 'DD/MM/YYYY',
  peso: '0.00%', executado: '0.00%', medido: '0.00%',
  valorAMedir: '#,##0.00', valorMedido: '#,##0.00',
};
// Largura de coluna no Excel (wch) — mesmos valores já usados hoje, só que por chave em
// vez de posição, pra sobreviver a colunas ocultas/reordenadas.
const MEDICAO_EXCEL_WCH = {
  servico: 12, descricao: 46, pavimento: 14, inicio: 12, termino: 12, dur: 7,
  peso: 10, executado: 13, medido: 11, valorAMedir: 16, valorMedido: 16,
};
// Alinhamento no PDF por coluna — só servico/descricao (texto longo) ficam no padrão (esquerda)
// do autoTable; pavimento e datas são curtos e ficam centralizados sob o cabeçalho, que já é centralizado.
const MEDICAO_PDF_ALIGN = {
  pavimento: 'center', inicio: 'center', termino: 'center',
  dur: 'center', peso: 'center', executado: 'center', medido: 'center',
  valorAMedir: 'right', valorMedido: 'right',
};
// Colunas que somam na linha TOTAL GERAL (as outras — serviço/descrição/pavimento/datas/
// duração — não têm total, só a etiqueta "TOTAL GERAL · N atividades" no bloco inicial).
const MEDICAO_TOTAL_COLS = new Set(['peso', 'executado', 'medido', 'valorAMedir', 'valorMedido']);

const MES_NOMES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

// Uma cor por etapa de topo no accordion mobile — só pra diferenciar visualmente uma
// etapa da outra (borda esquerda do cabeçalho e dos cards das tarefas dela). Cicla pelo
// índice da etapa no mês (não é ligado a nenhuma configuração salva no cronograma).
const ETAPA_CORES_MOBILE = ['#1C4584', '#B45309', '#166437', '#7C2D92', '#0F766E', '#B91C1C'];
const mesLabel = (key) => {
  const [y, m] = (key || '').split('-');
  return m ? `${MES_NOMES[Number(m) - 1]} / ${y}` : '—';
};
function carregarMesRefMedicao(obraId) {
  try { return localStorage.getItem('crono_medicao_mesref_' + obraId) || null; } catch { return null; }
}
function salvarMesRefMedicao(obraId, key) {
  try { localStorage.setItem('crono_medicao_mesref_' + obraId, key); } catch { /* ignore */ }
}

const PDF_FORMATOS = ['a4', 'a3', 'a2', 'a1', 'a0'];

function ModalReabrirMedicao({ mesRefKey, salvando, onClose, onConfirmar }) {
  return (
    <Modal
      title="Reabrir medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={salvando} onClick={onConfirmar}>
            <Icon name="refresh-cw" size={14} />{salvando ? 'Reabrindo…' : 'Reabrir medição'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
        Isso volta {mesLabel(mesRefKey)} para rascunho e libera o % medido de cada item
        para edição de novo. Os valores desta medição saem do histórico de "Medições
        fechadas" até você fechar de novo.
      </p>
    </Modal>
  );
}

// Nome do estado da medição como a tela fala (o banco guarda 'rascunho' para a medição aberta).
const STATUS_MEDICAO_TEXTO = { rascunho: 'aberta', fechada: 'fechada', aprovada: 'aprovada' };
const textoMesComStatus = (m) => `${mesLabel(m.mes)} (${STATUS_MEDICAO_TEXTO[m.status] || m.status || 'sem estado'})`;

// Define a partir de qual mês a medição da obra começa. Os meses anteriores saem da
// cadeia de aprovação — pensado pra lançamento retroativo, em que os primeiros meses
// do cronograma nunca vão ter medição. Não deixa escolher um mês que esconderia uma
// medição já criada (a RPC definir_medicao_mes_inicial também recusa). A regra está em
// avaliarInicioMedicao; aqui só vira texto. Exportado para o teste montar o modal sozinho.
export function ModalMesInicial({ months, mesInicial, mesesComMedicao, salvando, onClose, onConfirmar }) {
  const [escolha, setEscolha] = React.useState(mesInicial || '');
  const { semMudanca, impedem, voltandoAoCronograma, foraDoCronograma } = avaliarInicioMedicao({ escolha, mesInicial, mesesComMedicao, months });
  const lista = impedem.map(textoMesComStatus).join(', ');
  const bloqueio = !impedem.length ? ''
    : voltandoAoCronograma
      ? `A obra já tem medição criada: ${lista}. Não dá para voltar ao primeiro mês do cronograma.`
      : `Já existe medição criada antes de ${mesLabel(escolha)}: ${lista}.`;
  return (
    <Modal
      title="Início da medição"
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={salvando || !!bloqueio || semMudanca} onClick={() => onConfirmar(escolha || null)}>
            <Icon name="check" size={14} />{salvando ? 'Salvando…' : 'Salvar'}
          </button>
        </>
      }
    >
      <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>Medição começa em</label>
      <select className="input" value={escolha} onChange={e => setEscolha(e.target.value)} style={{ width: '100%' }}>
        <option value="">Primeiro mês do cronograma</option>
        {months.map(m => <option key={m.key} value={m.key}>{mesLabel(m.key)}</option>)}
      </select>
      <p style={{ fontSize: 13, color: 'var(--text-soft)', marginTop: 12 }}>
        Os meses antes deste ficam fora da medição: não precisam ser abertos nem aprovados,
        e o primeiro mês abre direto. O cronograma não é alterado.
      </p>
      {bloqueio && <p style={{ fontSize: 12.5, color: 'var(--danger)', marginTop: 8 }}>{bloqueio}</p>}
      {/* Medição de um mês que o cronograma atual não tem: o seletor da tela não lista esse mês,
          então a pessoa não a enxerga e acha que "não existe medição". Aparece mesmo sem bloqueio
          para que o aviso vermelho acima nunca pareça vir do nada. */}
      {foraDoCronograma.length > 0 && (
        <p style={{ fontSize: 12.5, color: 'var(--text-soft)', marginTop: 8 }}>
          Medição fora do período do cronograma{months.length ? `, que começa em ${mesLabel(months[0].key)}` : ''}:{' '}
          {foraDoCronograma.map(textoMesComStatus).join(', ')}. Esse mês não aparece na lista de meses,
          mas conta para esta regra. Para liberar a mudança, peça ao TI para conferir e excluir essa medição.
        </p>
      )}
    </Modal>
  );
}

function ModalAprovarMedicao({ mesRefKey, salvando, onClose, onConfirmar }) {
  return (
    <Modal
      title="Aprovar medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--success)', color: '#fff' }}
            disabled={salvando}
            onClick={onConfirmar}
          >
            <Icon name="check" size={14} />{salvando ? 'Aprovando…' : 'Confirmar aprovação'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
        Isso aprova a medição de {mesLabel(mesRefKey)} e libera a abertura do mês seguinte.
        Deseja continuar?
      </p>
    </Modal>
  );
}

function ModalDesaprovarMedicao({ mesRefKey, salvando, onClose, onConfirmar }) {
  return (
    <Modal
      title="Desaprovar medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={salvando} onClick={onConfirmar}>
            <Icon name="refresh-cw" size={14} />{salvando ? 'Desaprovando…' : 'Desaprovar'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
        Isso volta {mesLabel(mesRefKey)} para "fechada" e bloqueia de novo a abertura do mês
        seguinte, até aprovar novamente. O % medido continua travado — use "Reabrir medição"
        depois disso se também precisar editar os valores.
      </p>
    </Modal>
  );
}

// Texto do aviso "Atualizar previsto": o que ficou congelado na abertura e o que o cronograma
// indica hoje, só para o(s) campo(s) que mudou(aram) (ver previstoDefasado).
function textoPrevistoDesatualizado({ acumulado, mes }) {
  return [
    acumulado && `Previsto acumulado congelado em ${fmtPct100(acumulado.congelado)}; o cronograma hoje indica ${fmtPct100(acumulado.atual)}`,
    mes && `Previsto do mês congelado em ${fmtPct100(mes.congelado)}; hoje ${fmtPct100(mes.atual)}`,
  ].filter(Boolean).join(' · ');
}

// Confirmação do botão "Atualizar previsto" (medição aberta). Atualizar regrava o previsto do mês e o
// acumulado e congela de novo, e não há como desfazer, então um clique errado não pode fazer isso sozinho.
// São DUAS etapas: 1) o modal mostra de quanto para quanto cada previsto vai (as mesmas linhas do aviso
// laranja, ver linhasPrevistoDefasado); 2) "Tem certeza?". Só o botão da 2ª etapa executa. Usa o overlay
// padrão do Modal (Esc e clique fora cancelam), ao contrário dos modais vizinhos, que são sem fundo e só
// fecham por Esc ou pelos botões.
// O botão da 2ª etapa nasce travado por um instante: ele aparece no mesmo lugar do da 1ª, e sem a trava um
// duplo clique (ou um clique repetido por engano) passaria pelas duas etapas de uma vez, que é justamente o
// que a 2ª etapa quer evitar.
const ESPERA_SEGUNDA_CONFIRMACAO_MS = 700;
export function ModalAtualizarPrevisto({ mesRefKey, linhas, salvando, onClose, onConfirmar }) {
  const [etapa, setEtapa] = React.useState(1);
  const [liberado, setLiberado] = React.useState(false);
  React.useEffect(() => {
    if (etapa !== 2) return undefined;
    setLiberado(false);
    const t = setTimeout(() => setLiberado(true), ESPERA_SEGUNDA_CONFIRMACAO_MS);
    return () => clearTimeout(t);
  }, [etapa]);
  const segunda = etapa === 2;
  return (
    <Modal
      title="Atualizar previsto"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          {segunda
            ? <button className="btn btn-ghost" disabled={salvando} onClick={() => setEtapa(1)}>Voltar</button>
            : <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>}
          {segunda
            ? (
              <button className="btn btn-danger" disabled={salvando || !liberado} onClick={onConfirmar}>
                <Icon name="refresh-cw" size={14} />{salvando ? 'Atualizando…' : 'Sim, atualizar'}
              </button>
            )
            : (
              <button className="btn btn-dark" onClick={() => setEtapa(2)}>
                <Icon name="refresh-cw" size={14} />Atualizar previsto
              </button>
            )}
        </>
      }
    >
      {segunda ? (
        <p style={{ fontSize: 13.5, marginBottom: 8 }}>
          <strong>Tem certeza?</strong> Os valores atuais do previsto serão substituídos e{' '}
          <strong>não há como desfazer</strong>:
        </p>
      ) : (
        <p style={{ fontSize: 13.5, color: 'var(--text-soft)', marginBottom: 8 }}>
          O previsto desta medição está congelado desde que ela foi aberta. Ao confirmar, ele passa a
          refletir o que o cronograma indica hoje:
        </p>
      )}
      <ul style={{ margin: '0 0 10px', paddingLeft: 18, fontSize: 13.5 }}>
        {linhas.map(l => (
          <li key={l.chave}>
            <strong>{l.rotulo}:</strong> de {fmtPct100(l.de)} para {fmtPct100(l.para)}
          </li>
        ))}
      </ul>
      {!segunda && (
        <p style={{ fontSize: 13, color: 'var(--text-soft)' }}>
          Só o previsto muda: o % medido, os itens, as observações, as anotações e o status da medição
          ficam como estão. Os valores antigos deixam de existir nesta medição e o previsto volta a ficar
          congelado nos novos.
        </p>
      )}
    </Modal>
  );
}

// Bloqueia "Aprovar" — não é só um aviso: sem atualizar, não tem como continuar. O botão
// já resolve ali dentro (mesma ação do banner da tela, atualizarValores), sem precisar
// fechar o modal pra ir procurar o botão em outro lugar.
function ModalDefasagemAprovacao({ mesRefKey, defasagem, salvando, onClose, onAtualizar }) {
  return (
    <Modal
      title="Medição desatualizada"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      draggable
      resizable
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--success)', color: '#fff' }}
            disabled={salvando}
            onClick={onAtualizar}
          >
            <Icon name="refresh-cw" size={14} />{salvando ? 'Atualizando…' : 'Atualizar valores'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--danger)', fontWeight: 600, marginBottom: 8 }}>
        {defasagem.length} tarefa(s) mudaram no cronograma desde que esta medição foi fechada:
      </p>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-soft)' }}>
        {defasagem.map(d => (
          <li key={d.id}>
            {d.wbs} — {d.descricao}
            {d.tipo === 'removido' && ' — não faz mais parte deste mês'}
            {d.tipo === 'novo' && ' — passou a fazer parte deste mês'}
            {d.tipo === 'alterado' && ` — mudou: ${d.campos.join(', ')}`}
          </li>
        ))}
      </ul>
      <p style={{ fontSize: 13, color: 'var(--text-soft)', marginTop: 8 }}>
        Atualize os valores antes de aprovar, pra quem aprovar não fechar em cima de um
        número que já ficou pra trás. Depois de atualizar, confira a tela e clique em
        "Aprovar" de novo.
      </p>
    </Modal>
  );
}

function ModalLimparMedicao({ mesRefKey, qtd, salvando, onClose, onConfirmar }) {
  return (
    <Modal
      title="Limpar medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--danger)', color: '#fff' }}
            disabled={salvando}
            onClick={onConfirmar}
          >
            <Icon name="trash" size={14} />{salvando ? 'Limpando…' : 'Confirmar limpeza'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
        Isso zera o % medido de {qtd} {qtd === 1 ? 'tarefa' : 'tarefas'} desta medição, pra
        recomeçar o preenchimento do zero. Não mexe no avanço da Lista nem em meses já
        fechados. Deseja continuar?
      </p>
    </Modal>
  );
}

function ModalExcluirMedicao({ mesRefKey, salvando, onClose, onConfirmar }) {
  return (
    <Modal
      title="Excluir medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--danger)', color: '#fff' }}
            disabled={salvando}
            onClick={onConfirmar}
          >
            <Icon name="trash" size={14} />{salvando ? 'Excluindo…' : 'Excluir medição'}
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
        Isso apaga a medição de {mesLabel(mesRefKey)} por completo, junto com todo o % medido
        preenchido nela — diferente de "Limpar", não deixa o registro para trás. Não tem como
        desfazer. Deseja continuar?
      </p>
    </Modal>
  );
}

// Só informativo — sem botão de "abrir mesmo assim": a única saída é reprogramar a(s)
// tarefa(s) listada(s) na Lista/Gantt e tentar abrir de novo.
function ModalPendenciasAbertura({ mesRefKey, pendentes, onClose }) {
  return (
    <Modal
      title="Não é possível abrir a medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      draggable
      resizable
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-primary" onClick={onClose}>Entendi</button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--danger)', fontWeight: 600, marginBottom: 8 }}>
        {pendentes.length} tarefa(s) impedem abrir a medição de {mesLabel(mesRefKey)}:
      </p>
      <p style={{ fontSize: 13, color: 'var(--text-soft)', marginBottom: 8 }}>
        Reprograme a(s) data(s) ou registre o avanço na Lista ou no Gantt antes de abrir esta medição:
      </p>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-soft)' }}>
        {pendentes.map(p => (
          <li key={p.id}>
            {p.wbs} — {p.descricao}: {fmtPct100(p.avanco)}
            {p.motivo === 'termino' && ` (término ${mesLabel(p.terminoMes)})`}
            {p.motivo === 'zerada' && ` (sem execução desde ${mesLabel(p.inicioMes)})`}
            {p.motivo === 'atravessa' && (
              <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 2 }}>
                Começa em {mesLabel(p.inicioMes)} e ainda se estende até {mesLabel(mesRefKey)} ou
                depois.{' '}
                {p.avanco >= 100 ? (
                  // 100% executado mas ainda atravessa o mês: já terminou, as datas é que
                  // ficaram desalinhadas (ex.: marcaram 100% sem ajustar o término) —
                  // "Reprogramar restante" não se aplica (não sobra restante).
                  <>Como ela já está 100% executada, não é caso de "Reprogramar restante" —
                  as datas é que ficaram maiores que o trabalho real. Ajuste o término dela
                  na Lista pra ele caber antes de {mesLabel(mesRefKey)}.</>
                ) : (
                  <>Na Lista, botão direito na tarefa → "Reprogramar restante" separa o que já
                  foi feito do que falta, e libera a abertura.</>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function KpiCard({ label, value, barColor, foot, footColor }) {
  return (
    <div className="kpi" style={{ padding: '18px 20px' }}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num" style={{ fontSize: 30, marginTop: 4 }}>
        {formatNum(value, 2)}<span className="unit">%</span>
      </div>
      {barColor && (
        <div className="kpi-bar">
          <span className="kpi-bar-fill" style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: barColor }} />
        </div>
      )}
      {foot && (
        <div className="kpi-foot" style={{ marginTop: 6 }}>
          <span className="kpi-foot-text" style={{ color: footColor }}>{foot}</span>
        </div>
      )}
    </div>
  );
}

function ModalFecharMedicao({ mesRefKey, violacoes, salvando, onClose, onConfirmar }) {
  const bloqueadoPorViolacao = violacoes.length > 0;
  return (
    <Modal
      title="Fechar medição"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--success)', color: '#fff' }}
            disabled={bloqueadoPorViolacao || salvando}
            onClick={onConfirmar}
          >
            <Icon name="check" size={14} />{salvando ? 'Fechando…' : 'Confirmar fechamento'}
          </button>
        </>
      }
    >
      {bloqueadoPorViolacao ? (
        <div>
          <p style={{ color: 'var(--danger)', fontWeight: 600, marginBottom: 8, fontSize: 13.5 }}>
            {violacoes.length} tarefa(s) impedem o fechamento de {mesLabel(mesRefKey)}:
          </p>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-soft)' }}>
            {violacoes.map(v => (
              <li key={v.id}>
                {v.wbs} — {v.descricao}: medido {fmtPct100(v.percMedido)} &gt; executado {fmtPct100(v.percExecutado)}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p style={{ fontSize: 13.5, color: 'var(--text-soft)' }}>
          Isso vai consolidar a medição de {mesLabel(mesRefKey)} e bloquear novas edições de % medido. Deseja continuar?
        </p>
      )}
    </Modal>
  );
}

// Sem estado "salvando": commit() aplica no cronograma em memória na hora (a persistência
// no banco é debounced em segundo plano, igual a qualquer outra edição da Lista/Gantt).
function ModalEnviarAvanco({ mesRefKey, pares, onClose, onConfirmar }) {
  const qtdForaDoMes = pares.filter(p => p.foraDoMes).length;
  return (
    <Modal
      title="Enviar % medido para a Lista"
      subtitle={mesLabel(mesRefKey)}
      onClose={onClose}
      overlay={false}
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn"
            style={{ background: 'var(--success)', color: '#fff' }}
            onClick={onConfirmar}
          >
            <Icon name="upload" size={14} />Confirmar envio
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13.5, color: 'var(--text-soft)', marginBottom: 8 }}>
        Isso vai atualizar o % executado (avanço) de {pares.length} tarefa(s) na Lista com o %
        medido preenchido nesta tela. Tarefas cujo % medido é igual ao avanço atual não entram
        nesta lista.
      </p>
      {qtdForaDoMes > 0 && (
        <p style={{ fontSize: 13, color: 'var(--warning)', background: 'var(--warning-bg)', borderRadius: 6, padding: '8px 10px', marginBottom: 8 }}>
          {qtdForaDoMes} {qtdForaDoMes === 1 ? 'destas tarefas está marcada' : 'destas tarefas estão marcadas'} como "fora do mês" (data
          programada fora de {mesLabel(mesRefKey)}) — ajuste as datas dela{qtdForaDoMes === 1 ? '' : 's'} na Lista para
          dentro do mês atual, senão ela{qtdForaDoMes === 1 ? '' : 's'} continua{qtdForaDoMes === 1 ? '' : 'm'} aparecendo
          fora do previsto por lá.
        </p>
      )}
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-soft)', maxHeight: 220, overflowY: 'auto' }}>
        {pares.map(p => (
          <li key={p.id}>
            {p.wbs} — {p.descricao}: {fmtPct100(p.percMedido)}
            {p.foraDoMes && <span className="badge warning" style={{ fontSize: 9.5, padding: '0 5px', marginLeft: 6 }}>fora do mês</span>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// Tom por nível de profundidade — mesma escala usada em VincularTarefasModal
// (cronogramaModais.jsx) para destacar tarefas-pai fora de uma <table> (aqui é lista de
// <label>, então as classes lista-row-group-lN da tabela não se aplicam).
const groupTintDoNivel = (nivel) =>
  (nivel || 0) <= 0 ? 'var(--brand-100)' : nivel === 1 ? 'var(--brand-50)' : 'var(--brand-tint)';

// Tela de escolha manual de tarefas fora do mês (sem fatia programada no mês de
// referência) para trazer à medição — substitui o antigo checkbox "Incluir itens não
// programados" por uma seleção explícita, item a item.
function ModalIncluirTarefa({ candidatas, etapas, onClose, onConfirmar, mobileView = false }) {
  const [busca, setBusca] = React.useState('');
  const [selecionados, setSelecionados] = React.useState(() => new Set());

  const filtradas = React.useMemo(() => {
    const q = busca.trim().toLowerCase();
    if (!q) return candidatas;
    return candidatas.filter(c => c.descricao.toLowerCase().includes(q) || c.wbs.includes(q));
  }, [candidatas, busca]);

  // Injeta as linhas de grupo ancestrais das candidatas filtradas — grupo só aparece se
  // tiver alguma folha candidata dentro (mesma regra de computeArvoreMedicao).
  const linhas = React.useMemo(() => computeArvoreForaDoMes(filtradas, etapas), [filtradas, etapas]);

  const alternar = (id) => {
    setSelecionados(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  return (
    <Modal
      title="Incluir tarefa fora do mês"
      subtitle="Tarefas sem fatia programada no mês de referência"
      onClose={onClose}
      overlay={false}
      size="lg"
      draggable
      resizable
      footer={
        <>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button
            className="btn btn-dark"
            disabled={selecionados.size === 0}
            onClick={() => onConfirmar([...selecionados])}
          >
            Adicionar{selecionados.size > 0 ? ` (${selecionados.size})` : ''}
          </button>
        </>
      }
    >
      <input
        className="input input-search"
        style={{ width: '100%', marginBottom: 10 }}
        placeholder="Buscar tarefa..."
        value={busca}
        onChange={e => setBusca(e.target.value)}
      />
      {filtradas.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: '24px 0' }}>
          Nenhuma tarefa fora do mês para incluir.
        </p>
      ) : (
        <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          {linhas.map(l => l.tipo === 'grupo' ? (
            <div key={'g' + l.id} style={{
              display: 'flex', alignItems: 'center', padding: '6px 12px', paddingLeft: 12 + l.nivel * 14,
              borderBottom: '1px solid var(--border-subtle)', background: groupTintDoNivel(l.nivel),
              fontSize: 12.5, fontWeight: 700, color: 'var(--brand)',
            }}>
              {l.descricao}
            </div>
          ) : mobileView ? (
            // No mobile a linha em flex única espremia demais a descrição (wbs + valor
            // já tomavam boa parte da largura) — empilha em 2 linhas, sem coluna de
            // disciplina (cabe na descrição/wbs, que já mostra o essencial).
            <label key={l.id} style={{
              display: 'flex', flexDirection: 'column', gap: 4, padding: '9px 12px', paddingLeft: 12 + l.nivel * 14,
              borderBottom: '1px solid var(--border-subtle)', cursor: 'pointer', fontSize: 13,
            }}>
              <span style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <input type="checkbox" checked={selecionados.has(l.id)} onChange={() => alternar(l.id)} style={{ marginTop: 2, flexShrink: 0 }} />
                <span style={{ flex: 1 }}>
                  <span className="num" style={{ color: 'var(--text-muted)', marginRight: 6 }}>{l.wbs}</span>
                  {l.descricao}
                </span>
              </span>
              <span style={{ display: 'flex', justifyContent: 'space-between', paddingLeft: 26, fontSize: 12, color: 'var(--text-muted)' }}>
                <span>{l.disciplina}</span>
                <span className="num">{formatBRL(l.valor, 2)}</span>
              </span>
            </label>
          ) : (
            <label key={l.id} style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', paddingLeft: 12 + l.nivel * 14,
              borderBottom: '1px solid var(--border-subtle)', cursor: 'pointer', fontSize: 13,
            }}>
              <input type="checkbox" checked={selecionados.has(l.id)} onChange={() => alternar(l.id)} />
              <span className="num" style={{ color: 'var(--text-muted)', minWidth: 56 }}>{l.wbs}</span>
              <span style={{ flex: 1 }}>{l.descricao}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{l.disciplina}</span>
              <span className="num" style={{ minWidth: 90, textAlign: 'right' }}>{formatBRL(l.valor, 2)}</span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}

export default function MedicaoMensal({
  etapas, months, monthlyDist, monthlyTotals, valorVinculadoMap = {}, wbsMap, rowNumberMap = {},
  obraId, readOnly, currentUser, onEnviarAvanco,
  reprogramacoes = [], obraNome = 'Projeto', hideChrome = false, pavimentosOrdem = [], onSalvarOrdemPavimentos,
  // salvoEm do cronograma guardado no aparelho (sem internet, ver Cronograma.jsx), ou null.
  dadosDoAparelho = null, onTentarConexao,
  // Objeto mutável guardado no CronogramaFull (que não desmonta ao trocar de aba): a tela deixa nele o que a
  // pessoa estava vendo (mês, busca, pavimento, filtros de coluna, estrutura) e relê ao voltar. Não vai para
  // localStorage de propósito: recarregar a página zera. Sem ele (uso avulso) a tela funciona como antes.
  memoriaRef = null,
  // Duplo clique numa tarefa: o CronogramaFull abre a Lista com ela selecionada. Ausente quando não faz sentido
  // (modo foco/mobile, aba Lista bloqueada para o perfil).
  onAbrirNaLista = null,
  // Posição de cada aba guardada no CronogramaFull (ver usePosicaoDaTela.js): a rolagem da tabela e da página
  // volta de onde a pessoa deixou. Sem ela (uso avulso) a tela nasce no início, como antes.
  posicaoRef = null,
}) {
  const toast = useToast();
  const isMobile = useIsMobile();
  // A tabela só existe depois que os dados chegam; o helper espera o conteúdo crescer até a posição guardada.
  const rolagemRef = React.useRef(null);
  usePosicaoDaTela({ memoriaRef: posicaoRef, chave: 'medicao', obraId, elementoRef: rolagemRef });
  // O design mobile (accordion/cards) só vale dentro do "modo foco" do Mobile Gate
  // (hideChrome) — "Acessar sistema completo" sempre mostra a tabela clássica, não
  // importa a largura real da tela (isMobile sozinho não decide mais o layout).
  const mobileView = isMobile && hideChrome;
  const hasVinc = Object.keys(valorVinculadoMap).length > 0;
  const weightOverride = hasVinc ? valorVinculadoMap : null;
  // Coluna SERVIÇO: número da linha (mesma numeração da Lista/Gantt), não mais o código WBS
  // — fallback pro wbs só se a tarefa não constar no mapa (não deveria acontecer em uso normal).
  const numeroServico = (l) => rowNumberMap[l.id] ?? l.wbs;

  // Chute inicial, só pra tela não nascer vazia enquanto listarMeses não volta do banco:
  // assim que a lista de medições chega, o efeito mais abaixo reposiciona no mês da
  // medição mais recente (ver autoMesRefObraRef).
  // O que a pessoa deixou na tela ao sair desta aba (só da mesma obra), lido UMA vez na montagem. Cópia, porque
  // o objeto da memória é regravado a cada mudança e `lembrado` só pode refletir o momento da montagem.
  const [lembrado] = React.useState(() => {
    const m = lerMemoriaMedicao(memoriaRef?.current, obraId);
    return m ? { ...m } : null;
  });
  const [mesRefKey, setMesRefKey] = React.useState(() => escolherMesDaMedicao({
    lembrado: lembrado?.mesRefKey,
    salvo: carregarMesRefMedicao(obraId),
    months,
    padrao: mesAtualOuUltimo(months),
  }));
  React.useEffect(() => { if (obraId && mesRefKey) salvarMesRefMedicao(obraId, mesRefKey); }, [obraId, mesRefKey]);
  React.useEffect(() => {
    if (months.length && !months.some(m => m.key === mesRefKey)) setMesRefKey(months[months.length - 1].key);
  }, [months, mesRefKey]);

  const [registro, setRegistro] = React.useState(null);
  const [itensTrabalho, setItensTrabalho] = React.useState([]);
  // Começa true: a 1ª renderização (antes do useEffect de gerarMedicao rodar) não pode
  // cair no branch "Nenhuma medição aberta" — seria um falso negativo, já que a medição
  // pode existir e só não ter voltado do banco ainda.
  const [carregando, setCarregando] = React.useState(true);
  // Só falha de REDE (ou rede pendurada sem responder) ao buscar a medição do mês —
  // sem isto, offline caía no ramo "Nenhuma medição aberta / feche e aprove o mês
  // anterior", que é falso (o mês pode estar aberto, só não deu pra confirmar).
  const [medicaoOffline, setMedicaoOffline] = React.useState(false);
  // Erro do servidor (5xx, JWT recusado, statement timeout) ao buscar a medição do mês. NÃO é
  // "mês sem medição": a tela mostra o erro com "Tentar de novo" e não oferece "Abrir medição",
  // que sobrescreveria o rascunho que existe e não conseguimos ler (BUG-019).
  const [erroCarga, setErroCarga] = React.useState(false);
  // salvoEm da medição guardada no aparelho em uso (sem internet, só no modo foco), ou null.
  const [registroDoAparelho, setRegistroDoAparelho] = React.useState(null);
  const [retryTick, setRetryTick] = React.useState(0);
  // Sem internet a tela mostra o que foi guardado no aparelho. % medido, visto e observação
  // continuam editáveis (vão pra fila do aparelho, ver registrarEdicoes); abrir, fechar,
  // aprovar etc. dependem do servidor e esperam a conexão voltar.
  const somenteConsulta = !!(registroDoAparelho || dadosDoAparelho);
  const semRede = useSemRede();
  // Lidos na hora pelo aviso de reconexão: ele pode chegar de dentro do próprio
  // gerarMedicao (connectivity.reportSuccess), antes de o React renderizar o estado novo.
  const precisaRecarregarRef = React.useRef(false); // "Sem conexão" ou medição do aparelho
  // Só a busca mais recente aplica o resultado: trocar de mês com a rede lenta fazia a
  // resposta (ou o timeout de 8s) do mês anterior cair por cima do mês atual.
  const buscaIdRef = React.useRef(0);
  const avisarSemInternet = () => {
    toast('Precisa de internet para esta ação. O preenchimento do % medido continua funcionando.', { tone: 'warning', icon: 'alert-triangle' });
  };
  // Mudanças desta medição guardadas no aparelho e ainda não enviadas (medicaoSync).
  const [pendenteMes, setPendenteMes] = React.useState(null);
  const [estadoFila, setEstadoFila] = React.useState(() => offlineQueue.estado());
  const [descartandoPendencia, setDescartandoPendencia] = React.useState(false);
  // Horário do último envio feito por ESTA aba (ver medicaoSync.subscribe abaixo).
  const ultimoEnvioLocalRef = React.useRef(0);
  React.useEffect(() => {
    let vivo = true;
    let anterior = null;
    const ler = async () => {
      const item = obraId && mesRefKey ? await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null) : null;
      if (!vivo) return;
      // Cada tecla notifica a fila: só troca o estado quando muda algo que a tela mostra.
      const resumo = (i) => (i ? `${i.status}|${i.tentativas || 0}|${i.ultimoErro || ''}|${JSON.stringify(i.detalhe || null)}` : '');
      setPendenteMes(prev => (resumo(prev) === resumo(item) ? prev : item));
      const est = offlineQueue.estado();
      setEstadoFila(prev => (prev.semSessao === est.semSessao ? prev : est));
      // Sumiu da fila sem envio desta aba: outra aba enviou. Relê do banco, senão a base das
      // próximas edições seria o valor antigo (e acusaria conflito com a própria edição).
      if (anterior && !item && Date.now() - ultimoEnvioLocalRef.current > 3000) setRetryTick(t => t + 1);
      anterior = item;
    };
    ler();
    const sair = offlineQueue.subscribe(ler);
    return () => { vivo = false; sair(); };
  }, [obraId, mesRefKey]);
  const [salvando, setSalvando] = React.useState(false);
  const [busca, setBusca] = React.useState(lembrado?.busca ?? '');
  const [pavimento, setPavimento] = React.useState(lembrado?.pavimento ?? 'Todos');
  const [ordemPavAberto, setOrdemPavAberto] = React.useState(false);
  // Filtros de coluna (menu da setinha no cabeçalho), no mesmo formato da Lista: por coluna, lista de valores
  // marcados ou condição. Valem só para a tela, como busca e pavimento: somem ao trocar de mês ou obra e ao
  // recarregar a página, mas sobrevivem à troca de aba (ver `memoriaRef`).
  const [filtrosColuna, setFiltrosColuna] = React.useState(lembrado?.filtrosColuna ?? {});
  const [mostrarConfirmPrevisto, setMostrarConfirmPrevisto] = React.useState(false);
  const [mostrarConfirmFechar, setMostrarConfirmFechar] = React.useState(false);
  const [mostrarConfirmReabrir, setMostrarConfirmReabrir] = React.useState(false);
  const [mostrarConfirmAprovar, setMostrarConfirmAprovar] = React.useState(false);
  const [mostrarConfirmDesaprovar, setMostrarConfirmDesaprovar] = React.useState(false);
  const [mostrarDefasagemAprovacao, setMostrarDefasagemAprovacao] = React.useState(false);
  const [mostrarConfirmLimpar, setMostrarConfirmLimpar] = React.useState(false);
  const [mostrarConfirmExcluir, setMostrarConfirmExcluir] = React.useState(false);
  // { mesKey, pendentes } — mesKey é o mês que a checagem mirou (pode ser o mês sendo
  // aberto OU o mês seguinte ao que está sendo aprovado, ver aprovarMedicao), não
  // necessariamente o mês selecionado na tela.
  const [pendenciasAbertura, setPendenciasAbertura] = React.useState(null);

  // Largura das colunas da tabela principal — mesmo padrão de ListaInterativa.jsx.
  const [colWidths, setColWidths] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem(`crono_medicao_widths_${obraId}`) || 'null') || {}; }
    catch { return {}; }
  });
  React.useEffect(() => {
    if (obraId) localStorage.setItem(`crono_medicao_widths_${obraId}`, JSON.stringify(colWidths));
  }, [colWidths, obraId]);
  const getColW = (colId) => colWidths[colId] ?? MEDICAO_COL_DEFWIDTH[colId] ?? 100;
  const startColResize = (ev, colId) => {
    ev.preventDefault(); ev.stopPropagation();
    const startX = ev.clientX;
    const startW = getColW(colId);
    const onMove = (e2) => setColWidths(prev => ({ ...prev, [colId]: Math.max(50, startW + e2.clientX - startX) }));
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  const resizeHandle = (colId) => (
    <div
      style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 5, cursor: 'col-resize', zIndex: 5 }}
      onClick={ev => ev.stopPropagation()}
      onMouseDown={ev => startColResize(ev, colId)}
    />
  );

  // Tarefas fora do mês escolhidas manualmente (ver ModalIncluirTarefa) — persistidas
  // no rascunho como `manual: true` e recarregadas com ele (ver gerarMedicao).
  const [idsManuais, setIdsManuais] = React.useState(() => new Set());
  const [modalIncluirAberto, setModalIncluirAberto] = React.useState(false);
  const [modalEnviarAberto, setModalEnviarAberto] = React.useState(false);

  // Observação por tarefa (card mobile): editor embutido no card, some fechado por
  // padrão — só abre id-a-id (notasAbertas) com um rascunho próprio (notaDrafts) até
  // "Salvar" gravar em itensTrabalho/persistirRascunho; "Cancelar" descarta o rascunho.
  const [notasAbertas, setNotasAbertas] = React.useState(() => new Set());
  const [notaDrafts, setNotaDrafts] = React.useState({});

  // Grupos recolhidos (ids). Local: recolher aqui não mexe no cronograma.
  const [collapsed, setCollapsed] = React.useState(() => lembrado?.collapsed ?? new Set());
  // Último nível escolhido no select "Estrutura", só para o select mostrar o que foi
  // aplicado (em vez de sempre voltar a "Escolher…"). Some de novo assim que um chevron
  // é clicado à mão, porque nesse momento deixa de ser verdade que a árvore inteira está
  // naquele nível — ver alternarGrupo.
  const [nivelEstrutura, setNivelEstrutura] = React.useState(lembrado?.nivelEstrutura ?? '');

  // Recolher a faixa de filtros/ações — mesma ideia do ribbon da Lista, só que aqui é um
  // toggle único (sem abas). Persistido por navegador (não por obra: é preferência de tela).
  const [filtrosRecolhidos, setFiltrosRecolhidos] = React.useState(() => localStorage.getItem('crono_medicao_filtros_recolhidos') === '1');
  React.useEffect(() => {
    try { localStorage.setItem('crono_medicao_filtros_recolhidos', filtrosRecolhidos ? '1' : '0'); } catch { /* ignore */ }
  }, [filtrosRecolhidos]);

  const [mesesComMedicao, setMesesComMedicao] = React.useState([]);
  const [pdfFormat, setPdfFormat] = React.useState('a3');
  const [exportando, setExportando] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false);
  const exportRef = React.useRef(null);
  // Anotação livre da medição (botão "Anotações"): a janela edita um rascunho local e só grava no Salvar.
  const [anotacaoAberta, setAnotacaoAberta] = React.useState(false);
  const [anotacaoDraft, setAnotacaoDraft] = React.useState('');
  const [salvandoAnotacao, setSalvandoAnotacao] = React.useState(false);
  // Se a anotação sai no Excel/PDF: escolha no menu Exportar, por obra (marcada por padrão, e só vale
  // quando a medição tem anotação) — mesmo padrão do exportHiddenCols logo abaixo.
  const [exportarAnotacao, setExportarAnotacao] = React.useState(() => {
    try { return localStorage.getItem(`medicao_export_anotacoes_${obraId}`) !== '0'; } catch { return true; }
  });
  React.useEffect(() => {
    if (obraId) { try { localStorage.setItem(`medicao_export_anotacoes_${obraId}`, exportarAnotacao ? '1' : '0'); } catch { /* ignore */ } }
  }, [exportarAnotacao, obraId]);
  // Quais colunas entram no Excel/PDF — mesmo padrão de usoHiddenCols (Cronograma.jsx,
  // aba Uso da Tarefa): Set persistido por obra, vazio por padrão (exporta tudo até
  // alguém desmarcar algo no popover "Colunas" do dropdown Exportar).
  const [exportHiddenCols, setExportHiddenCols] = React.useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(`medicao_export_hidden_${obraId}`) || '[]')); }
    catch { return new Set(); }
  });
  React.useEffect(() => {
    if (obraId) { try { localStorage.setItem(`medicao_export_hidden_${obraId}`, JSON.stringify([...exportHiddenCols])); } catch { /* ignore */ } }
  }, [exportHiddenCols, obraId]);
  const exportColsVisiveis = MEDICAO_COL_IDS.filter(id => !exportHiddenCols.has(id));
  const toggleExportCol = (id) => setExportHiddenCols(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  // wbsMap vem por prop, já calculado uma única vez em CronogramaFull (que nunca desmonta
  // ao trocar de aba) — evita recalcular do zero sobre todas as etapas a cada vez que o
  // usuário entra nesta aba (mesmo motivo de UsoTarefaView receber por prop).
  const disciplinaInfo = React.useMemo(() => computeDisciplinaInfo(etapas, wbsMap), [etapas, wbsMap]);

  // Monta as linhas do mês a partir do cronograma vivo. Usado enquanto a medição está
  // aberta (rascunho) — medição fechada NÃO passa por aqui, ver abaixo.
  const montarDoCronograma = React.useCallback((idsExtras) => buildItensMedicao(etapas, mesRefKey, {
    monthlyDist, wbsMap, disciplinaInfo, idsExtras, valorVinculadoMap: weightOverride,
  }), [etapas, mesRefKey, monthlyDist, wbsMap, disciplinaInfo, weightOverride]);

  // Rede real "sem sinal" pode deixar a requisição pendente por muito tempo em vez de
  // falhar: resolve com `erro` depois de 8s (mesmo limite do Cronograma.jsx).
  const comLimiteDeRede = (promessa, erro) => Promise.race([
    promessa,
    new Promise((resolve) => setTimeout(() => resolve({ data: null, error: erro }), 8000)),
  ]);

  const gerarMedicao = React.useCallback(async () => {
    if (!obraId || !mesRefKey) { setItensTrabalho([]); setRegistro(null); setIdsManuais(new Set()); setCarregando(false); return; }
    const buscaId = ++buscaIdRef.current;
    const atual = () => buscaId === buscaIdRef.current;
    setCarregando(true);
    // O que a pessoa preencheu e ainda não subiu vai por cima do registro (do banco ou do
    // aparelho), senão um reload mostraria os valores antigos. Lido depois da busca, já com
    // as gravações em andamento concluídas.
    const lerPendente = async () => {
      await ultimaGravacaoRef.current?.catch(() => {});
      return medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null);
    };
    // Mesmo limite de 8s do carregamento do cronograma (Cronograma.jsx): rede real
    // "sem sinal" pode ficar pendente muito tempo em vez de falhar na hora.
    const TIMEOUT_REDE = { timeout: true };
    const chaveMes = `${obraId}|${mesRefKey}`;
    // Sem rede, no modo foco (fluxo de campo): a medição deste mês guardada no aparelho,
    // só para consulta. "Não existe medição" (registro null) também fica guardado, e é
    // diferente de nada guardado, que cai no "Sem conexão".
    const semRede = async (erro) => {
      connectivity.reportError(erro);
      const guardado = hideChrome ? await offlineCache.ler('medicao', chaveMes) : null;
      const pendente = guardado ? await lerPendente() : null;
      if (!atual()) return;
      setErroCarga(false);
      precisaRecarregarRef.current = true;
      if (guardado) {
        aplicarRegistro(guardado.dados.registro, pendente);
        setRegistroDoAparelho(guardado.salvoEm);
        setMedicaoOffline(false);
      } else {
        // Limpa o mês anterior: o "Sem conexão" só aparece com a lista vazia, e sem isto a
        // tela mostrava os itens do mês de antes sob o mês novo.
        setRegistro(null);
        setItensTrabalho([]);
        setIdsManuais(new Set());
        setMedicaoOffline(true);
      }
      setCarregando(false);
    };
    // Modo avião: o navegador já sabe que não há rede, não adianta esperar os 8s.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await semRede({ message: 'Failed to fetch' });
      return;
    }
    const { data: reg, error: regErro } = await comLimiteDeRede(medicaoMensalService.buscarPorMes(obraId, mesRefKey), TIMEOUT_REDE);
    if (!atual()) return;
    if (regErro && (regErro === TIMEOUT_REDE || isNetworkError(regErro) || regErro.status === 0)) {
      await semRede(regErro === TIMEOUT_REDE ? { message: 'Failed to fetch' } : regErro);
      return;
    }
    if (regErro) {
      // Falha que não é de rede: não dá para dizer se o mês tem medição. Limpa a tela (senão
      // os itens do mês anterior ficariam editáveis sob o mês novo) e mostra o erro.
      setMedicaoOffline(false);
      setRegistroDoAparelho(null);
      setRegistro(null);
      setItensTrabalho([]);
      setIdsManuais(new Set());
      setErroCarga(true);
      setCarregando(false);
      return;
    }
    const pendente = await lerPendente();
    if (!atual()) return;
    setErroCarga(false);
    setMedicaoOffline(false);
    setRegistroDoAparelho(null);
    precisaRecarregarRef.current = false; // antes do reportSuccess, que lê este ref
    if (!regErro) {
      connectivity.reportSuccess();
      if (hideChrome) offlineCache.gravar('medicao', chaveMes, { registro: reg });
    }
    aplicarRegistro(reg, pendente);
    setCarregando(false);
  }, [obraId, mesRefKey, etapas, wbsMap, disciplinaInfo, montarDoCronograma, hideChrome]);

  // Sempre a versão atual pra quem roda fora do render (ouvinte do envio, depois de awaits).
  const aplicarRegistroRef = React.useRef(null);
  const registroRef = React.useRef(registro);
  registroRef.current = registro;
  const itensRef = React.useRef(itensTrabalho);
  itensRef.current = itensTrabalho;
  // Última gravação de edição no aparelho (encadeadas, ver registrarEdicoes).
  const ultimaGravacaoRef = React.useRef(null);

  // Monta a tela a partir do registro do mês (do banco ou guardado no aparelho) e, por
  // cima, do que está na fila do aparelho pra esta mesma medição.
  function aplicarRegistro(reg, pendente) {
    const alteracoes = pendente && reg && (pendente.payload?.baseId == null || String(pendente.payload.baseId) === String(reg.id))
      ? pendente.payload.alteracoes : null;
    // Aceita as duas chaves: o rascunho grava `manual`, o snapshot de fechamento grava
    // `foraDoMes`. Lendo só uma delas, uma medição fechada voltava sem os itens extras e
    // os totais da tela divergiam do valor congelado que o histórico mostra.
    const idsSalvos = new Set((reg?.itens || []).filter(i => i.manual || i.foraDoMes).map(i => i.id));
    setIdsManuais(idsSalvos);
    setRegistro(reg);
    // Medição FECHADA (ou APROVADA, mais congelada ainda) é documento: renderiza do
    // snapshot congelado, não do cronograma. Antes ela era recalculada a cada abertura,
    // então mudar custo ou datas depois do fechamento alterava os valores exibidos e
    // eles divergiam do histórico.
    if (reg?.status === 'fechada' || reg?.status === 'aprovada') {
      setItensTrabalho(hidratarSnapshot(reg.itens, etapas, { wbsMap, disciplinaInfo }));
    } else if (reg) {
      setItensTrabalho(aplicarAlteracoes(mergePercMedido(montarDoCronograma(idsSalvos), reg.itens), alteracoes));
    } else {
      // Sem registro: nada de itens. O mês só passa a existir depois de "Abrir medição".
      setItensTrabalho([]);
    }
  }
  aplicarRegistroRef.current = aplicarRegistro;

  // Carrega ao montar e sempre que trocar de mês/obra — edições em andamento do
  // usuário não são perdidas por mudanças não relacionadas.
  React.useEffect(() => { gerarMedicao(); }, [obraId, mesRefKey, retryTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // Reconexão: ver useRetryOnReconnect logo depois de persistirRascunho.
  // O Cronograma recarrega no lugar quando a conexão volta (não desmonta esta tela): ao
  // trocar o pacote do aparelho pelo do banco, remonta os itens com as etapas atuais.
  const dadosDoAparelhoAntesRef = React.useRef(dadosDoAparelho);
  React.useEffect(() => {
    if (dadosDoAparelhoAntesRef.current && !dadosDoAparelho) setRetryTick((t) => t + 1);
    dadosDoAparelhoAntesRef.current = dadosDoAparelho;
  }, [dadosDoAparelho]);
  // Envio que deu certo: remonta a tela com o que o banco tem agora (inclusive o que outra
  // pessoa gravou e a mesclagem preservou) e o que ainda está na fila por cima. Trocar só o
  // registro deixava a tela com valores velhos: o Fechar gravaria o snapshot da tela por
  // cima, e a base das próximas edições não seria o que a pessoa vê.
  React.useEffect(() => medicaoSync.subscribe(async ({ chave, registro: novo }) => {
    if (chave !== medicaoSync.chave(obraId, mesRefKey)) return;
    ultimoEnvioLocalRef.current = Date.now();
    if (!registroRef.current || String(registroRef.current.id) !== String(novo.id)) { setRetryTick(t => t + 1); return; }
    await ultimaGravacaoRef.current?.catch(() => {});
    const pendente = await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null);
    setRegistroDoAparelho(null);
    aplicarRegistroRef.current?.(novo, pendente);
  }), [obraId, mesRefKey]);

  // Faixa de aviso: a data mais antiga entre o cronograma e a medição guardados.
  const guardadoEm = [dadosDoAparelho, registroDoAparelho].filter(Boolean).sort((a, b) => a - b)[0] || null;
  const avisoOffline = guardadoEm ? (
    <AvisoOffline
      texto={`Sem internet. Dados de ${quandoFoiGuardado(guardadoEm)}, guardados neste aparelho.${registro?.status === 'rascunho' && !readOnly
        ? ' O que você preencher fica guardado e é enviado quando a conexão voltar.'
        : ' Só para consulta até a conexão voltar.'}`}
      onRetry={() => { setRetryTick((t) => t + 1); if (dadosDoAparelho) onTentarConexao?.(); }}
    />
  ) : null;
  const avisoPendencia = (() => {
    const pend = pendenteMes;
    if (!pend) return null;
    if (pend.status === 'revisar') {
      const conflitos = pend.detalhe?.tipo === 'conflito' ? (pend.detalhe.conflitos || []) : [];
      const nomes = [...new Set(conflitos.map(c => String(c.id)))].slice(0, 3)
        .map(id => itensTrabalho.find(l => String(l.id) === id)?.descricao).filter(Boolean);
      return (
        <div className="aviso-offline aviso-pendencia-erro" role="alert">
          <Icon name="alert-triangle" size={15} />
          <span className="aviso-offline-texto">
            {pend.ultimoErro}{nomes.length ? ` (${nomes.join(', ')}${conflitos.length > nomes.length ? '…' : ''})` : ''}
          </span>
          {conflitos.length ? (
            <>
              <button type="button" className="aviso-offline-acao" onClick={() => medicaoSync.resolverConflito(pend, 'meus')}>Usar os meus</button>
              <button type="button" className="aviso-offline-acao"
                onClick={async () => { await medicaoSync.resolverConflito(pend, 'sistema'); setRetryTick(t => t + 1); }}>Usar os do sistema</button>
            </>
          ) : (
            <>
              <button type="button" className="aviso-offline-acao" onClick={() => offlineQueue.reativar(pend.id)}>Tentar de novo</button>
              <button type="button" className="aviso-offline-acao" onClick={() => setDescartandoPendencia(true)}>Descartar</button>
            </>
          )}
        </div>
      );
    }
    if (estadoFila.semSessao) return <AvisoOffline texto="Entre de novo com internet para enviar o que foi preenchido neste aparelho." />;
    if (semRede) return <AvisoOffline texto="O que você preencheu está guardado neste aparelho e será enviado quando a conexão voltar." />;
    // Com rede mas sem conseguir enviar (servidor fora, medição sendo alterada): antes uma
    // falha do autosave sempre avisava; sem isto ficaria em silêncio.
    if ((pend.tentativas || 0) > 0) {
      return <AvisoOffline texto="Não foi possível enviar agora. O que você preencheu está guardado neste aparelho e será reenviado sozinho." onRetry={() => offlineQueue.flush()} />;
    }
    return null;
  })();
  const confirmarDescartePendencia = async () => {
    setDescartandoPendencia(false);
    await medicaoSync.descartar(pendenteMes);
    setRetryTick(t => t + 1); // volta a mostrar o que está no banco (ou guardado)
  };

  const msgSemMedicaoGuardada = hideChrome
    ? 'A medição deste mês não está guardada neste aparelho. Com internet, abra este mês pela Medição para poder consultar sem conexão.'
    : undefined;

  // Fecha o dropdown de exportação ao clicar fora.
  React.useEffect(() => {
    if (!exportOpen) return;
    const h = (e) => { if (exportRef.current && !exportRef.current.contains(e.target)) setExportOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [exportOpen]);

  // Fecha o dropdown de ações ao clicar fora — mesmo padrão do dropdown de exportação.
  const [acoesOpen, setAcoesOpen] = React.useState(false);
  const acoesRef = React.useRef(null);
  React.useEffect(() => {
    if (!acoesOpen) return;
    const h = (e) => { if (acoesRef.current && !acoesRef.current.contains(e.target)) setAcoesOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [acoesOpen]);

  // Mantém a medição guardada no aparelho em dia depois de cada gravação (rascunho,
  // abrir, fechar...), só no modo foco e nunca a partir do que já veio do aparelho.
  React.useEffect(() => {
    if (!hideChrome || somenteConsulta || carregando || !registro) return;
    if (registro.obra_id !== obraId || registro.mes_referencia !== mesRefKey) return;
    offlineCache.gravar('medicao', `${obraId}|${mesRefKey}`, { registro });
  }, [registro]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sem rede: os meses guardados no aparelho (status no seletor, salto pro mês mais
  // recente, ordem dos meses). Sem isto aparecia um "Aprove primeiro..." falso.
  React.useEffect(() => {
    let vivo = true;
    const semRedeMeses = typeof navigator !== 'undefined' && navigator.onLine === false;
    (semRedeMeses
      ? Promise.resolve({ data: null, error: { offline: true } })
      : comLimiteDeRede(medicaoMensalService.listarMeses(obraId), { timeout: true })
    ).then(async ({ data, error }) => {
      if (!vivo) return;
      if (!error) {
        setMesesComMedicao(data);
        if (hideChrome) offlineCache.gravar('medicaoMeses', obraId, data);
        return;
      }
      const guardado = hideChrome ? await offlineCache.ler('medicaoMeses', obraId) : null;
      if (vivo) setMesesComMedicao(guardado ? guardado.dados : []);
    });
    return () => { vivo = false; };
  }, [obraId, registro, retryTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mês inicial da medição da obra (obras.medicao_mes_inicial) — null = cronograma inteiro.
  const [mesInicial, setMesInicial] = React.useState(null);
  const [mostrarMesInicial, setMostrarMesInicial] = React.useState(false);
  React.useEffect(() => {
    let vivo = true;
    setMesInicial(null);
    const semRedeInicio = typeof navigator !== 'undefined' && navigator.onLine === false;
    (semRedeInicio
      ? Promise.resolve({ data: null, error: { offline: true } })
      : comLimiteDeRede(medicaoMensalService.buscarMesInicial(obraId), { timeout: true })
    ).then(async ({ data, error }) => {
      let r = data;
      if (error) {
        const guardado = hideChrome ? await offlineCache.ler('medicaoMesInicial', obraId) : null;
        r = guardado ? guardado.dados : null;
      } else if (hideChrome) {
        offlineCache.gravar('medicaoMesInicial', obraId, data);
      }
      if (!vivo) return;
      setMesInicial(r);
      // Não deixa a tela nascer num mês fora do período (chute inicial/localStorage).
      if (r) setMesRefKey(k => (k && k < r ? r : k));
    });
    return () => { vivo = false; };
  }, [obraId]);
  const salvarMesInicial = async (mes) => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    setSalvando(true);
    const { error } = await medicaoMensalService.definirMesInicial(obraId, mes);
    setSalvando(false);
    if (error) {
      // PGRST202 = RPC ainda não existe no banco (migration 20260928000001 pendente com o TI).
      const pendente = error.code === 'PGRST202' || /function .* does not exist/i.test(error.message || '');
      toast(pendente
        ? 'Início da medição ainda não liberado no banco — aguardando o TI aplicar a atualização.'
        : `Não foi possível salvar o início da medição: ${error.message || 'erro desconhecido'}`,
        { tone: 'danger', icon: 'alert-triangle' });
      return;
    }
    setMesInicial(mes);
    setMostrarMesInicial(false);
    if (mes && mesRefKey < mes) setMesRefKey(mes);
    toast(mes ? `Medição começa em ${mesLabel(mes)}` : 'Medição volta a começar no primeiro mês do cronograma', { tone: 'success', icon: 'check' });
  };

  // Ao entrar na tela, cai sempre na medição mais recente que existe no banco — aberta,
  // fechada ou aprovada, tanto faz: é o mês onde o trabalho realmente está, e não o mês
  // do calendário (mesAtualOuUltimo) nem o último mês que o usuário olhou (localStorage),
  // que ficavam apontando pra um mês sem medição nenhuma. Só na 1ª carga de cada obra: a
  // ref impede de reposicionar o seletor depois, já que listarMeses roda de novo a cada
  // salvamento e jogaria o usuário de volta pra cá no meio da navegação.
  // Voltando de outra aba (há memória desta obra) a pessoa já está no mês que estava vendo: o salto para a
  // medição mais recente vale só na 1ª entrada da obra desde que a página carregou. Sem isso ele pularia o mês
  // lembrado e o reset por troca de mês (mais abaixo) apagaria os filtros que ela acabou de recuperar.
  const autoMesRefObraRef = React.useRef(lembrado ? obraId : null);
  React.useEffect(() => {
    if (!obraId || autoMesRefObraRef.current === obraId) return;
    if (!months.length || !mesesComMedicao.length) return;
    autoMesRefObraRef.current = obraId;
    // "AAAA-MM" ordena como string; não depende da ordenação que veio do banco.
    const ultima = mesesComMedicao.reduce((a, m) => (m.mes_referencia > a ? m.mes_referencia : a), '');
    if (ultima && months.some(m => m.key === ultima)) setMesRefKey(ultima);
  }, [obraId, months, mesesComMedicao]);

  // Estado por mês, para marcar o seletor: 'fechada' | 'rascunho' | undefined.
  const statusPorMes = React.useMemo(
    () => Object.fromEntries(mesesComMedicao.map(m => [m.mes_referencia, m.status])),
    [mesesComMedicao]
  );
  // 'aprovada' entra na mesma lista de 'fechada': é o mesmo snapshot congelado, só que
  // num passo adiante do ciclo — some do histórico seria uma regressão (o mês mais
  // "definitivo" de todos desaparecendo da lista de fechamentos).
  const fechadas = React.useMemo(() => mesesComMedicao.filter(m => m.status === 'fechada' || m.status === 'aprovada'), [mesesComMedicao]);

  const aprovada = registro?.status === 'aprovada';
  const fechada = registro?.status === 'fechada' || aprovada;
  const aberta = !!registro && !fechada;
  // Sem registro no banco a medição não existe: nada editável até "Abrir medição".
  // Antes a ausência de registro deixava a tela livre, indistinguível de um rascunho.
  // Sem internet (somenteConsulta) o rascunho continua editável: vai pra fila do aparelho.
  // Enquanto carrega (troca de mês, recarga da reconexão) ou grava a lista, não: a edição
  // iria pro mês novo com a base do registro antigo, ou seria apagada pela recarga.
  const bloqueado = readOnly || fechada || !registro || carregando || salvando;

  // Ciclo de abertura/fechamento precisa seguir a ordem dos meses: não dá pra abrir um mês
  // enquanto o anterior não estiver aprovado, nem reabrir/desaprovar um mês enquanto algum
  // posterior já foi criado (senão os documentos deixam de bater com a ordem real).
  // A cadeia só conta do mês inicial da obra em diante: o 1º mês de medição fica sem
  // mesAnterior, então abre sem exigir aprovação/reprogramação dos meses de antes.
  const mesesCadeia = React.useMemo(() => mesesDaMedicao(months, mesInicial), [months, mesInicial]);
  // Lista dos seletores de mês (computador e celular): sem os meses antes do início da medição.
  const mesesNoSeletor = React.useMemo(() => mesesDoSeletor(months, mesInicial, statusPorMes), [months, mesInicial, statusPorMes]);
  const foraDoPeriodo = !!mesInicial && mesRefKey < mesInicial;
  const mesIdxAtual = mesesCadeia.findIndex(m => m.key === mesRefKey);
  const mesAnterior = mesIdxAtual > 0 ? mesesCadeia[mesIdxAtual - 1] : null;
  const statusAnterior = mesAnterior ? statusPorMes[mesAnterior.key] : undefined;
  // Antes bastava o mês anterior estar 'fechada'; agora precisa estar 'aprovada' — fechar
  // já não é mais suficiente pra liberar o mês seguinte, só aprovar (ver aprovarMedicao).
  const anteriorNaoAprovada = !!mesAnterior && statusAnterior !== 'aprovada';
  // Cada mês só abre depois que o anterior já tem uma Reprogramação salva (o retrato do
  // cronograma antes de reprogramar pra frente) — sem isso, o previsto congelado na
  // abertura deste mês partiria de um cronograma que ainda não foi "fechado" pra trás.
  // Primeiro mês do cronograma (sem mesAnterior) não exige nada.
  const mesesComRep = React.useMemo(() => mesesComReprogramacao(reprogramacoes), [reprogramacoes]);
  const anteriorSemReprogramacao = !!mesAnterior && !mesesComRep.has(mesAnterior.key);
  // 'aprovada' conta junto de 'fechada' aqui pelo mesmo motivo de `fechadas` acima: é um
  // estado "mais fechado" ainda, então também tem que bloquear reabrir um mês anterior.
  const proximaFechadaPosterior = mesIdxAtual >= 0
    ? mesesCadeia.slice(mesIdxAtual + 1).find(m => statusPorMes[m.key] === 'fechada' || statusPorMes[m.key] === 'aprovada')
    : undefined;
  const existePosteriorFechada = !!proximaFechadaPosterior;
  // Excluir também segue a ordem, mas ao contrário de abrir: é a operação inversa de
  // abrir/fechar, então desfazer precisa ir do mês mais recente pro mais antigo (mesma
  // direção de reabrir) — só dá pra excluir o mês mais NOVO já criado, senão abre um
  // buraco no meio da sequência (o posterior fica criado, este alvo fica sem nada).
  const proximaCriadaPosterior = mesIdxAtual >= 0
    ? mesesCadeia.slice(mesIdxAtual + 1).find(m => !!statusPorMes[m.key])
    : undefined;
  const existePosteriorCriada = !!proximaCriadaPosterior;
  // Excluir apaga tudo sem deixar rastro (ao contrário de Limpar) — com % já preenchido
  // isso é perda de dado real, então força passar por "Limpar" primeiro (que ao menos
  // mantém o registro) em vez de deixar excluir de uma tacada só.
  const temPercMedidoPreenchido = itensTrabalho.some(i => (i.percMedido || 0) > 0);

  // Opções na ordem de cadastro dos pavimentos da obra (não alfabética) — ver ordenarPavimentos.
  const pavimentos = React.useMemo(
    () => ['Todos', ...ordenarPavimentos(itensTrabalho.map(i => i.pavimento), pavimentosOrdem)],
    [itensTrabalho, pavimentosOrdem]
  );
  // Botão "Ordenar": precisa de pelo menos dois pavimentos com nome, de quem pode editar o
  // cronograma e da gravação vinda do Cronograma. A janela lista TODOS os pavimentos das tarefas do
  // cronograma (não só os deste mês, que são os do filtro acima), sem repetir: a ordem é uma só para
  // todos os meses. "—" (sem pavimento) fica fora e sempre por último no filtro.
  const pavimentosParaOrdenar = React.useMemo(() => pavimentosDoCronograma(etapas, pavimentosOrdem), [etapas, pavimentosOrdem]);
  const podeOrdenarPavimentos = !readOnly && !!onSalvarOrdemPavimentos && pavimentosParaOrdenar.length > 1;
  // Nome que prevalece para cada pavimento (o do cadastro, se houver): " puc" na tarefa
  // aparece como "PUC", e o filtro compara pela mesma chave (chavePavimento), não pelo texto cru.
  const nomePavimento = React.useMemo(() => {
    const mapa = new Map(pavimentos.slice(1).map(p => [chavePavimento(p), p]));
    return (p) => mapa.get(chavePavimento(p)) ?? String(p ?? '').trim();
  }, [pavimentos]);

  // Denominador = só o previsto do mês. Itens fora do mês somam ao realizado
  // (numerador) mas não ao previsto, então % executado pode passar de 100%.
  const valorTotalBase = React.useMemo(
    () => itensTrabalho.reduce((s, i) => s + (i.foraDoMes ? 0 : i.valor), 0),
    [itensTrabalho]
  );

  // Valor de uma tarefa numa coluna, para os filtros do cabeçalho: `raw` é o valor de comparação
  // (percentuais em 0 a 100, valores em R$, datas como Date) e `label` o texto que a tabela mostra.
  const medicaoFiltroVal = (i, colId) => {
    switch (colId) {
      case 'servico':   { const v = String(numeroServico(i) ?? ''); return { raw: v, label: v }; }
      case 'descricao': return { raw: i.descricao, label: i.descricao };
      case 'pavimento': { const v = nomePavimento(i.pavimento); return { raw: v, label: v }; }
      case 'inicio':    return { raw: offsetToDate(i.inicioOff), label: i.dataInicio };
      case 'termino':   return { raw: offsetToDate(i.terminoOff - 1), label: i.dataTermino };
      case 'dur':       return { raw: i.duracaoDias, label: String(i.duracaoDias) };
      case 'peso': { const v = (i.foraDoMes || !valorTotalBase) ? 0 : (i.valor / valorTotalBase) * 100; return { raw: v, label: fmtPct100(v) }; }
      case 'executado': return { raw: i.percExecutado, label: fmtPct100(i.percExecutado) };
      case 'medido':    return { raw: i.percMedido, label: fmtPct100(i.percMedido) };
      case 'valorAMedir': return { raw: i.valor, label: formatBRL(i.valor, 2) };
      case 'valorMedido': { const v = (i.valor * i.percMedido) / 100; return { raw: v, label: formatBRL(v, 2) }; }
      default: return { raw: '', label: '' };
    }
  };
  const tipoDaColuna = (colId) => MEDICAO_TIPO_COL[colId] || 'text';
  // Busca e pavimento (os filtros de sempre da tela) juntos num só teste.
  const passaBuscaEPavimento = (i) => (
    (pavimento === 'Todos' || chavePavimento(i.pavimento) === chavePavimento(pavimento)) &&
    (busca.trim() === '' ||
      i.descricao.toLowerCase().includes(busca.trim().toLowerCase()) ||
      i.wbs.includes(busca.trim()))
  );
  const filtradas = React.useMemo(
    () => itensTrabalho.filter(i =>
      passaBuscaEPavimento(i) && passaFiltrosDeColuna(filtrosColuna, (c) => medicaoFiltroVal(i, c), tipoDaColuna)),
    [itensTrabalho, pavimento, busca, filtrosColuna, valorTotalBase, nomePavimento, rowNumberMap] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Valores possíveis de uma coluna para o menu dela: as tarefas que passam em busca, pavimento e nos
  // filtros das OUTRAS colunas (como no Excel), sem a própria coluna na conta.
  const entradasDaColuna = (colId) => itensTrabalho
    .filter(i => passaBuscaEPavimento(i) && passaFiltrosDeColuna(filtrosColuna, (c) => medicaoFiltroVal(i, c), tipoDaColuna, colId))
    .map(i => medicaoFiltroVal(i, colId));
  // Só roda pra medição fechada/aprovada (documento): compara o snapshot congelado com o
  // que o cronograma diria hoje — sem isso, uma data/duração/vínculo que mudou depois do
  // fechamento fica invisível na tela (ver gerarMedicao, mais acima). rascunho não entra
  // aqui porque já lê o cronograma ao vivo o tempo todo, não pode "defasar" dele mesmo.
  const defasagem = React.useMemo(
    () => (fechada && registro?.itens)
      ? detectarDefasagem(registro.itens, etapas, mesRefKey, { monthlyDist, wbsMap, disciplinaInfo, valorVinculadoMap: weightOverride })
      : [],
    [fechada, registro, etapas, mesRefKey, monthlyDist, wbsMap, disciplinaInfo, weightOverride]
  );
  const linhas = React.useMemo(
    () => computeArvoreMedicao(filtradas, etapas, valorTotalBase, collapsed),
    [filtradas, etapas, valorTotalBase, collapsed]
  );
  // Árvore sem colapso nenhum: base do seletor de níveis e do aplicarNivel. A `linhas`
  // não serve porque um grupo colapsado esconde os descendentes, e o nível mais fundo
  // sumiria da lista de opções conforme o usuário recolhe.
  const arvoreCompleta = React.useMemo(
    () => computeArvoreMedicao(filtradas, etapas, valorTotalBase, new Set()),
    [filtradas, etapas, valorTotalBase]
  );
  // Nível das "etapas de topo" pro accordion mobile: normalmente nível 0, mas várias
  // obras têm um único grupo-raiz tipo "Resumo" envolvendo o cronograma inteiro (peso
  // 100%) — nesse caso as etapas de verdade (SERVIÇOS INICIAIS, INFRAESTRUTURA...) ficam
  // no nível 1, e colorir/accordionar no nível 0 pintava só o "Resumo" sozinho. Se o
  // nível 0 tem exatamente 1 grupo, desce um nível; do contrário usa o 0 normalmente.
  const nivelEtapaMobile = React.useMemo(() => {
    const nivel0 = arvoreCompleta.filter(l => l.tipo === 'grupo' && (l.nivel || 0) === 0);
    return nivel0.length === 1 ? 1 : 0;
  }, [arvoreCompleta]);
  // Ids das etapas de topo (no nível acima) — base do accordion mobile em alternarGrupo
  // e do auto-colapso ao entrar. Vem de arvoreCompleta (não de `linhas`) porque não pode
  // depender do próprio `collapsed` que está sendo alterado.
  const nivel0Ids = React.useMemo(
    () => arvoreCompleta.filter(l => l.tipo === 'grupo' && (l.nivel || 0) === nivelEtapaMobile).map(l => l.id),
    [arvoreCompleta, nivelEtapaMobile]
  );
  // Nº de tarefas (folhas) sob cada etapa de topo — só pro resumo mobile ("peso 35% · 7
  // tarefas"). arvoreCompleta é ordem depth-first: cada grupo é seguido dos próprios
  // descendentes até o próximo item de nível <= o dele, daí a varredura por índice.
  const contagemPorGrupo = React.useMemo(() => {
    const mapa = {};
    arvoreCompleta.forEach((l, i) => {
      if (l.tipo !== 'grupo' || (l.nivel || 0) !== nivelEtapaMobile) return;
      let count = 0;
      for (let j = i + 1; j < arvoreCompleta.length; j++) {
        const cur = arvoreCompleta[j];
        if (cur.tipo === 'grupo' && (cur.nivel || 0) <= nivelEtapaMobile) break;
        if (cur.tipo === 'item') count++;
      }
      mapa[l.id] = count;
    });
    return mapa;
  }, [arvoreCompleta, nivelEtapaMobile]);
  // Cor de cada linha (grupo de topo, subníveis e tarefas) = a cor da etapa de topo que
  // a contém — mesma varredura depth-first de contagemPorGrupo, só que carregando a cor
  // "corrente" adiante em vez de contar. Só usado no accordion mobile.
  const corPorLinha = React.useMemo(() => {
    const mapa = {};
    let corAtual = ETAPA_CORES_MOBILE[0];
    let indiceEtapa = -1;
    arvoreCompleta.forEach((l) => {
      if (l.tipo === 'grupo' && (l.nivel || 0) === nivelEtapaMobile) {
        indiceEtapa += 1;
        corAtual = ETAPA_CORES_MOBILE[indiceEtapa % ETAPA_CORES_MOBILE.length];
      }
      mapa[l.id] = corAtual;
    });
    return mapa;
  }, [arvoreCompleta, nivelEtapaMobile]);
  // No celular, ao entrar pela 1ª vez num mês, começa com as etapas de topo recolhidas
  // (resumidas em 1 linha) — igual ao "Recolher tudo", mas só no nível 0: abrir uma
  // etapa (alternarGrupo) já mostra a subárvore inteira dela, sem subníveis colapsados
  // por baixo. Roda 1x por mesRefKey (a ref evita repetir ao só re-renderizar).
  // Já começa marcado com o mês lembrado: o que a pessoa deixou recolhido/aberto não é sobrescrito na volta.
  const autoColapsouMobileRef = React.useRef(lembrado?.mesRefKey ?? null);
  React.useEffect(() => {
    // Com pavimento escolhido a árvore fica toda aberta (escolherPavimento) — não recolhe de novo.
    if (mobileView && pavimento === 'Todos' && nivel0Ids.length > 0 && autoColapsouMobileRef.current !== mesRefKey) {
      setCollapsed(new Set(nivel0Ids));
      autoColapsouMobileRef.current = mesRefKey;
    }
  }, [mobileView, pavimento, mesRefKey, nivel0Ids]);

  // Ao escolher um pavimento, tudo vem expandido: a árvore só mostra os pais das tarefas que
  // casam com o filtro, então abrir tudo mostra exatamente o que interessa. O estado de
  // expansão de antes fica guardado e volta ao escolher "Todos".
  const antesDoPavimentoRef = React.useRef(lembrado?.antesDoPavimento ?? null); // { collapsed, nivel }
  const escolherPavimento = (p) => {
    if (p === 'Todos') {
      const antes = antesDoPavimentoRef.current;
      if (antes) { setCollapsed(antes.collapsed); setNivelEstrutura(antes.nivel); }
      antesDoPavimentoRef.current = null;
    } else {
      if (pavimento === 'Todos') antesDoPavimentoRef.current = { collapsed, nivel: nivelEstrutura };
      setCollapsed(new Set());
      setNivelEstrutura('0'); // select Estrutura mostra "Expandir tudo"
    }
    setPavimento(p);
  };
  // Trocar de mês descarta o filtro (o pavimento pode nem existir no mês novo) e o estado guardado.
  // Só quando o mês ou a obra mudam DE VERDADE: o efeito também roda na montagem, e ao voltar de outra aba
  // isso apagaria o que acabou de ser recuperado da memória. Trocar de OBRA com a tela aberta zera também
  // busca e estrutura (tudo é da obra anterior), para a memória não carregar isso para a obra nova.
  const contextoAnteriorRef = React.useRef({ obraId, mesRefKey });
  React.useEffect(() => {
    const anterior = contextoAnteriorRef.current;
    if (anterior.obraId === obraId && anterior.mesRefKey === mesRefKey) return;
    contextoAnteriorRef.current = { obraId, mesRefKey };
    setPavimento('Todos');
    setFiltrosColuna({});
    antesDoPavimentoRef.current = null;
    if (anterior.obraId !== obraId) {
      setBusca('');
      setCollapsed(new Set());
      setNivelEstrutura('');
    }
  }, [mesRefKey, obraId]);
  // Deixa na memória do CronogramaFull o que a pessoa está vendo, para a próxima montagem desta aba (ver
  // `lembrado`). É ref, não estado: digitar na busca não pode re-renderizar o CronogramaFull inteiro.
  React.useEffect(() => {
    gravarMemoriaMedicao(memoriaRef?.current, obraId, {
      mesRefKey, busca, pavimento, filtrosColuna, collapsed, nivelEstrutura, antesDoPavimento: antesDoPavimentoRef.current,
    });
  }, [memoriaRef, obraId, mesRefKey, busca, pavimento, filtrosColuna, collapsed, nivelEstrutura]);
  // gruposParaNivel recolhe grupos de nivel >= alvo-1, então o alvo útil vai até o
  // nível do grupo mais fundo + 1. Acima disso nada recolhe, e a opção seria inócua.
  const nivelMax = React.useMemo(
    () => arvoreCompleta.reduce((m, l) => (l.tipo === 'grupo' ? Math.max(m, l.nivel + 1) : m), 0),
    [arvoreCompleta]
  );
  // `totais` segue os filtros da tela e serve só ao rodapé/export da tabela. O que é do mês
  // inteiro (KPIs "Executado do mês/acumulado") usa `totaisCompletos`: filtrar por pavimento
  // ou busca não pode mudar o executado do mês (BUG-008).
  const totais = React.useMemo(() => computeTotaisMedicao(filtradas, valorTotalBase), [filtradas, valorTotalBase]);
  const totaisCompletos = React.useMemo(() => computeTotaisMedicao(itensTrabalho, valorTotalBase), [itensTrabalho, valorTotalBase]);
  const qtdForaDoMes = React.useMemo(() => filtradas.filter(i => i.foraDoMes).length, [filtradas]);
  const qtdVistas = React.useMemo(() => filtradas.filter(i => i.visto).length, [filtradas]);

  // Candidatas da tela "Incluir tarefa fora do mês": tudo que ainda não foi trazido.
  const candidatasForaDoMes = React.useMemo(() => {
    const todas = listarTarefasForaDoMes(etapas, mesRefKey, { monthlyDist, wbsMap, disciplinaInfo, valorVinculadoMap: weightOverride });
    return todas.filter(c => !idsManuais.has(c.id));
  }, [etapas, mesRefKey, monthlyDist, wbsMap, disciplinaInfo, weightOverride, idsManuais]);

  const resumo = React.useMemo(() => {
    if (!mesRefKey) return { valorObra: 0, metaProgramada: 0, previstoAcumulado: 0, executadoMesPct: 0, executadoAcumulado: 0 };
    return computeResumo({ monthlyTotals, mesRefKey, valorMedidoMes: totaisCompletos.valorAMedir });
  }, [monthlyTotals, mesRefKey, totaisCompletos.valorAMedir]);

  // "Previsto do mês" (KPI): só o previsto de verdade (valorTotalBase, exclui as manuais "fora
  // do mês" — mesma regra já usada pro peso/PESO% da tabela) como fração do valor total do
  // projeto (resumo.valorObra). Tarefa trazida manualmente não estava no previsto do mês, então
  // não pode inflar essa conta — ela só entra no realizado (Executado do mês/acumulado).
  //
  // Uma vez aberta a medição, esse previsto CONGELA (registro.perc_previsto, gravado na
  // abertura — ver abrirMedicao): reprogramar uma tarefa depois não pode fazer a meta
  // "perseguir" o que já foi executado. Sem registro (ainda não abriu) continua ao vivo,
  // como prévia. Registros abertos antes desse campo existir (perc_previsto null) também
  // caem no cálculo ao vivo — não tem o que congelar retroativamente.
  const previstoMesPctAoVivo = resumo.valorObra > 0 ? (valorTotalBase / resumo.valorObra) * 100 : 0;
  const previstoMesPct = registro?.perc_previsto != null ? registro.perc_previsto : previstoMesPctAoVivo;
  const previstoAcumuladoExibido = registro?.perc_previsto_acumulado != null ? registro.perc_previsto_acumulado : resumo.previstoAcumulado;

  // O que os cards mostram: o previsto do mês e o acumulado seguem o recorte da tela (pavimento, busca,
  // filtros de coluna), como o executado do mês já seguia — senão o executado de um pavimento era comparado
  // com o previsto da obra inteira. Só EXIBIÇÃO: o que é gravado e comparado (previstoMesPct,
  // previstoMesPctAoVivo, previstoDesatualizado) continua da obra inteira.
  const previstoRecorte = React.useMemo(() => previstoDoRecorte({
    previstoMes: previstoMesPct,
    previstoAcumulado: previstoAcumuladoExibido,
    valorPrevistoRecorte: totais.valorPrevisto,
    valorTotalBase,
  }), [previstoMesPct, previstoAcumuladoExibido, totais.valorPrevisto, valorTotalBase]);

  // O previsto congelado ficou diferente do que o cronograma indica hoje (valores ou datas mudaram
  // depois da abertura). Continua congelado até alguém pedir: só oferece o "Atualizar previsto".
  // Só medição aberta; sem valor da obra ou com a lista ainda carregando não há o que comparar
  // (o previsto do mês sai da lista de itens, então fica de fora enquanto ela estiver vazia).
  const previstoDesatualizado = React.useMemo(() => (
    carregando || !(resumo.valorObra > 0) ? null : previstoDefasado(registro, {
      percPrevisto: itensTrabalho.length ? previstoMesPctAoVivo : null,
      percPrevistoAcumulado: resumo.previstoAcumulado,
    })
  ), [carregando, registro, itensTrabalho.length, previstoMesPctAoVivo, resumo.valorObra, resumo.previstoAcumulado]);

  // "Executado do mês" (KPI) usa resumo.executadoMesPct — o que foi medido nesta tela em R$
  // como fração da OBRA INTEIRA, não do valor deste mês (totais.med, que só mostra "quanto do
  // que cabia neste mês já foi medido" e pode chegar a 100% mesmo o mês valendo pouco da obra).
  // Comparado contra o previsto do mês do mesmo recorte (mesma escala), não mais contra a constante 100.
  const gapExecutado = previstoRecorte.mes - resumo.executadoMesPct;
  const validacao = React.useMemo(() => validarFechamento(itensTrabalho), [itensTrabalho]);

  // Tarefas cujo % medido diverge do avanço ATUAL do cronograma — só essas entram no
  // botão "Enviar % medido para a Lista" (ignora busca/pavimento, igual a "Salvar
  // rascunho"/"Fechar medição": os filtros são só da tela, não da operação).
  const paresParaEnviar = React.useMemo(() => {
    const porId = new Map(etapas.map(e => [e.id, e]));
    return itensTrabalho
      .filter(i => Math.round(i.percMedido) !== (porId.get(i.id)?.avanco ?? 0))
      .map(i => ({ id: i.id, percMedido: Math.round(i.percMedido), descricao: i.descricao, wbs: i.wbs, foraDoMes: !!i.foraDoMes }));
  }, [itensTrabalho, etapas]);

  const confirmarEnvioAvanco = () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    onEnviarAvanco(paresParaEnviar);
    // Reflete na hora nesta tela: onEnviarAvanco muda o avanço lá no cronograma (prop `etapas`),
    // mas itensTrabalho é estado local (só recarrega ao trocar de mês/obra, de propósito, pra não
    // perder edição em andamento) — sem isso, "% executado" só atualizava depois de sair e voltar
    // à aba.
    const porId = new Map(paresParaEnviar.map(p => [p.id, p.percMedido]));
    setItensTrabalho(prev => prev.map(l => (porId.has(l.id) ? { ...l, percExecutado: porId.get(l.id) } : l)));
    setModalEnviarAberto(false);
    toast(`${paresParaEnviar.length} tarefa(s) atualizada(s) na Lista`, { tone: 'success', icon: 'check' });
  };

  // Autosave debounced: cada tecla atualiza a tela na hora, e 800ms depois de parar de
  // digitar salva sozinho — sem exigir um botão "Salvar rascunho" separado. Mesmo padrão de
  // debounce do commit() do cronograma (Cronograma.jsx).
  const saveTimerRef = React.useRef(null);
  // Mudanças de campo (% medido, visto, observação) vão primeiro pra fila do aparelho e de
  // lá pro banco (medicaoSync), com ou sem internet: só o campo mudado, aplicado por cima
  // do que está no banco na hora. Antes o rascunho inteiro era regravado e uma gravação
  // podia apagar a anterior (tocar "visto" logo depois de digitar um %).
  // Se o aparelho não deixa guardar (IndexedDB bloqueado) e há internet: grava direto,
  // como era antes, com o mesmo atraso de 800ms do autosave.
  const registrarEdicoes = (mudancas, proximos) => {
    if (!registro || String(registro.obra_id) !== String(obraId) || registro.mes_referencia !== mesRefKey) return;
    const reg = registro;
    const anterior = ultimaGravacaoRef.current || Promise.resolve();
    ultimaGravacaoRef.current = anterior.catch(() => {}).then(() => medicaoSync.registrarEdicoes({ obraId, mes: mesRefKey, registro: reg, mudancas }));
    ultimaGravacaoRef.current.catch((err) => {
      logger.error('falha ao guardar edição da medição no aparelho', { module: 'medicaoMensal', action: 'registrarEdicoes', err });
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        toast('Não foi possível guardar a alteração neste aparelho.', { tone: 'danger' });
        return;
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => persistirRascunho(proximos, { silencioso: true }), 800);
    });
  };
  const alterarMedido = (id, bruto) => {
    if (bloqueado) return;
    const valor = parsePercInput(bruto);
    // Digitar um % (inclusive 0) já conta como "visto": 0 digitado nunca fica igual a não conferido.
    const proximos = itensTrabalho.map(l => (l.id === id ? { ...l, percMedido: valor, visto: true } : l));
    setItensTrabalho(proximos);
    registrarEdicoes([{ id, campos: { percMedido: valor, visto: true } }], proximos);
  };

  // Observação por tarefa (mobile) — ver notasAbertas/notaDrafts acima.
  const abrirNota = (l) => {
    setNotaDrafts(prev => ({ ...prev, [l.id]: l.observacao || '' }));
    setNotasAbertas(prev => new Set(prev).add(l.id));
  };
  const fecharNota = (id) => {
    setNotasAbertas(prev => { const next = new Set(prev); next.delete(id); return next; });
  };
  const salvarNota = (id) => {
    if (bloqueado) return;
    const texto = (notaDrafts[id] || '').trim();
    const proximos = itensTrabalho.map(l => (l.id === id ? { ...l, observacao: texto } : l));
    setItensTrabalho(proximos);
    const linha = itensTrabalho.find(l => l.id === id);
    registrarEdicoes([{ id, campos: { observacao: texto }, percMedidoTela: linha?.percMedido }], proximos);
    fecharNota(id);
  };

  // "Visto": marca que a tarefa foi conferida mesmo com 0% medido. Só visual — não entra em
  // nenhum cálculo nem no fechamento. Fica em medicoes_mensais.itens[].visto, igual à observação.
  const alternarVisto = (id) => {
    if (bloqueado) return;
    const linha = itensTrabalho.find(l => l.id === id);
    const proximos = itensTrabalho.map(l => (l.id === id ? { ...l, visto: !l.visto } : l));
    setItensTrabalho(proximos);
    registrarEdicoes([{ id, campos: { visto: !linha?.visto }, percMedidoTela: linha?.percMedido }], proximos);
  };

  const alternarGrupo = (id) => {
    setNivelEstrutura(''); // o select deixa de valer: a árvore não está mais uniforme num nível só
    setCollapsed(prev => {
      const estaFechado = prev.has(id);
      const next = new Set(prev);
      // Accordion só entre etapas de nível 0 (topo) e só no modo foco mobile: abrir uma
      // fecha as demais que estavam abertas, sem mexer no colapso interno de subníveis
      // (que continuam com toggle independente). Fora do modo foco mantém multi-abertura.
      // Com pavimento escolhido nada disso vale: a árvore já é só o que casa com o filtro,
      // e abrir um grupo não pode recolher os irmãos nem os subgrupos de volta.
      const filtrandoPav = pavimento !== 'Todos';
      if (mobileView && !filtrandoPav && estaFechado && nivel0Ids.includes(id)) {
        nivel0Ids.forEach(gid => next.add(gid));
      }
      if (estaFechado) {
        next.delete(id);
        // Ao abrir um grupo, os subgrupos logo abaixo dele sempre voltam recolhidos —
        // sem isso, abrir uma etapa já revelava a subárvore inteira de uma vez (nenhum
        // subnível tinha sido tocado ainda, então não estava em `collapsed`). Mesma
        // varredura depth-first de contagemPorGrupo/corPorLinha.
        const idx = filtrandoPav ? -1 : arvoreCompleta.findIndex(l => l.id === id);
        if (idx !== -1) {
          const nivelAtual = arvoreCompleta[idx].nivel || 0;
          for (let i = idx + 1; i < arvoreCompleta.length; i++) {
            const cur = arvoreCompleta[i];
            if (cur.tipo === 'grupo' && (cur.nivel || 0) <= nivelAtual) break;
            if (cur.tipo === 'grupo') next.add(cur.id);
          }
        }
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Mesma semântica de applyOutlineLevel do Cronograma (0 = expandir tudo), mas o
  // resultado é o Set local desta tela, sem gravar no cronograma.
  const aplicarNivel = (nivel) => {
    setCollapsed(gruposParaNivel(arvoreCompleta, nivel));
    setNivelEstrutura(String(nivel));
  };

  // Grava a lista no rascunho. `itens` explícito porque a inclusão/remoção manual precisa
  // salvar a lista nova no mesmo tick, antes do state ter sido aplicado.
  //
  // UPDATE condicional por updated_at (BUG-020): grava só se o rascunho ainda é a versão que a
  // tela conhece. Antes era upsert sem condição e a lista de uma tela velha desfazia o que
  // outro aparelho tinha enviado pela fila. Em conflito a tela recarrega do banco e avisa; a
  // alteração (incluir/remover tarefa) precisa ser refeita sobre o que está lá.
  // As gravações entram numa fila (uma por vez): duas seguidas partiriam do mesmo updated_at e
  // a segunda acusaria conflito com a PRÓPRIA gravação.
  const filaListaRef = React.useRef(Promise.resolve());
  const persistirRascunho = React.useCallback((itens, { silencioso = false } = {}) => {
    const rodar = async () => {
      if (bloqueado) return;
      const reg = registroRef.current;
      if (!reg?.id || reg.status !== 'rascunho') {
        toast('Não foi possível salvar o rascunho. Recarregue a medição.', { tone: 'danger' });
        return;
      }
      const resp = await medicaoMensalService.salvarRascunhoCondicional({
        id: reg.id, itens: serializarItensRascunho(itens), updatedAtEsperado: reg.updated_at,
      });
      const resultado = resultadoGravacaoCondicional(resp);
      if (resultado === 'ok') {
        registroRef.current = resp.data; // já vale para a próxima da fila, antes do re-render
        setRegistro(resp.data);
        if (!silencioso) toast('Rascunho salvo', { tone: 'success', icon: 'check' });
        return;
      }
      if (resultado === 'conflito') {
        toast('A medição foi alterada por outro aparelho. Mostrei o que está no sistema: confira e refaça a alteração.', { tone: 'warning', icon: 'alert-triangle' });
        setRetryTick((t) => t + 1);
        return;
      }
      // Falha SEMPRE avisa, mesmo no autosave silencioso (que só suprime o toast de
      // SUCESSO) — ficar sempre calado numa falha real fazia o usuário achar que salvou
      // e o valor sumir ao recarregar a página.
      toast('Não foi possível salvar o rascunho. Tente novamente.', { tone: 'danger' });
    };
    const fila = filaListaRef.current.catch(() => {}).then(rodar);
    filaListaRef.current = fila;
    return fila;
  }, [bloqueado, toast]);

  // Ao reconectar: recarrega do banco quando a tela está em "Sem conexão" ou com a medição
  // do aparelho. O que foi preenchido sem internet não se perde: está na fila do aparelho,
  // é enviado por ela e reaplicado por cima na recarga (ver gerarMedicao).
  useRetryOnReconnect(() => {
    if (precisaRecarregarRef.current) setRetryTick((t) => t + 1);
  });

  // Abre a medição do mês: cria o registro no banco com os itens do cronograma. É o
  // "eu abro a medição para ela ser criada" — antes a linha nascia por efeito colateral
  // do primeiro salvamento, e um mês sem registro já vinha editável.
  const abrirMedicao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (readOnly || registro || erroCarga || foraDoPeriodo || anteriorNaoAprovada || anteriorSemReprogramacao) return;
    const { ok, pendentes } = validarAbertura(etapas, mesRefKey, wbsMap);
    if (!ok) { setPendenciasAbertura({ mesKey: mesRefKey, pendentes }); return; }
    setSalvando(true);
    const itens = montarDoCronograma(new Set());
    // Congela o previsto (mês e acumulado) neste exato momento — antes de qualquer
    // reprogramação futura, é isso que a meta deste mês vai continuar sendo. O previsto
    // do mês usa `itens` (acabou de montar, sempre atual), NÃO `valorTotalBase`/
    // `itensTrabalho` (estado da tela — podia ainda estar vazio/da tela anterior no
    // instante exato do clique, congelando 0 por engano).
    const valorTotalBaseFresco = itens.reduce((s, i) => s + (i.foraDoMes ? 0 : i.valor), 0);
    const previstoCongelado = {
      percPrevisto: resumo.valorObra > 0 ? (valorTotalBaseFresco / resumo.valorObra) * 100 : 0,
      percPrevistoAcumulado: resumo.previstoAcumulado,
    };
    // INSERT: se o mês já tem medição (outro aparelho abriu), NÃO sobrescreve (BUG-019/020).
    const { data, error, jaExiste } = await medicaoMensalService.abrir(obraId, mesRefKey, itens, previstoCongelado);
    setSalvando(false);
    if (jaExiste) {
      toast('Esta medição já foi aberta em outro aparelho. Mostrando o que está no sistema.', { tone: 'warning', icon: 'alert-triangle' });
      setRetryTick((t) => t + 1);
      return;
    }
    if (error || !data) { toast('Não foi possível abrir a medição (tabela de medição ainda não disponível).', { tone: 'danger' }); return; }
    registroRef.current = data;
    setRegistro(data);
    setItensTrabalho(itens);
    setIdsManuais(new Set());
    toast(`Medição de ${mesLabel(mesRefKey)} aberta`, { tone: 'success', icon: 'check' });
  };

  // Traz as tarefas escolhidas no ModalIncluirTarefa para a lista de trabalho, sem
  // perder o %medido já editado nas linhas que já estavam na tela. Salva na hora: a
  // seleção é a única coisa da tela que não pode ser reconstruída do cronograma, e sem
  // isso um F5 (ou trocar de aba, que desmonta o componente) perdia tudo.
  // Incluir/remover tarefa grava a lista inteira da tela (não é um campo): antes, tudo o que
  // está na fila do aparelho precisa já estar no banco e na tela (o envio remonta a tela),
  // senão a lista gravada passaria por cima do que a fila mesclou, ou decidiria um conflito
  // sem a pessoa escolher.
  const prepararGravacaoDaLista = async () => {
    const pend = await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null);
    if (pend?.status === 'revisar') {
      toast('Resolva o aviso das alterações guardadas neste aparelho antes de incluir ou remover tarefas.', { tone: 'warning', icon: 'alert-triangle' });
      return false;
    }
    if (pend && !(await medicaoSync.enviarAntesDeFechar(obraId, mesRefKey))) {
      toast('Ainda há alterações sendo enviadas. Aguarde e tente de novo.', { tone: 'warning', icon: 'alert-triangle' });
      return false;
    }
    return true;
  };
  const adicionarTarefasManuais = async (ids) => {
    if (bloqueado) return;
    if (somenteConsulta || semRede) { avisarSemInternet(); return; }
    setSalvando(true);
    try {
      if (!(await prepararGravacaoDaLista())) return;
      const nextIds = new Set(idsManuais);
      ids.forEach(id => nextIds.add(id));
      const base = buildItensMedicao(etapas, mesRefKey, {
        monthlyDist, wbsMap, disciplinaInfo, idsExtras: nextIds, valorVinculadoMap: weightOverride,
      });
      // Mantém % medido, observação e visto das linhas que já estavam (lidos agora: o envio
      // da fila pode ter remontado a tela durante o await). Antes só o % era mantido, e a
      // gravação da lista apagava do banco as observações e os vistos de todas as tarefas.
      const proximos = mergePercMedido(base, itensRef.current);
      setIdsManuais(nextIds);
      setItensTrabalho(proximos);
      setModalIncluirAberto(false);
      await persistirRascunho(proximos, { silencioso: true });
    } finally {
      setSalvando(false);
    }
  };

  // Desfaz a inclusão manual de uma tarefa fora do mês. Com % medido preenchido, o botão
  // continua clicável (só desabilitado quando a medição está bloqueada) pra poder avisar
  // o motivo por toast — um <button disabled> não dispara title/tooltip no toque (mobile
  // não tem hover), então o aviso silencioso não chegava a quem tentasse remover.
  const tentarRemoverTarefa = (l) => {
    if (bloqueado) return;
    if (somenteConsulta || semRede) { avisarSemInternet(); return; }
    if (l.percMedido > 0) {
      toast('Zere o % medido antes de remover esta tarefa.', { tone: 'danger', icon: 'alert-triangle' });
      return;
    }
    removerTarefaManual(l.id);
  };
  const removerTarefaManual = async (id) => {
    if (bloqueado) return;
    setSalvando(true);
    try {
      if (!(await prepararGravacaoDaLista())) return;
      const nextIds = new Set(idsManuais);
      nextIds.delete(id);
      const proximos = itensRef.current.filter(i => i.id !== id);
      setIdsManuais(nextIds);
      setItensTrabalho(proximos);
      await persistirRascunho(proximos, { silencioso: true });
    } finally {
      setSalvando(false);
    }
  };

  const confirmarFechamento = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    setSalvando(true);
    try { await fecharDeFato(); }
    catch (err) {
      logger.error('falha ao fechar medição', { module: 'medicaoMensal', action: 'fechar', err });
      toast('Não foi possível fechar a medição. Tente de novo.', { tone: 'danger' });
    } finally {
      setSalvando(false);
    }
  };
  const fecharDeFato = async () => {
    // O snapshot do fechamento sai da tela; o banco tem de estar com o mesmo conteúdo antes.
    if (!(await medicaoSync.enviarAntesDeFechar(obraId, mesRefKey))) {
      const pend = await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null);
      toast(pend?.status === 'revisar'
        ? 'Resolva o aviso das alterações guardadas neste aparelho antes de fechar.'
        : 'Ainda há alterações guardadas neste aparelho sendo enviadas. Aguarde e tente fechar de novo.',
        { tone: 'warning', icon: 'alert-triangle' });
      return;
    }
    // Outro aparelho pode ter gravado depois que esta tela carregou (a mesclagem preserva o
    // que ele preencheu): fechar com o snapshot desta tela apagaria isso. Se o banco mudou,
    // mostra o que está lá e pede pra conferir antes.
    const atualNoBanco = await medicaoMensalService.buscarPorMes(obraId, mesRefKey);
    if (atualNoBanco.error) { toast('Sem conexão com o servidor. Tente fechar de novo.', { tone: 'danger' }); return; }
    const regBanco = atualNoBanco.data;
    if (!regBanco || regBanco.status !== 'rascunho' || regBanco.updated_at !== registroRef.current?.updated_at) {
      aplicarRegistroRef.current?.(regBanco, await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null));
      setMostrarConfirmFechar(false);
      toast('A medição foi atualizada por outro aparelho. Confira os valores antes de fechar.', { tone: 'warning', icon: 'alert-triangle' });
      return;
    }
    // Carrega adiante o previsto já congelado na abertura — não recalcula aqui (senão o
    // fechamento reintroduziria o mesmo problema que a abertura resolveu). Só recai no
    // cálculo ao vivo se o mês foi aberto antes desses campos existirem.
    const previstoCongelado = {
      percPrevisto: registro?.perc_previsto != null ? registro.perc_previsto : previstoMesPctAoVivo,
      percPrevistoAcumulado: registro?.perc_previsto_acumulado != null ? registro.perc_previsto_acumulado : resumo.previstoAcumulado,
    };
    const snapshot = snapshotDeFechamento(itensTrabalho, previstoCongelado);
    const { data, error } = await medicaoMensalService.fechar(obraId, mesRefKey, snapshot, currentUser?.nome || currentUser?.email);
    // !data sem error acontece se o RLS filtrar a linha silenciosamente (0 linhas
    // afetadas) — sem essa checagem o toast de sucesso dispara mesmo sem ter fechado nada.
    if (error || !data) { toast('Não foi possível fechar a medição (tabela de medição ainda não disponível).', { tone: 'danger' }); return; }
    setRegistro(data);
    setMostrarConfirmFechar(false);
    toast('Medição fechada', { tone: 'success', icon: 'check' });
  };

  const reabrirMedicao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (existePosteriorFechada) return;
    setSalvando(true);
    const { data, error } = await medicaoMensalService.reabrir(obraId, mesRefKey);
    setSalvando(false);
    // !data sem error: a função reabrir_medicao_mensal não existe ainda (migration não
    // aplicada) ou não achou uma linha 'fechada' pra reabrir — nos dois casos não houve
    // mudança nenhuma, então não pode virar toast de sucesso.
    if (error || !data) { toast('Não foi possível reabrir a medição.', { tone: 'danger' }); return; }
    // Remonta do cronograma (era o snapshot da fechada), com o que está na fila por cima.
    aplicarRegistro(data, await medicaoSync.lerPendente(obraId, mesRefKey).catch(() => null));
    setMostrarConfirmReabrir(false);
    toast('Medição reaberta', { tone: 'success', icon: 'check' });
  };

  // Aprova a medição já fechada: antes de abrir o modal de confirmação, checa se o mês
  // SEGUINTE (não este) já pode ser aberto sem pendência — reaproveita validarAbertura
  // mirando mesSeguinte.key, exatamente a mesma checagem que abrirMedicao já faz pro
  // próprio mês. Sem mês seguinte (último mês do cronograma), nada a checar.
  const aprovarMedicao = () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (readOnly || !fechada || aprovada) return;
    // Trava de verdade, não só o banner: sem isso, "Aprovar" congelaria a defasagem junto
    // (aprovada é o estado MAIS definitivo, não devia nascer já desatualizada).
    if (defasagem.length) { setMostrarDefasagemAprovacao(true); return; }
    const mesSeguinte = mesIdxAtual >= 0 ? mesesCadeia[mesIdxAtual + 1] : null;
    if (mesSeguinte) {
      const { ok, pendentes } = validarAbertura(etapas, mesSeguinte.key, wbsMap);
      if (!ok) { setPendenciasAbertura({ mesKey: mesSeguinte.key, pendentes }); return; }
    }
    setMostrarConfirmAprovar(true);
  };
  const confirmarAprovacao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    setSalvando(true);
    const { data, error } = await medicaoMensalService.aprovar(obraId, mesRefKey, currentUser?.nome || currentUser?.email);
    setSalvando(false);
    if (error || !data) { toast('Não foi possível aprovar a medição (tabela de medição ainda não disponível).', { tone: 'danger' }); return; }
    setRegistro(data);
    setMostrarConfirmAprovar(false);
    toast('Medição aprovada', { tone: 'success', icon: 'check' });
  };

  // Desfaz a aprovação, mas só até 'fechada' — não pula direto pra rascunho (reabrirMedicao
  // é o passo seguinte, separado). Mesma guarda de ordem que excluirMedicao já usa: não dá
  // pra desaprovar com um mês posterior já criado (ele só existe porque este foi aprovado).
  const desaprovarMedicao = () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (readOnly || !aprovada) return;
    if (existePosteriorCriada) { toast(`Exclua ou desaprove primeiro a medição de ${mesLabel(proximaCriadaPosterior.key)}`, { tone: 'danger', icon: 'alert-triangle' }); return; }
    setMostrarConfirmDesaprovar(true);
  };
  const confirmarDesaprovacao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    setSalvando(true);
    const { data, error } = await medicaoMensalService.desaprovar(obraId, mesRefKey);
    setSalvando(false);
    if (error || !data) { toast('Não foi possível desaprovar a medição.', { tone: 'danger' }); return; }
    setRegistro(data);
    setMostrarConfirmDesaprovar(false);
    toast('Aprovação desfeita — medição voltou para fechada', { tone: 'success', icon: 'check' });
  };

  // Recongela os valores a partir do cronograma atual, sem sair de 'fechada'/'aprovada'
  // nem passar por Reabrir — é o botão "Atualizar valores" do aviso de defasagem.
  // idsExtras vem do PRÓPRIO snapshot antigo (itens foraDoMes), não de idsManuais (estado
  // da tela, que fica vazio numa medição fechada — ver gerarMedicao): senão as tarefas
  // incluídas manualmente desapareciam do recálculo. mergePercMedido preserva o % medido
  // já digitado; só o que vem do cronograma (datas/duração/valor/%executado) é atualizado.
  const atualizarValores = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (!registro) return;
    setSalvando(true);
    const idsExtras = new Set((registro.itens || []).filter(i => i.foraDoMes).map(i => i.id));
    const itensFrescos = mergePercMedido(
      buildItensMedicao(etapas, mesRefKey, { monthlyDist, wbsMap, disciplinaInfo, idsExtras, valorVinculadoMap: weightOverride }),
      registro.itens
    );
    const valorTotalBaseFresco = itensFrescos.reduce((s, i) => s + (i.foraDoMes ? 0 : i.valor), 0);
    const totaisFrescos = computeTotaisMedicao(itensFrescos, valorTotalBaseFresco);
    const previstoCongelado = {
      percPrevisto: registro.perc_previsto != null ? registro.perc_previsto : (resumo.valorObra > 0 ? (valorTotalBaseFresco / resumo.valorObra) * 100 : 0),
      percPrevistoAcumulado: registro.perc_previsto_acumulado != null ? registro.perc_previsto_acumulado : resumo.previstoAcumulado,
    };
    const snapshot = buildSnapshotFechamento(itensFrescos, totaisFrescos, previstoCongelado);
    const { data, error } = await medicaoMensalService.atualizarSnapshot(obraId, mesRefKey, snapshot);
    setSalvando(false);
    if (error || !data) { toast('Não foi possível atualizar os valores (tabela de medição ainda não disponível).', { tone: 'danger' }); return; }
    setRegistro(data);
    // itensTrabalho é o que a tabela renderiza de fato — só é resincronizado do registro
    // dentro de gerarMedicao (ao montar/trocar de obra/mês), não sozinho quando `registro`
    // muda por outro caminho. `itensFrescos` já é exatamente o que acabou de ser congelado
    // em `data.itens`, então usa ele direto em vez de rehidratar de novo.
    setItensTrabalho(itensFrescos);
    toast('Valores atualizados a partir do cronograma', { tone: 'success', icon: 'check' });
  };

  // Botão "Atualizar previsto" (medição aberta): regrava o previsto do mês e o acumulado com o
  // que o cronograma indica agora, sem gerar medição nova. Mexe SÓ nessas duas colunas (ver
  // atualizarPrevistoRascunho): % medido, itens e status ficam como estão. Recalcula a partir de
  // `montarDoCronograma` e não de itensTrabalho, pelo mesmo motivo da abertura (o estado da tela
  // pode estar defasado no instante do clique).
  const atualizarPrevisto = async () => {
    if (somenteConsulta || semRede) { avisarSemInternet(); return; }
    if (bloqueado) return;
    setSalvando(true);
    const itens = montarDoCronograma(new Set());
    const valorTotalBaseFresco = itens.reduce((s, i) => s + (i.foraDoMes ? 0 : i.valor), 0);
    const { data, error } = await medicaoMensalService.atualizarPrevistoRascunho(obraId, mesRefKey, {
      percPrevisto: resumo.valorObra > 0 ? (valorTotalBaseFresco / resumo.valorObra) * 100 : 0,
      percPrevistoAcumulado: resumo.previstoAcumulado,
    });
    setSalvando(false);
    if (error) { toast('Não foi possível atualizar o previsto. Tente novamente.', { tone: 'danger' }); return; }
    if (!data) { toast('Não foi possível atualizar: a medição já foi fechada ou você não tem permissão para editá-la.', { tone: 'warning' }); return; }
    setRegistro(r => (r ? { ...r, perc_previsto: data.perc_previsto, perc_previsto_acumulado: data.perc_previsto_acumulado } : r));
    toast('Previsto atualizado a partir do cronograma', { tone: 'success', icon: 'check' });
  };
  // O botão "Atualizar previsto" só ABRE a confirmação; quem grava é o botão do modal.
  const linhasPrevisto = React.useMemo(() => linhasPrevistoDefasado(previstoDesatualizado), [previstoDesatualizado]);
  const confirmarAtualizarPrevisto = async () => {
    await atualizarPrevisto();
    setMostrarConfirmPrevisto(false);
  };
  // Se o previsto deixou de divergir com o modal aberto (o cronograma voltou ao que era, ou a medição foi
  // atualizada por outro caminho), fecha: sem isso o estado ficaria ligado e o modal reapareceria sozinho na
  // próxima divergência.
  React.useEffect(() => {
    if (mostrarConfirmPrevisto && linhasPrevisto.length === 0) setMostrarConfirmPrevisto(false);
  }, [mostrarConfirmPrevisto, linhasPrevisto]);

  // Anotações da medição: texto livre do mês, além da observação de cada tarefa. `bloqueado` cobre
  // medição fechada/aprovada, somente-leitura e ainda carregando: nesses casos a janela abre só para
  // ler. Não leva os itens nem mexe no updated_at (ver salvarAnotacoes no service).
  const anotacaoAtual = registro?.anotacoes || '';
  // Só leitura na janela: sem medição aberta, fechada/aprovada ou sem permissão. (`bloqueado` também
  // inclui "salvando outra coisa", que não pode piscar o botão e o campo.)
  const anotacaoSoLeitura = readOnly || fechada || !registro;
  const abrirAnotacao = () => { setAnotacaoDraft(anotacaoAtual); setAnotacaoAberta(true); };
  // O texto da anotação guarda negrito e cor em marcas (ver lerAnotacao): o limite e a dica do botão usam
  // só o que se vê.
  const anotacaoAtualPura = textoPuroDaAnotacao(anotacaoAtual);
  const anotacaoCaracteres = anotacaoAberta ? textoPuroDaAnotacao(anotacaoDraft).length : 0;
  const anotacaoPassouLimite = anotacaoCaracteres > LIMITE_ANOTACAO;
  const salvarAnotacao = async () => {
    if (bloqueado || salvandoAnotacao) return;
    if (somenteConsulta || semRede) { avisarSemInternet(); return; }
    if (anotacaoPassouLimite) { toast(`A anotação passou de ${LIMITE_ANOTACAO} caracteres. Encurte o texto para salvar.`, { tone: 'warning' }); return; }
    const texto = normalizarAnotacao(anotacaoDraft);
    if (texto === normalizarAnotacao(anotacaoAtual)) { setAnotacaoAberta(false); return; } // nada mudou
    setSalvandoAnotacao(true);
    const { data, error, pendenteTI } = await medicaoMensalService.salvarAnotacoes(obraId, mesRefKey, texto);
    setSalvandoAnotacao(false);
    if (pendenteTI) { toast('Anotações ainda não foram liberadas no banco: aguardando o TI aplicar a atualização.', { tone: 'warning' }); return; }
    if (error) { toast('Não foi possível salvar a anotação. Tente novamente.', { tone: 'danger' }); return; }
    if (!data) { toast('Não foi possível salvar: a medição já foi fechada ou você não tem permissão para editá-la.', { tone: 'warning' }); return; }
    setRegistro(r => (r ? { ...r, anotacoes: data.anotacoes } : r));
    setAnotacaoAberta(false);
    toast('Anotação salva', { tone: 'success', icon: 'check' });
  };

  // Zera o % medido de todos os itens da medição (mantém a lista de itens/manuais como
  // está) — pra recomeçar o preenchimento do zero sem precisar reabrir/apagar a medição.
  const limparMedicao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    setSalvando(true);
    const proximos = itensTrabalho.map(l => ({ ...l, percMedido: 0, visto: false }));
    setItensTrabalho(proximos);
    registrarEdicoes(itensTrabalho.map(l => ({ id: l.id, campos: { percMedido: 0, visto: false } })), proximos);
    setSalvando(false);
    setMostrarConfirmLimpar(false);
    toast('Medição limpa', { tone: 'success', icon: 'check' });
  };

  // Apaga o boletim inteiro — ao contrário de limparMedicao, não deixa nada para trás: volta
  // ao estado "sem medição aberta" pro mês, como se "Abrir medição" nunca tivesse rodado.
  const excluirMedicao = async () => {
    if (somenteConsulta) { avisarSemInternet(); return; }
    if (existePosteriorCriada || temPercMedidoPreenchido) return;
    setSalvando(true);
    // Condicional: só apaga se a medição ainda é o rascunho que a tela mostra. Uma tela antiga
    // que mostra 0% apagava medição que outro aparelho já tinha preenchido (BUG-020).
    const { data, error } = await medicaoMensalService.excluir(obraId, mesRefKey, { updatedAtEsperado: registroRef.current?.updated_at });
    setSalvando(false);
    if (!error && (!data || data.length === 0)) {
      toast('A medição foi alterada por outro aparelho e não foi excluída. Mostrei o que está no sistema.', { tone: 'warning', icon: 'alert-triangle' });
      setMostrarConfirmExcluir(false);
      setRetryTick((t) => t + 1);
      return;
    }
    if (error) { toast('Não foi possível excluir a medição.', { tone: 'danger' }); return; }
    setRegistro(null);
    setItensTrabalho([]);
    setIdsManuais(new Set());
    if (hideChrome) offlineCache.gravar('medicao', `${obraId}|${mesRefKey}`, { registro: null });
    medicaoSync.lerPendente(obraId, mesRefKey).then(medicaoSync.descartar).catch(() => {});
    setMostrarConfirmExcluir(false);
    toast(`Medição de ${mesLabel(mesRefKey)} excluída`, { tone: 'success', icon: 'check' });
  };

  // ── Exportação ────────────────────────────────────────────────────────────
  // Valor de UMA coluna pra uma linha da árvore — extraído em função própria (era código
  // "na mão" dentro de linhasExport) pra poder montar só as colunas marcadas no popover
  // "Colunas" do Exportar, em vez de sempre as 11.
  const medicaoColVal = (l, colId) => {
    const grupo = l.tipo === 'grupo';
    switch (colId) {
      case 'servico':     return String(numeroServico(l) ?? '');
      case 'descricao':   return '  '.repeat(l.nivel || 0) + l.descricao + (l.foraDoMes ? ' (fora do mês)' : '');
      case 'pavimento':   return grupo ? '' : nomePavimento(l.pavimento);
      case 'inicio':      return offsetToDate(l.inicioOff);
      case 'termino':     return offsetToDate(l.terminoOff - 1); // terminoOff é exclusivo; -1 pra exibir/exportar
      case 'dur':         return l.duracaoDias;
      case 'peso':        return (l.peso ?? ((l.foraDoMes || !valorTotalBase) ? 0 : (l.valor / valorTotalBase) * 100)) / 100;
      case 'executado':   return grupo ? null : l.percExecutado / 100;
      case 'medido':      return (grupo ? l.med : l.percMedido) / 100;
      case 'valorAMedir': return l.valor;
      case 'valorMedido': return grupo ? (l.valor * l.med) / 100 : (l.valor * l.percMedido) / 100;
      default:            return '';
    }
  };
  // Valor de uma coluna na linha TOTAL GERAL. Nomes de campo de `totais` invertidos entre
  // si de propósito (valorAMedir carrega o total MEDIDO, valor carrega o total A MEDIR) —
  // confirmado contra o <tfoot> da tabela em tela, mantido igual aqui, não é bug.
  const medicaoTotalVal = (colId) => {
    switch (colId) {
      case 'peso':        return totais.peso;
      case 'executado':   return totais.exec;
      case 'medido':      return totais.med;
      case 'valorAMedir': return totais.valor;
      case 'valorMedido': return totais.valorAMedir;
      default:            return null; // sem total nessa coluna
    }
  };

  // Linhas da árvore no formato de planilha/PDF: mesma ordem e hierarquia da tela, com a
  // indentação por nível que o projeto já usa nos outros exports. Só as colunas marcadas
  // em exportColsVisiveis entram — ordem sempre a de MEDICAO_COL_IDS.
  const linhasExport = () => linhas.map(l => ({
    grupo: l.tipo === 'grupo',
    cells: exportColsVisiveis.map(id => medicaoColVal(l, id)),
  }));

  const CABECALHOS = exportColsVisiveis.map(id => MEDICAO_EXPORT_LABELS[id]);

  const exportarExcel = async () => {
    setExportando(true);
    try {
      const mod  = await import('xlsx-js-style');
      const XLSX = mod.utils ? mod : mod.default; // interop: xlsx-js-style não expõe named exports estáticos como o `xlsx`
      // Anotação da medição (só se a pessoa marcou no menu Exportar e há texto): uma linha mesclada
      // abaixo de "Gerado em", o que empurra o cabeçalho da tabela uma linha para baixo.
      const anotacao    = exportarAnotacao ? normalizarAnotacao(anotacaoAtual) : '';
      const anotacaoParas = anotacao ? lerAnotacao(anotacao) : [];
      const anotacaoTexto = textoPuroDaAnotacao(anotacao);
      // Anotação com negrito ou cor: a célula leva um marcador e, depois de gerar o arquivo, o texto formatado
      // entra no .xlsx (a biblioteca só estiliza a célula inteira). Sem formato, segue como texto simples.
      const MARCADOR_NOTA = '@@ANOTACAO_FORMATADA@@';
      const anotacaoRica  = anotacaoTemFormato(anotacaoParas);
      const HEADER_ROW  = anotacao ? 4 : 3;
      const linhas2     = linhasExport();
      const idxValorAMedir = exportColsVisiveis.indexOf('valorAMedir');
      const idxValorMedido = exportColsVisiveis.indexOf('valorMedido');
      const idxMedido      = exportColsVisiveis.indexOf('medido');
      // Mapa de grupo → filhos diretos (calculado antes de corpo para injetar fórmulas inline)
      const childrenOf = new Map();
      linhas.forEach((l, i) => {
        if (l.tipo !== 'grupo') return;
        const N = l.nivel || 0;
        const ch = [];
        for (let j = i + 1; j < linhas.length; j++) {
          const nj = linhas[j].nivel || 0;
          if (nj === N + 1) ch.push(j);
          else if (nj <= N) break;
        }
        childrenOf.set(i, ch);
      });
      const groupRowIdx = [];
      linhas2.forEach((l, i) => { if (l.grupo) groupRowIdx.push(HEADER_ROW + 1 + i); });
      // linhasExport() devolve objetos Date crus nas colunas inicio/termino porque o export
      // em PDF usa esses mesmos Date via toLocaleDateString — só aqui, pro Excel, convertemos
      // pro serial do Excel (ver dateToExcelSerial: entregar o Date object direto pro
      // xlsx-js-style jogava a data 1 dia pra trás em fuso negativo, ex. Brasil).
      const corpo = linhas2.map((l, i) => {
        const ch = l.grupo ? (childrenOf.get(i) || []) : [];
        const excelRow = HEADER_ROW + 2 + i;
        return l.cells.map((v, ci) => {
          const id = exportColsVisiveis[ci];
          const val = (id === 'inicio' || id === 'termino') && v instanceof Date ? dateToExcelSerial(v) : v;
          if (l.grupo && ch.length > 0 && (ci === idxValorAMedir || ci === idxValorMedido)) {
            const col = XLSX.utils.encode_col(ci);
            const partes = ch.map(cj => `${col}${HEADER_ROW + 2 + cj}`);
            return { t: 'n', f: partes.length === 1 ? partes[0] : `SUM(${partes.join(',')})`, v: typeof val === 'number' ? val : 0 };
          }
          if (!l.grupo && ci === idxValorMedido && idxValorAMedir >= 0 && idxMedido >= 0) {
            const colA = XLSX.utils.encode_col(idxValorAMedir);
            const colM = XLSX.utils.encode_col(idxMedido);
            return { t: 'n', f: `${colA}${excelRow}*${colM}${excelRow}`, v: typeof val === 'number' ? val : 0 };
          }
          return val;
        });
      });
      const totalRowIdx = HEADER_ROW + 1 + corpo.length;
      // Rótulo na 1ª coluna visível; nas outras, total (se a coluna tem total), null pra
      // data (célula formatada como DD/MM/YYYY não gosta de string vazia) ou '' pro resto.
      const totalRow = exportColsVisiveis.map((id, i) => {
        if (i === 0) return `TOTAL GERAL · ${totais.qtd} atividades`;
        if (MEDICAO_TOTAL_COLS.has(id)) {
          const v = medicaoTotalVal(id);
          return (id === 'valorAMedir' || id === 'valorMedido') ? v : v / 100;
        }
        return (id === 'inicio' || id === 'termino') ? null : '';
      });
      const rows = [
        [`Medição Mensal · ${obraNome} · ${mesLabel(mesRefKey)}`],
        [`Gerado em ${new Date().toLocaleDateString('pt-BR')}`],
        ...(anotacao ? [[anotacaoRica ? MARCADOR_NOTA : `Anotações: ${anotacaoTexto}`]] : []),
        [],
        CABECALHOS,
        ...corpo,
        totalRow,
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows, { dateNF: 'DD/MM/YYYY' });
      const rng = XLSX.utils.decode_range(ws['!ref']);
      // Números crus na célula + formato via .z (nunca string de moeda), padrão do projeto.
      const formatosPorIdx = exportColsVisiveis.map((id, i) => [i, MEDICAO_EXCEL_FORMATO[id]]).filter(([, z]) => z);
      for (let R = HEADER_ROW + 1; R <= rng.e.r; R++) {
        formatosPorIdx.forEach(([C, z]) => {
          const addr = XLSX.utils.encode_cell({ r: R, c: C });
          if (ws[addr]) ws[addr].z = z;
        });
      }
      ws['!cols'] = exportColsVisiveis.map(id => ({ wch: MEDICAO_EXCEL_WCH[id] }));
      ws['!freeze'] = { xSplit: 2, ySplit: HEADER_ROW + 1 };
      ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: CABECALHOS.length - 1 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: CABECALHOS.length - 1 } },
      ];
      ws['A1'].s = { ...XLSX_TITLE_STYLE };
      ws['A2'].s = { ...XLSX_SUBTITLE_STYLE };
      if (anotacao) {
        // O Excel não ajusta a altura de célula mesclada: estima pelas linhas que o texto ocupa na
        // largura somada das colunas visíveis (cada quebra digitada conta como uma linha).
        ws['!merges'].push({ s: { r: 2, c: 0 }, e: { r: 2, c: CABECALHOS.length - 1 } });
        ws['A3'].s = { font: { sz: 10 }, alignment: { wrapText: true, vertical: 'top', horizontal: 'left' } };
        const larguraTotal = exportColsVisiveis.reduce((s, id) => s + (MEDICAO_EXCEL_WCH[id] || 10), 0);
        const nLinhas = linhasDaAnotacao(`Anotações: ${anotacaoTexto}`, Math.max(40, larguraTotal)).length;
        ws['!rows'] = [];
        ws['!rows'][2] = { hpt: Math.max(15, nLinhas * 13.5) };
      }
      aplicarEstiloLinha(XLSX, ws, HEADER_ROW, CABECALHOS.length, XLSX_HEADER_STYLE);
      groupRowIdx.forEach(r => aplicarEstiloLinha(XLSX, ws, r, CABECALHOS.length, XLSX_GROUP_ROW_STYLE));
      aplicarEstiloLinha(XLSX, ws, totalRowIdx, CABECALHOS.length, XLSX_TOTAL_ROW_STYLE);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Medição');
      const nomeArquivo = `medicao-mensal-${mesRefKey || 'mes'}.xlsx`;
      let gravado = false;
      if (anotacaoRica) {
        try {
          const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array', bookSST: true });
          const fflate = await import('fflate');
          const novo = aplicarTextoRicoNoXlsx(bytes, MARCADOR_NOTA, siRicoDoExcel(anotacaoParas, 'Anotações: '), fflate);
          const url = URL.createObjectURL(new Blob([novo], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
          const a = document.createElement('a');
          a.href = url; a.download = nomeArquivo;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          gravado = true;
        } catch { /* não deu para formatar a anotação: sai como texto simples logo abaixo */ }
      }
      if (!gravado) {
        if (anotacaoRica) ws.A3.v = `Anotações: ${anotacaoTexto}`; // trocou o marcador pelo texto sem formato
        XLSX.writeFile(wb, nomeArquivo);
      }
    } catch {
      toast('Erro ao exportar para Excel', { tone: 'danger' });
    } finally {
      setExportando(false);
    }
  };

  const exportarPDF = async () => {
    setExportando(true);
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: pdfFormat });
      const BRAND = [28, 69, 132]; // #1C4584 (identidade Soter)
      const W = doc.internal.pageSize.getWidth();
      const H = doc.internal.pageSize.getHeight();
      doc.setFontSize(13); doc.text(`Medição Mensal · ${obraNome} · ${mesLabel(mesRefKey)}`, 14, 14);
      doc.setFontSize(8); doc.setTextColor(130);
      doc.text(`Gerado em ${new Date().toLocaleDateString('pt-BR')}`, 14, 20);
      doc.setTextColor(0);

      // Anotação da medição (só se marcada no menu Exportar e com texto): vai no FIM do documento, depois da
      // tabela e do total geral (ver abaixo do autoTable), e não mais no topo.
      const anotacao = exportarAnotacao ? normalizarAnotacao(anotacaoAtual) : '';

      const dados = linhasExport();
      const fmtD = (d) => (d ? d.toLocaleDateString('pt-BR') : '');
      const fmtP = (v) => (v == null ? '' : `${formatNum(v * 100, 2)}%`);
      // % MEDIDO em branco quando zero — célula "sem nada preenchido" fica mais clara que
      // "0,00%" numa medição ainda por fazer.
      const fmtPMedido = (v) => (!v ? '' : fmtP(v));
      const fmtCell = (colId, v) => {
        if (colId === 'inicio' || colId === 'termino') return fmtD(v);
        if (colId === 'peso' || colId === 'executado') return fmtP(v);
        if (colId === 'medido') return fmtPMedido(v);
        if (colId === 'valorAMedir' || colId === 'valorMedido') return formatBRL(v);
        return v; // servico/descricao/pavimento/dur — texto/número cru
      };
      const columnStyles = Object.fromEntries(
        exportColsVisiveis
          .map((id, i) => [i, MEDICAO_PDF_ALIGN[id]])
          .filter(([, align]) => align)
          .map(([i, align]) => [i, { halign: align }])
      );
      // Rótulo ocupa as colunas antes da 1ª que tem total (colSpan); dali em diante, um
      // total por coluna visível — % em branco só pra "medido" zerado (mesma regra do
      // corpo, fmtPMedido), o resto sempre formatado.
      const primeiroTotalIdx = exportColsVisiveis.findIndex(id => MEDICAO_TOTAL_COLS.has(id));
      const colSpanLabel = Math.max(primeiroTotalIdx === -1 ? exportColsVisiveis.length : primeiroTotalIdx, 1);
      const footFmt = (id) => {
        const v = medicaoTotalVal(id);
        if (id === 'valorAMedir' || id === 'valorMedido') return formatBRL(v);
        if (id === 'medido') return v ? fmtPct100(v) : '';
        return fmtPct100(v);
      };
      autoTable(doc, {
        startY: 25,
        head: [CABECALHOS],
        body: dados.map(l => exportColsVisiveis.map((id, i) => fmtCell(id, l.cells[i]))),
        foot: [[
          { content: `TOTAL GERAL · ${totais.qtd} atividades`, colSpan: colSpanLabel, styles: { halign: 'left' } },
          ...exportColsVisiveis.slice(colSpanLabel).map(footFmt),
        ]],
        theme: 'grid',
        headStyles: { fillColor: BRAND, textColor: 255, fontSize: 7, fontStyle: 'bold', halign: 'center' },
        bodyStyles: { fontSize: 7, textColor: 40 },
        footStyles: { fillColor: [225, 232, 242], textColor: 20, fontStyle: 'bold', fontSize: 7, halign: 'right' },
        alternateRowStyles: { fillColor: [248, 249, 250] },
        columnStyles,
        margin: { top: 25, right: 14, bottom: 14, left: 14 },
        didParseCell: (data) => {
          if (data.section === 'body' && dados[data.row.index]?.grupo) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [232, 240, 252];
            data.cell.styles.textColor = 20;
          }
          if (data.section === 'foot' && data.column.index === 0) data.cell.styles.halign = 'left';
        },
        didDrawPage: ({ pageNumber }) => {
          doc.setFontSize(8); doc.setTextColor(150);
          doc.text(`Página ${pageNumber}`, W - 20, H - 6);
          doc.setTextColor(0);
        },
      });
      // Anotação no fim: começa logo abaixo da tabela e segue para uma página nova quando não cabe. As páginas
      // novas levam o número da página como as da tabela (didDrawPage só roda nas páginas do autoTable).
      if (anotacao) {
        const passo = 8 * 1.25 * 0.3528; // fonte 8 pt com entrelinha 1,25, em mm
        const limiteY = H - 14; // mesma margem de baixo da tabela
        const novaPagina = () => {
          doc.addPage();
          doc.setFontSize(8); doc.setTextColor(150);
          doc.text(`Página ${doc.internal.getNumberOfPages()}`, W - 20, H - 6);
          doc.setTextColor(0);
          return 20;
        };
        doc.setFontSize(8);
        // Texto por trechos (negrito e cor de cada pedaço): a quebra mede cada palavra com a fonte que ela vai usar
        // (negrito é mais largo).
        const medirNota = (t, negrito) => { doc.setFont('helvetica', negrito ? 'bold' : 'normal'); return doc.getTextWidth(t); };
        const linhasNota = quebrarRunsEmLinhas(lerAnotacao(anotacao), W - 28, medirNota);
        let y = (doc.lastAutoTable?.finalY ?? 25) + 8;
        // O título não fica sozinho no pé da página: precisa caber com as duas primeiras linhas do texto.
        if (y + 4 + passo * Math.min(2, linhasNota.length) > limiteY) y = novaPagina();
        doc.setFont('helvetica', 'bold');
        doc.text('Anotações', 14, y);
        y += 4;
        linhasNota.forEach(linha => {
          if (y > limiteY) y = novaPagina();
          let x = 14;
          linha.forEach(seg => {
            const rgb = seg.cor ? [1, 3, 5].map(k => parseInt(seg.cor.slice(k, k + 2), 16)) : [0, 0, 0];
            doc.setFont('helvetica', seg.negrito ? 'bold' : 'normal');
            doc.setTextColor(rgb[0], rgb[1], rgb[2]);
            doc.text(seg.texto, x, y);
            x += doc.getTextWidth(seg.texto);
          });
          y += passo;
        });
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(0);
      }
      doc.save(`medicao-mensal-${mesRefKey || 'mes'}.pdf`);
    } catch {
      toast('Erro ao exportar para PDF', { tone: 'danger' });
    } finally {
      setExportando(false);
    }
  };

  // ── Card congelado sob a topbar, com rolagem interna ──────────────────────
  // Mesmo padrão da Lista (ListaInterativa.jsx): `sticky` não serve porque o card é o
  // último elemento e preenche a viewport, então usa sentinela + position:fixed via JS.
  // Altura real da topbar, para congelar exatamente abaixo dela sem corte.
  const [topbarH, setTopbarH] = React.useState(60);
  React.useEffect(() => {
    const measure = () => { const tb = document.querySelector('.topbar'); if (tb) setTopbarH(tb.offsetHeight); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const sentinelRef = React.useRef(null);
  const [pinned, setPinned] = React.useState(null); // null = fluxo normal; { left, width } = fixado
  React.useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      const s = sentinelRef.current;
      if (!s) return;
      const r = s.getBoundingClientRect();
      // Gatilho na mesma altura em que o card prende (topbarH + 10), senão ele salta
      // 10px para baixo no instante do congelamento.
      if (r.top <= topbarH + 10) {
        // Tolerância de 0.5px evita re-render em loop por variação fracionária.
        setPinned(prev => (prev && Math.abs(prev.left - r.left) < 0.5 && Math.abs(prev.width - r.width) < 0.5) ? prev : { left: r.left, width: r.width });
      } else {
        setPinned(prev => (prev ? null : prev));
      }
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    // Reajusta left/width quando a largura muda sem scroll (ex.: fixar/soltar a sidebar).
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && sentinelRef.current) {
      ro = new ResizeObserver(onScroll);
      ro.observe(sentinelRef.current);
    }
    const id = setTimeout(check, 0);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      clearTimeout(id);
      if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
    };
  }, [topbarH]);
  // Altura fixa nos dois estados: sem ela o documento não tem rolagem suficiente para
  // levar o topo do card até o gatilho de congelamento.
  const cardH = `calc(100vh - ${topbarH + 10}px)`;

  // Banda e nomes de coluna são os dois sticky; sem deslocar o segundo pelo altura do
  // primeiro, as duas faixas colidem no topo ao rolar (mesma correção da Lista).
  const bandRowRef = React.useRef(null);
  const [bandH, setBandH] = React.useState(26);
  React.useEffect(() => {
    if (bandRowRef.current) {
      const h = Math.ceil(bandRowRef.current.getBoundingClientRect().height);
      if (h && h !== bandH) setBandH(h);
    }
  });
  const bandTop = Math.max(0, bandH - 1);
  // boxShadow veda a fresta sub-pixel por onde o corpo aparecia ao rolar (truque da Lista).
  const thSticky = { position: 'sticky', top: bandTop, zIndex: 3, boxShadow: '0 1px 0 0 var(--brand)' };
  // Cabeçalho com a setinha de filtro da Lista: lista de valores ou condição (Maior que, Contém, Entre...).
  // Sem "Classificar": a árvore da Medição segue a ordem do cronograma.
  const cabecalhoFiltravel = (colId, rotulo, className) => {
    const nomeNoMenu = rotulo.charAt(0) + rotulo.slice(1).toLowerCase();
    return (
      <th key={colId} className={className} style={{ ...thSticky, minWidth: getColW(colId) }}>
        <span style={{ display: 'block', paddingRight: 22, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rotulo}</span>
        <span style={{ position: 'absolute', right: 6, top: 0, bottom: 0, display: 'flex', alignItems: 'center' }}>
          <ColumnHeaderFilterMenu
            label={nomeNoMenu}
            type={tipoDaColuna(colId)}
            activeFilter={filtrosColuna[colId] || null}
            onApplyFilter={(excluded, included) => setFiltrosColuna(prev => {
              if (!excluded.length) { const n = { ...prev }; delete n[colId]; return n; }
              return { ...prev, [colId]: { excluded, included } };
            })}
            onApplyCondicoes={(condicoes, juncao) => setFiltrosColuna(prev => ({ ...prev, [colId]: { condicoes, juncao } }))}
            onClearFilter={() => setFiltrosColuna(prev => { const n = { ...prev }; delete n[colId]; return n; })}
            getDomainEntries={() => entradasDaColuna(colId)}
          />
        </span>
        {resizeHandle(colId)}
      </th>
    );
  };
  const footCell = { padding: '0 10px', height: 30 };
  const filtroLabelSt = { fontSize: 10.5, fontWeight: 600, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '.04em' };

  return (
    <>
      {!mobileView && avisoOffline}
      {!mobileView && avisoPendencia}
      {descartandoPendencia && (
        <Modal title="Descartar alterações" onClose={() => setDescartandoPendencia(false)}
          footer={<>
            <button className="btn btn-ghost" onClick={() => setDescartandoPendencia(false)}>Cancelar</button>
            <button className="btn btn-danger" onClick={confirmarDescartePendencia}>Descartar</button>
          </>}>
          <p style={{ fontSize: 14 }}>O que você preencheu neste mês e não foi enviado será apagado deste aparelho.</p>
        </Modal>
      )}
      {!mobileView && (
      <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Medição Mensal</h1>
        </div>
        <div className="page-actions">
          {/* O estado de cada mês no próprio seletor: antes ele listava os meses do
              cronograma sem nenhuma relação com as medições, então não havia como saber
              quais meses já tinham sido abertos ou fechados. */}
          <select className="input" value={mesRefKey} onChange={e => setMesRefKey(e.target.value)} style={{ minWidth: 190 }}>
            {mesesNoSeletor.map(m => {
              const st = statusPorMes[m.key];
              const sufixo = st === 'aprovada' ? ' · aprovada' : st === 'fechada' ? ' · fechada' : st === 'rascunho' ? ' · aberta' : '';
              return <option key={m.key} value={m.key}>{mesLabel(m.key)}{sufixo}</option>;
            })}
          </select>
          {/* Início da medição (lançamento retroativo): meses antes dele saem da cadeia de
              aprovação. Só mostra quem pode mudar, ou quando já tem um mês definido. */}
          {(!readOnly || mesInicial) && (
            <button type="button" className="btn btn-ghost" disabled={readOnly}
              onClick={() => setMostrarMesInicial(true)}
              title="Mês a partir do qual a medição desta obra começa">
              <Icon name="calendar" size={14} />Início: {mesInicial ? mesLabel(mesInicial) : 'cronograma'}
            </button>
          )}
          {/* Anotação livre da medição do mês (além da observação de cada tarefa). Sem medição aberta
              não há onde gravar; fechada, só abre para ler (e só se já tiver texto). */}
          <button type="button" className="btn btn-ghost" onClick={abrirAnotacao}
            disabled={!registro || (anotacaoSoLeitura && !anotacaoAtual)}
            title={anotacaoAtualPura || (registro ? 'Anotações da medição' : 'Abra a medição do mês para anotar')}>
            <Icon name="message-square" size={14} className={anotacaoAtual ? 'mm-nota-flag' : ''} />Anotações
          </button>
          <div ref={exportRef} style={{ position: 'relative' }}>
            <button type="button" className="btn btn-ghost" onClick={() => setExportOpen(o => !o)} disabled={exportando}>
              <Icon name="download" size={15} />{exportando ? 'Exportando…' : 'Exportar'}<Icon name="chevron-down" size={13} />
            </button>
            {exportOpen && (
              <div style={{
                position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 60,
                background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
                boxShadow: '0 10px 30px rgba(0,0,0,0.18)', padding: 10, minWidth: 190,
              }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 6 }}>
                  Tamanho do papel (PDF)
                  <select className="input" value={pdfFormat} onChange={e => setPdfFormat(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
                    {PDF_FORMATOS.map(f => <option key={f} value={f}>{f.toUpperCase()}</option>)}
                  </select>
                </label>
                {/* A anotação da medição sai nos dois formatos só se a pessoa quiser (e se houver texto). */}
                <label title={anotacaoAtual ? undefined : 'Esta medição não tem anotação'}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '8px 4px 0', cursor: anotacaoAtual ? 'pointer' : 'default', opacity: anotacaoAtual ? 1 : 0.55 }}>
                  <input type="checkbox" checked={!!anotacaoAtual && exportarAnotacao} disabled={!anotacaoAtual}
                    onChange={e => setExportarAnotacao(e.target.checked)} />
                  Incluir anotações da medição
                </label>
                {/* Vale pros dois formatos (Excel e PDF) — mesmo padrão de "Colunas" da aba
                    Uso da Tarefa (Cronograma.jsx): Set de ocultas, persistido por obra. */}
                <div style={{ borderTop: '1px solid var(--border)', marginTop: 8, paddingTop: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                      Colunas do arquivo
                    </span>
                    {exportHiddenCols.size > 0 && (
                      <button type="button" className="btn btn-ghost" style={{ height: 'auto', padding: '1px 6px', fontSize: 10.5 }}
                        onClick={() => setExportHiddenCols(new Set())}>
                        Mostrar todas
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {MEDICAO_COL_IDS.map(id => (
                      <label key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer', padding: '2px 4px' }}>
                        <input type="checkbox" checked={!exportHiddenCols.has(id)} onChange={() => toggleExportCol(id)} />
                        {MEDICAO_EXPORT_LABELS[id]}
                      </label>
                    ))}
                  </div>
                </div>
                <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', marginTop: 8 }}
                  disabled={exportColsVisiveis.length === 0}
                  onClick={() => { setExportOpen(false); exportarExcel(); }}>
                  <Icon name="download" size={14} />Excel
                </button>
                <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', marginTop: 2 }}
                  disabled={exportColsVisiveis.length === 0}
                  onClick={() => { setExportOpen(false); exportarPDF(); }}>
                  <Icon name="download" size={14} />PDF
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="kpi-grid">
        <KpiCard label="Previsto do mês" value={previstoRecorte.mes} />
        <KpiCard
          label="Executado do mês" value={resumo.executadoMesPct}
          foot={`${gapExecutado >= 0 ? '▼' : '▲'} ${formatNum(Math.abs(gapExecutado), 2)} pp vs previsto`}
          footColor={gapExecutado >= 0 ? 'var(--danger)' : 'var(--success)'}
        />
        <KpiCard label="Previsto acumulado" value={previstoRecorte.acumulado} barColor="var(--brand)" />
        <KpiCard label="Executado acumulado" value={resumo.executadoAcumulado} barColor="var(--success)" />
      </div>

      {/* Sentinela: marca onde o card começa, para detectar quando prender */}
      <div ref={sentinelRef} aria-hidden="true" style={{ height: 0 }} />
      {/* Espaçador: preserva a altura do fluxo quando o card sai dele (position:fixed) */}
      {pinned && <div aria-hidden="true" style={{ marginTop: 8, height: cardH }} />}

      <div className="card"
        style={pinned
          ? { position: 'fixed', top: topbarH + 10, left: pinned.left, width: pinned.width, height: cardH, zIndex: 5, margin: 0, display: 'flex', flexDirection: 'column' }
          : { marginTop: 8, height: cardH, display: 'flex', flexDirection: 'column' }
        }>
        <div style={{ position: 'relative', borderBottom: '1px solid var(--border)', flexShrink: 0, minHeight: 34 }}>
        <div style={{
          display: filtrosRecolhidos ? 'none' : 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10,
          padding: '14px 40px 14px 16px',
        }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 200 }}>
            <span style={filtroLabelSt}>Busca</span>
            <input
              className="input input-search"
              placeholder="Buscar atividade..."
              value={busca}
              onChange={e => setBusca(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={filtroLabelSt}>Pavimento</span>
            <select className="input" value={pavimento} onChange={e => escolherPavimento(e.target.value)} style={{ minWidth: 150 }}>
              {pavimentos.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          {podeOrdenarPavimentos && (
            <button type="button" className="btn btn-ghost" title="Definir a ordem em que os pavimentos aparecem no filtro"
              onClick={() => setOrdemPavAberto(true)}>
              <Icon name="move" size={14} />Ordenar
            </button>
          )}
          {/* Estrutura de tópicos por nível — mesmo menu da Lista e do Gantt, mas mostra o
              nível aplicado (nivelEstrutura) em vez de sempre voltar a "Escolher…": sem
              isso não havia confirmação nenhuma de que a escolha tinha feito efeito. Some
              de novo se um chevron individual for clicado (alternarGrupo), porque aí a
              árvore deixa de estar uniformemente naquele nível. */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={filtroLabelSt}>Estrutura</span>
            <select className="input" value={nivelEstrutura} style={{ minWidth: 150 }}
              title="Expandir ou recolher a estrutura por nível"
              onChange={e => { const v = e.target.value; if (v !== '') aplicarNivel(Number(v)); }}>
              <option value="" disabled>Escolher…</option>
              <option value="0">Expandir tudo</option>
              <option value="1">Recolher tudo</option>
              {Array.from({ length: nivelMax }, (_, i) => i + 1).map(n => (
                <option key={n} value={n}>Nível {n}</option>
              ))}
            </select>
          </label>
          {totais.qtd > 0 && (
            <span className="badge" style={{ alignSelf: 'flex-end', height: 32, display: 'inline-flex', alignItems: 'center' }}
              title="Tarefas marcadas como vistas (check ao lado da descrição). Digitar um % medido também marca como visto.">
              {qtdVistas} de {totais.qtd} vistas
            </span>
          )}
          {!bloqueado && (
            <div ref={acoesRef} style={{ position: 'relative' }}>
              <button type="button" className="btn btn-dark" onClick={() => setAcoesOpen(o => !o)}>
                Ações<Icon name="chevron-down" size={13} />
              </button>
              {acoesOpen && (
                <div style={{
                  position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 60,
                  background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
                  boxShadow: '0 10px 30px rgba(0,0,0,0.18)', padding: 6, minWidth: 220,
                  display: 'flex', flexDirection: 'column', gap: 2,
                }}>
                  <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start' }}
                    onClick={() => { setAcoesOpen(false); setModalIncluirAberto(true); }}>
                    <Icon name="plus" size={15} />Incluir tarefa
                  </button>
                  <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start' }}
                    onClick={() => { setAcoesOpen(false); setMostrarConfirmLimpar(true); }}>
                    <Icon name="trash" size={15} />Limpar medição
                  </button>
                  <button
                    className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start' }}
                    onClick={() => { setAcoesOpen(false); setModalEnviarAberto(true); }}
                    disabled={paresParaEnviar.length === 0}
                    title={paresParaEnviar.length === 0 ? 'Nenhuma tarefa com % medido diferente do avanço atual' : undefined}
                  >
                    <Icon name="upload" size={15} />Enviar %
                  </button>
                  <div style={{ borderTop: '1px solid var(--border)', margin: '2px 0' }} />
                  <button
                    className="btn" style={{ width: '100%', justifyContent: 'flex-start', background: 'var(--success)', color: '#fff' }}
                    onClick={() => { setAcoesOpen(false); setMostrarConfirmFechar(true); }}
                  >
                    <Icon name="check" size={15} />Fechar medição
                  </button>
                  <div style={{ borderTop: '1px solid var(--border)', margin: '2px 0' }} />
                  <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', color: 'var(--danger)' }}
                    onClick={() => {
                      setAcoesOpen(false);
                      if (existePosteriorCriada) { toast(`Exclua primeiro a medição de ${mesLabel(proximaCriadaPosterior.key)}`, { tone: 'danger', icon: 'alert-triangle' }); return; }
                      if (temPercMedidoPreenchido) { toast('Esta medição já tem % medido preenchido — use "Limpar medição" antes de excluir.', { tone: 'danger', icon: 'alert-triangle' }); return; }
                      setMostrarConfirmExcluir(true);
                    }}
                    title={existePosteriorCriada ? `Exclua primeiro a medição de ${mesLabel(proximaCriadaPosterior.key)}`
                      : temPercMedidoPreenchido ? 'Use "Limpar medição" antes de excluir' : undefined}>
                    <Icon name="trash" size={15} />Excluir medição
                  </button>
                </div>
              )}
            </div>
          )}
          {fechada && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 10, marginLeft: 'auto' }}>
              <span className="badge success"><span className="dot" />{aprovada ? 'Medição aprovada' : 'Medição fechada'}</span>
              {!readOnly && !aprovada && (
                <button type="button" className="btn" style={{ background: 'var(--success)', color: '#fff' }}
                  onClick={aprovarMedicao}>
                  <Icon name="check" size={15} />Aprovar
                </button>
              )}
              {!readOnly && aprovada && (
                <button type="button" className="btn btn-ghost" onClick={desaprovarMedicao}>
                  <Icon name="refresh-cw" size={15} />Desaprovar
                </button>
              )}
              {!readOnly && !aprovada && (
                <button type="button" className="btn btn-ghost"
                  onClick={() => {
                    if (existePosteriorFechada) { toast(`Reabra primeiro a medição de ${mesLabel(proximaFechadaPosterior.key)}`, { tone: 'danger', icon: 'alert-triangle' }); return; }
                    setMostrarConfirmReabrir(true);
                  }}
                  title={existePosteriorFechada ? `Reabra primeiro a medição de ${mesLabel(proximaFechadaPosterior.key)}` : undefined}>
                  <Icon name="refresh-cw" size={15} />Reabrir medição
                </button>
              )}
            </span>
          )}
        </div>
          <button
            type="button"
            onClick={() => setFiltrosRecolhidos(v => !v)}
            title={filtrosRecolhidos ? 'Mostrar filtros' : 'Ocultar filtros'}
            style={{
              position: 'absolute', right: 8, bottom: 6, zIndex: 1,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22,
              border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer',
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
              style={{ transform: filtrosRecolhidos ? 'rotate(-90deg)' : 'none', transition: 'transform .12s' }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>

        {/* Fora da barra de filtros/ações de propósito — fica visível mesmo com os
            filtros recolhidos, e não disputa espaço com os botões. */}
        {qtdForaDoMes > 0 && (
          <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
            <span className="badge warning">
              {qtdForaDoMes} {qtdForaDoMes === 1 ? 'item fora do mês' : 'itens fora do mês'} · somam ao realizado, não ao previsto
            </span>
          </div>
        )}

        {/* Medição aberta com o previsto congelado diferente do cronograma de hoje. Continua fixo
            até alguém clicar (o previsto não pode "perseguir" o executado sozinho). */}
        {previstoDesatualizado && (
          <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="badge warning">
              <Icon name="alert-triangle" size={12} />
              {textoPrevistoDesatualizado(previstoDesatualizado)}
            </span>
            {!readOnly && (
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 10px', fontSize: 12.5 }} disabled={salvando} onClick={() => setMostrarConfirmPrevisto(true)}>
                <Icon name="refresh-cw" size={13} />{salvando ? 'Atualizando…' : 'Atualizar previsto'}
              </button>
            )}
          </div>
        )}

        {/* Só pra medição fechada/aprovada — rascunho lê o cronograma ao vivo, nunca
            defasa dele mesmo. Mesmo lugar/estilo do aviso de "fora do mês" acima, sempre
            visível (não é preciso abrir "Aprovar" pra notar). O clique em "Aprovar" com
            defasagem pendente também bloqueia (ver aprovarMedicao) — este banner é o aviso
            antecipado, a trava é a garantia. */}
        {defasagem.length > 0 && (
          <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="badge danger">
              <Icon name="alert-triangle" size={12} />
              {defasagem.length} {defasagem.length === 1 ? 'tarefa mudou' : 'tarefas mudaram'} no cronograma desde que esta medição foi {aprovada ? 'aprovada' : 'fechada'}
            </span>
            {!readOnly && (
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 10px', fontSize: 12.5 }} disabled={salvando} onClick={atualizarValores}>
                <Icon name="refresh-cw" size={13} />{salvando ? 'Atualizando…' : 'Atualizar valores'}
              </button>
            )}
          </div>
        )}

        {/* flex:1 + minHeight:0 dá a rolagem por dentro do card; sem o minHeight o
            flex item não encolhe e o scroll vaza para a página. */}
        <div ref={rolagemRef} style={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
          {/* tbl-lista: cabeçalho azul e altura de linha fina, os mesmos da Lista. */}
          <table className="tbl tbl-lista tbl-medicao" style={{ minWidth: 1240, '--lista-row-h': '24px' }}>
            <colgroup>
              {MEDICAO_COL_IDS.map(id => <col key={id} style={{ width: getColW(id) }} />)}
            </colgroup>
            <thead>
              <tr className="band-row" ref={bandRowRef}>
                <th colSpan={3}>ETAPA / TAREFA</th>
                <th colSpan={3}>PRAZO</th>
                <th colSpan={3}>AVANÇO</th>
                <th colSpan={2}>FINANCEIRO</th>
              </tr>
              <tr>
                {cabecalhoFiltravel('servico', 'SERVIÇO')}
                {cabecalhoFiltravel('descricao', 'DESCRIÇÃO')}
                {cabecalhoFiltravel('pavimento', 'PAVIMENTO')}
                {cabecalhoFiltravel('inicio', 'INÍCIO', 'center')}
                {cabecalhoFiltravel('termino', 'TÉRMINO', 'center')}
                {cabecalhoFiltravel('dur', 'DUR.', 'center')}
                {cabecalhoFiltravel('peso', 'PESO %', 'center')}
                {cabecalhoFiltravel('executado', '% EXECUTADO', 'center')}
                {cabecalhoFiltravel('medido', '% MEDIDO', 'center')}
                {cabecalhoFiltravel('valorAMedir', 'VALOR A MEDIR', 'right')}
                {cabecalhoFiltravel('valorMedido', 'VALOR MEDIDO', 'right')}
              </tr>
            </thead>
            <tbody>
              {linhas.length === 0 && (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)' }}>
                    {carregando ? (
                      // Enquanto a busca no banco não volta, "Nenhuma medição aberta" seria
                      // enganoso — a medição pode existir e só não ter chegado ainda; sem
                      // isso a tela piscava esse aviso a cada troca de aba/mês antes do real.
                      <div style={{ fontSize: 13.5 }}>Carregando medição…</div>
                    ) : medicaoOffline ? (
                      <OfflineFallback onRetry={() => setRetryTick((t) => t + 1)} mensagem={msgSemMedicaoGuardada} />
                    ) : erroCarga ? (
                      <OfflineFallback titulo="Não foi possível carregar a medição" icone="alert-triangle"
                        mensagem={MSG_ERRO_CARGA_MEDICAO} onRetry={() => setRetryTick((t) => t + 1)} />
                    ) : !registro ? (
                      // Mês sem medição: o ciclo começa aqui. Nada de itens e nada editável
                      // até abrir — antes a tela já vinha preenchida e livre, sem registro.
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                        <div style={{ fontSize: 13.5 }}>
                          Nenhuma medição aberta para <strong>{mesLabel(mesRefKey)}</strong>.
                        </div>
                        {readOnly ? (
                          <div style={{ fontSize: 12.5 }}>Você não tem permissão para abrir medições.</div>
                        ) : foraDoPeriodo ? (
                          <div style={{ fontSize: 12.5 }}>
                            Fora do período de medição (a medição desta obra começa em {mesLabel(mesInicial)}).
                          </div>
                        ) : anteriorNaoAprovada ? (
                          <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>
                            {statusAnterior === 'fechada'
                              ? `Aprove primeiro a medição de ${mesLabel(mesAnterior.key)} para poder abrir esta.`
                              : `Feche e aprove primeiro a medição de ${mesLabel(mesAnterior.key)} para poder abrir esta.`}
                          </div>
                        ) : anteriorSemReprogramacao ? (
                          <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>
                            Salve a reprogramação de {mesLabel(mesAnterior.key)} (Cadastro → Salvar
                            reprogramação) antes de abrir esta medição.
                          </div>
                        ) : (
                          <button type="button" className="btn btn-dark" onClick={abrirMedicao} disabled={salvando}>
                            <Icon name="plus" size={15} />{salvando ? 'Abrindo…' : 'Abrir medição'}
                          </button>
                        )}
                      </div>
                    ) : (
                      'Nenhum item do cronograma agendado para o período com os filtros aplicados.'
                    )}
                  </td>
                </tr>
              )}
              {linhas.map(l => {
                const indent = (l.nivel || 0) * 20;
                if (l.tipo === 'grupo') {
                  // Tarefa-pai dentro de outra tarefa-pai: tom mais forte pro nível mais alto (raiz
                  // da EAP), enfraquecendo a cada nível mais fundo — mesma escala usada no Gantt, no
                  // Cronograma e na Curva Física (classes .lista-row-group-l0/l1/l2, globals.css).
                  const groupLvl = l.nivel || 0;
                  const groupLevelClass = groupLvl <= 0 ? 'lista-row-group-l0' : groupLvl === 1 ? 'lista-row-group-l1' : 'lista-row-group-l2';
                  return (
                    <tr key={'g' + l.id} className={`lista-row-group ${groupLevelClass}`} style={{ fontWeight: 600 }}>
                      <td className="num">{numeroServico(l)}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', paddingLeft: indent }}>
                          <button className="lista-toggle" onClick={() => alternarGrupo(l.id)}
                            title={l.colapsado ? 'Expandir' : 'Recolher'}>
                            {l.colapsado ? '▶' : '▼'}
                          </button>
                          <span style={{ fontWeight: 700 }}>{l.descricao}</span>
                        </div>
                      </td>
                      <td />
                      <td className="center num">{l.dataInicio}</td>
                      <td className="center num">{l.dataTermino}</td>
                      <td className="center num">{l.duracaoDias}</td>
                      <td className="center num">{fmtPct100(l.peso)}</td>
                      <td className="right num">{fmtPct100(l.exec)}</td>
                      <td className="center num">{fmtPct100(l.med)}</td>
                      <td className="right num">{formatBRL(l.valor, 2)}</td>
                      <td className="right num">{formatBRL((l.valor * l.med) / 100, 2)}</td>
                    </tr>
                  );
                }
                const status = derivarStatus(l);
                // Fora do mês não faz parte do previsto: peso zero (soma só ao realizado).
                const peso = (l.foraDoMes || !valorTotalBase) ? 0 : (l.valor / valorTotalBase) * 100;
                return (
                  // Duplo clique na tarefa abre a Lista com ela selecionada e no meio da tela. Só no resto
                  // da linha: campo do % medido, check, observação e remover ficam de fora (ver
                  // ehDuploCliqueNaLinha). Só tarefas: linha de grupo usa o clique para recolher/expandir.
                  <tr key={l.id}
                    onDoubleClick={onAbrirNaLista
                      ? (ev) => { if (ehDuploCliqueNaLinha({ alvo: ev.target, linha: ev.currentTarget })) onAbrirNaLista(l.id); }
                      : undefined}
                    style={l.foraDoMes ? { background: 'var(--warning-bg)' } : undefined}>
                    <td className="num">{numeroServico(l)}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: indent }}>
                        {/* Espaçador da largura da seta: alinha a folha com o nome do grupo do mesmo nível. */}
                        <span style={{ width: 20, flexShrink: 0, display: 'inline-block' }} />
                        <span>{l.descricao}</span>
                        {l.foraDoMes && (
                          <>
                            <span className="badge warning" style={{ fontSize: 9.5, padding: '0 5px' }}>fora do mês</span>
                            <button type="button" className="icon-btn-sm"
                              title={l.percMedido > 0 ? 'Zere o % medido antes de remover' : 'Remover tarefa'}
                              onClick={() => tentarRemoverTarefa(l)} disabled={bloqueado}>
                              <Icon name="x" size={11} />
                            </button>
                          </>
                        )}
                        {/* Observação por tarefa — mesmo campo/handlers do card mobile
                            (abrirNota/fecharNota/salvarNota, notasAbertas/notaDrafts),
                            sincroniza sozinho com o celular. Editor em Modal (portal pra
                            document.body) em vez de popover posicionado: a célula fica
                            dentro de um <td> com overflow:hidden (.tbl-lista, linha fina
                            de 24px) — um popover absoluto ali dentro ficava sempre
                            cortado/invisível, mesmo abrindo de verdade. */}
                        <button type="button"
                          className={'mm-visto-btn' + (l.visto ? ' is-visto' : '')}
                          title={l.visto ? 'Visto (clique para desmarcar)' : 'Marcar como visto'}
                          aria-pressed={!!l.visto}
                          aria-label={`${l.visto ? 'Desmarcar visto de' : 'Marcar como visto'} ${l.descricao}`}
                          disabled={bloqueado}
                          onClick={() => alternarVisto(l.id)}>
                          <Icon name="check" size={13} />
                        </button>
                        <button type="button"
                          className={'mm-row-nota-btn' + (l.observacao ? ' has-nota' : '')}
                          title={l.observacao || 'Adicionar observação'}
                          disabled={bloqueado && !l.observacao}
                          onClick={() => abrirNota(l)}>
                          <Icon name={l.observacao ? 'message-square' : 'plus'} size={l.observacao ? 20 : 13} className={l.observacao ? 'mm-nota-flag' : ''} />
                        </button>
                        {notasAbertas.has(l.id) && (
                          <Modal
                            title="Observação"
                            subtitle={l.descricao}
                            onClose={() => fecharNota(l.id)}
                            overlay={false}
                            draggable
                            resizable
                            footer={
                              <>
                                <div className="spacer" />
                                <button className="btn btn-ghost" onClick={() => fecharNota(l.id)}>Cancelar</button>
                                <button className="btn btn-dark" disabled={bloqueado} onClick={() => salvarNota(l.id)}>Salvar</button>
                              </>
                            }
                          >
                            <textarea
                              className="input"
                              style={{ width: '100%', minHeight: 120, padding: 10, fontSize: 13.5, fontFamily: 'inherit', resize: 'vertical' }}
                              value={notaDrafts[l.id] ?? ''}
                              disabled={bloqueado}
                              placeholder="Ex.: motivo do atraso, pendência, combinado com o cliente…"
                              aria-label={`Observação de ${l.descricao}`}
                              onChange={e => setNotaDrafts(prev => ({ ...prev, [l.id]: e.target.value }))}
                            />
                          </Modal>
                        )}
                      </div>
                    </td>
                    <td>{nomePavimento(l.pavimento)}</td>
                    <td className="center num">{l.dataInicio}</td>
                    <td className="center num">{l.dataTermino}</td>
                    <td className="center num">{l.duracaoDias}</td>
                    <td className="center num">{fmtPct100(peso)}</td>
                    <td>
                      <div className="progress-row">
                        <div className={'progress' + (status === 'concluida' ? ' success' : status === 'pendente' ? ' danger' : '')}>
                          <span style={{ width: `${Math.min(100, l.percExecutado)}%` }} />
                        </div>
                        <span className="pct">{fmtPct100(l.percExecutado)}</span>
                      </div>
                    </td>
                    {/* Célula inteira fora do duplo clique: ao editar o %, clicar rápido no "%" ou na folga
                        ao lado do campo não pode trocar de aba. */}
                    <td className="center" data-sem-duplo-clique>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <InputPercMedido
                          className="input medicao-input-medido"
                          style={{ width: 56, height: 24, padding: '0 6px', textAlign: 'right' }}
                          valor={l.percMedido}
                          disabled={bloqueado}
                          aria-label={`Percentual medido de ${l.descricao}`}
                          onCommit={(v) => alterarMedido(l.id, v)}
                          onKeyDown={e => {
                            if (e.key !== 'Enter') return;
                            e.preventDefault();
                            const inputs = Array.from(document.querySelectorAll('.medicao-input-medido'));
                            const proximo = inputs[inputs.indexOf(e.currentTarget) + 1];
                            if (proximo) { proximo.focus(); proximo.select(); }
                          }}
                        />
                        <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>%</span>
                      </span>
                    </td>
                    <td className="right num">{formatBRL(l.valor, 2)}</td>
                    <td className="right num">{formatBRL((l.valor * l.percMedido) / 100, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ background: 'var(--brand-700)', color: '#fff', fontWeight: 600 }}>
                <td colSpan={6} style={footCell}>TOTAL GERAL · {totais.qtd} atividades</td>
                <td className="center num" style={footCell}>{fmtPct100(totais.peso)}</td>
                <td className="num" style={footCell}>{fmtPct100(totais.exec)}</td>
                <td className="center num" style={footCell}>{fmtPct100(totais.med)}</td>
                <td className="right num" style={footCell}>{formatBRL(totais.valor, 2)}</td>
                <td className="right num" style={footCell}>{formatBRL(totais.valorAMedir, 2)}</td>
              </tr>
            </tfoot>
          </table>

          {/* Rodapé e histórico ficam DENTRO do container que rola. Fora dele, com o card
              em position:fixed ocupando a viewport, os dois ficavam atrás do card e o
              histórico virava inalcançável. Na Lista isso não acontece porque lá o card é
              o último elemento da página. */}
          <div style={{ padding: '10px 16px', fontSize: 12.5, color: 'var(--text-muted)', borderTop: '1px solid var(--border)' }}>
            Itens do cronograma agendados para {mesLabel(mesRefKey)}{registro?.updated_at ? ` · atualizado em ${new Date(registro.updated_at).toLocaleString('pt-BR')}` : ''}
          </div>

          {/* Histórico: medições já fechadas, com os valores congelados no fechamento. */}
          {fechadas.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)' }}>
              <div style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>Medições fechadas</div>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>valores congelados no fechamento</span>
              </div>
              {/* Acima de 10 meses fechados a tabela vira scroll (10 linhas + cabeçalho ~ 290px),
                  senão a página cresce sem fim conforme os fechamentos se acumulam. */}
              <div style={{ overflowX: 'auto', overflowY: 'auto', maxHeight: fechadas.length > 10 ? 290 : undefined }}>
                <table className="tbl tbl-lista" style={{ '--lista-row-h': '26px' }}>
                  <thead>
                    <tr>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1 }}>MÊS</th>
                      <th className="center" style={{ position: 'sticky', top: 0, zIndex: 1 }}>STATUS</th>
                      <th className="center" style={{ position: 'sticky', top: 0, zIndex: 1 }}>FECHADA EM</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1 }}>FECHADA POR</th>
                      <th className="center" style={{ position: 'sticky', top: 0, zIndex: 1 }}>% MEDIDO</th>
                      <th className="right" style={{ position: 'sticky', top: 0, zIndex: 1 }}>VALOR MEDIDO</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* 'aprovada' entra nesta mesma lista (ver `fechadas`, acima) — a coluna
                        STATUS é o que diferencia as duas dentro do histórico. */}
                    {fechadas.map(f => (
                      <tr key={f.mes_referencia}>
                        <td style={{ fontWeight: 600 }}>{mesLabel(f.mes_referencia)}</td>
                        <td className="center">
                          <span className={'badge' + (f.status === 'aprovada' ? ' success' : '')}>
                            {f.status === 'aprovada' ? 'Aprovada' : 'Fechada'}
                          </span>
                        </td>
                        <td className="center num">{f.fechada_em ? new Date(f.fechada_em).toLocaleDateString('pt-BR') : '—'}</td>
                        <td>{f.fechada_por || '—'}</td>
                        {/* % do mês em relação à obra inteira (mesma escala do card "Executado
                            do mês"), não o f.perc_medido congelado — que é % do valor SÓ daquele
                            mês, escala diferente da usada no resto do resumo. */}
                        <td className="center num">
                          {f.valor_total_medido == null || !resumo.valorObra ? '—' : fmtPct100((f.valor_total_medido / resumo.valorObra) * 100)}
                        </td>
                        <td className="right num">{f.valor_total_medido == null ? '—' : formatBRL(f.valor_total_medido, 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
      </>
      )}

      {mobileView && (
      <div className="mm-mobile">
        {avisoOffline && <div style={{ padding: '8px 12px 0' }}>{avisoOffline}</div>}
        {avisoPendencia && <div style={{ padding: '8px 12px 0' }}>{avisoPendencia}</div>}
        <div className="mm-mobile-header">
          <div className="mm-mobile-title-row">
            <div>
              <div className="mm-mobile-eyebrow">{obraNome}</div>
              <div className="mm-mobile-title">Medição Mensal</div>
            </div>
            {registro && (
              <span className={'badge' + (fechada ? '' : ' success')}>
                <span className="dot" />{aprovada ? 'Aprovada' : fechada ? 'Fechada' : 'Aberta'}
              </span>
            )}
          </div>

          {aberta && !bloqueado && (
            <div className="mm-mobile-actions-row">
              <button type="button" className="btn btn-dark" style={{ flex: 1 }} onClick={() => setMostrarConfirmFechar(true)}>
                <Icon name="check" size={15} />Fechar medição
              </button>
              <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={() => setModalIncluirAberto(true)}>
                <Icon name="plus" size={15} />Incluir tarefa
              </button>
            </div>
          )}
          {fechada && !aprovada && !readOnly && (
            <div className="mm-mobile-actions-row">
              <button type="button" className="btn" style={{ flex: 1, background: 'var(--success)', color: '#fff' }} onClick={aprovarMedicao}>
                <Icon name="check" size={15} />Aprovar
              </button>
              <button type="button" className="btn btn-ghost" style={{ flex: 1 }}
                onClick={() => {
                  if (existePosteriorFechada) { toast(`Reabra primeiro a medição de ${mesLabel(proximaFechadaPosterior.key)}`, { tone: 'danger', icon: 'alert-triangle' }); return; }
                  setMostrarConfirmReabrir(true);
                }}
                title={existePosteriorFechada ? `Reabra primeiro a medição de ${mesLabel(proximaFechadaPosterior.key)}` : undefined}>
                <Icon name="refresh-cw" size={15} />Reabrir medição
              </button>
            </div>
          )}
          {aprovada && !readOnly && (
            <div className="mm-mobile-actions-row">
              <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={desaprovarMedicao}>
                <Icon name="refresh-cw" size={15} />Desaprovar
              </button>
            </div>
          )}

          <input
            className="input input-search"
            style={{ width: '100%' }}
            placeholder="Buscar atividade..."
            value={busca}
            onChange={e => setBusca(e.target.value)}
          />

          <div className="mm-mobile-filters-row">
            <select className="input" value={pavimento} onChange={e => escolherPavimento(e.target.value)}>
              {pavimentos.map(p => <option key={p} value={p}>{p === 'Todos' ? 'Pavimento: Todos' : p}</option>)}
            </select>
            {/* Sem o botão de ordenar pavimentos aqui: a ordem é definida no computador (arrastar
                linhas não combina com tela de obra); o celular só usa a ordem já salva no filtro. */}
            <select className="input" value={mesRefKey} onChange={e => setMesRefKey(e.target.value)}>
              {mesesNoSeletor.map(m => {
                const st = statusPorMes[m.key];
                const sufixo = st === 'aprovada' ? ' · aprovada' : st === 'fechada' ? ' · fechada' : st === 'rascunho' ? ' · aberta' : '';
                return <option key={m.key} value={m.key}>{mesLabel(m.key)}{sufixo}</option>;
              })}
            </select>
          </div>
          {/* Mesmo seletor de nível do desktop (Estrutura) — reaproveita aplicarNivel/
              nivelEstrutura tal como já existem, sem lógica nova. */}
          <div className="mm-mobile-filters-row">
            <select className="input" value={nivelEstrutura} title="Expandir ou recolher a estrutura por nível"
              onChange={e => { const v = e.target.value; if (v !== '') aplicarNivel(Number(v)); }}>
              <option value="" disabled>Estrutura: escolher…</option>
              <option value="0">Expandir tudo</option>
              <option value="1">Recolher tudo</option>
              {Array.from({ length: nivelMax }, (_, i) => i + 1).map(n => (
                <option key={n} value={n}>Nível {n}</option>
              ))}
            </select>
            {/* Anotações fica logo abaixo de Estrutura (pedido do usuário); o ícone fica vermelho quando já há texto. */}
            <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={abrirAnotacao}
              disabled={!registro || (anotacaoSoLeitura && !anotacaoAtual)}>
              <Icon name="message-square" size={14} className={anotacaoAtual ? 'mm-nota-flag' : ''} />Anotações da medição
            </button>
          </div>

          {qtdForaDoMes > 0 && (
            <span className="badge warning" style={{ alignSelf: 'flex-start' }}>
              {qtdForaDoMes} {qtdForaDoMes === 1 ? 'item fora do mês' : 'itens fora do mês'}
            </span>
          )}

          {/* Sem o aviso de previsto desatualizado nem o "Atualizar previsto" no celular: o previsto é
              atualizado no computador (ver o mesmo aviso na versão desktop). */}

          {defasagem.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="badge danger">
                <Icon name="alert-triangle" size={12} />
                {defasagem.length} {defasagem.length === 1 ? 'tarefa mudou' : 'tarefas mudaram'} no cronograma
              </span>
              {!readOnly && (
                <button type="button" className="btn btn-ghost" style={{ padding: '4px 10px', fontSize: 12.5 }} disabled={salvando} onClick={atualizarValores}>
                  <Icon name="refresh-cw" size={13} />Atualizar
                </button>
              )}
            </div>
          )}

          {linhas.length > 0 && (
            <div className="mm-mobile-hint">
              {pavimento === 'Todos'
                ? 'toque numa etapa para abrir só ela — as outras ficam resumidas em 1 linha'
                : `mostrando só ${pavimento}, tudo aberto`}
            </div>
          )}
        </div>

        <div className="mm-mobile-list">
          {linhas.length === 0 ? (
            <div className="mm-mobile-empty">
              {carregando ? (
                <div>Carregando medição…</div>
              ) : medicaoOffline ? (
                <OfflineFallback onRetry={() => setRetryTick((t) => t + 1)} mensagem={msgSemMedicaoGuardada} />
              ) : erroCarga ? (
                <OfflineFallback titulo="Não foi possível carregar a medição" icone="alert-triangle"
                  mensagem={MSG_ERRO_CARGA_MEDICAO} onRetry={() => setRetryTick((t) => t + 1)} />
              ) : !registro ? (
                <>
                  <div>Nenhuma medição aberta para <strong>{mesLabel(mesRefKey)}</strong>.</div>
                  {readOnly ? (
                    <div className="mm-mobile-empty-note">Você não tem permissão para abrir medições.</div>
                  ) : foraDoPeriodo ? (
                    <div className="mm-mobile-empty-note">Fora do período de medição (começa em {mesLabel(mesInicial)}).</div>
                  ) : anteriorNaoAprovada ? (
                    <div className="mm-mobile-empty-note danger">
                      {statusAnterior === 'fechada'
                        ? `Aprove primeiro a medição de ${mesLabel(mesAnterior.key)} para poder abrir esta.`
                        : `Feche e aprove primeiro a medição de ${mesLabel(mesAnterior.key)} para poder abrir esta.`}
                    </div>
                  ) : anteriorSemReprogramacao ? (
                    <div className="mm-mobile-empty-note danger">Salve a reprogramação de {mesLabel(mesAnterior.key)} antes de abrir esta medição.</div>
                  ) : (
                    <button type="button" className="btn btn-dark" onClick={abrirMedicao} disabled={salvando}>
                      <Icon name="plus" size={15} />{salvando ? 'Abrindo…' : 'Abrir medição'}
                    </button>
                  )}
                </>
              ) : (
                <div>Nenhum item do cronograma agendado para o período com os filtros aplicados.</div>
              )}
            </div>
          ) : (
            linhas.map(l => {
              // Profundidade relativa à etapa de topo (0 = a própria etapa) — cada nível
              // abaixo dela precisa ficar visivelmente menor/mais recuado que o de cima,
              // nunca do tamanho do pai (ex.: uma sub-tarefa dentro de uma etapa não pode
              // parecer do mesmo tamanho da etapa, mesmo se ela própria agrupar tarefas).
              const profundidade = Math.max(0, (l.nivel || 0) - nivelEtapaMobile);
              if (l.tipo === 'grupo') {
                const nivel0 = profundidade === 0;
                return (
                  <button
                    key={'g' + l.id} type="button"
                    className={'mm-etapa' + (nivel0 ? ' mm-etapa-n0' : ' mm-etapa-sub') + (!l.colapsado ? ' open' : '')}
                    style={nivel0
                      ? { borderLeftColor: corPorLinha[l.id] }
                      : { marginLeft: 14 + (profundidade - 1) * 10, borderLeftWidth: Math.max(2, 4 - profundidade), fontSize: Math.max(10.5, 12 - (profundidade - 1)) }
                    }
                    onClick={() => alternarGrupo(l.id)}
                  >
                    <span className="mm-etapa-name">
                      <Icon name="chevron-right" size={nivel0 ? 13 : Math.max(9, 11 - profundidade)} className="mm-etapa-chevron" />
                      {l.descricao}
                    </span>
                    {nivel0 && contagemPorGrupo[l.id] != null && (
                      <span className="mm-etapa-meta">
                        {contagemPorGrupo[l.id]} tarefa{contagemPorGrupo[l.id] === 1 ? '' : 's'}
                      </span>
                    )}
                  </button>
                );
              }
              return (
                <div key={l.id} className={'mm-card' + (l.foraDoMes ? ' fora-do-mes' : '')}
                  style={{ borderLeftColor: corPorLinha[l.id], marginLeft: 14 + Math.max(0, profundidade - 1) * 10 }}>
                  <div className="mm-card-row">
                    <button type="button"
                      className={'mm-visto-btn mm-visto-btn-card' + (l.visto ? ' is-visto' : '')}
                      title={l.visto ? 'Visto (toque para desmarcar)' : 'Marcar como visto'}
                      aria-pressed={!!l.visto}
                      aria-label={`${l.visto ? 'Desmarcar visto de' : 'Marcar como visto'} ${l.descricao}`}
                      disabled={bloqueado}
                      onClick={() => alternarVisto(l.id)}>
                      <Icon name="check" size={15} />
                    </button>
                    <span className="mm-card-nome">{l.descricao}</span>
                    <span className="mm-card-pav">{nomePavimento(l.pavimento)}</span>
                    <InputPercMedido
                      className="input medicao-input-medido mm-card-input"
                      valor={l.percMedido}
                      disabled={bloqueado}
                      aria-label={`Percentual medido de ${l.descricao}`}
                      onCommit={(v) => alterarMedido(l.id, v)}
                    />
                  </div>
                  {l.foraDoMes && (
                    <div className="mm-card-row">
                      <span className="badge warning" style={{ fontSize: 9.5, padding: '0 5px' }}>fora do mês</span>
                      <button type="button" className="icon-btn-sm"
                        title={l.percMedido > 0 ? 'Zere o % medido antes de remover' : 'Remover tarefa'}
                        onClick={() => tentarRemoverTarefa(l)} disabled={bloqueado}>
                        <Icon name="x" size={11} />
                      </button>
                    </div>
                  )}
                  {notasAbertas.has(l.id) ? (
                    <div className="mm-card-nota-editor">
                      <textarea
                        className="input mm-card-nota-textarea"
                        value={notaDrafts[l.id] ?? ''}
                        disabled={bloqueado}
                        placeholder="Ex.: motivo do atraso, pendência, combinado com o cliente…"
                        aria-label={`Observação de ${l.descricao}`}
                        onChange={e => setNotaDrafts(prev => ({ ...prev, [l.id]: e.target.value }))}
                      />
                      <div className="mm-card-nota-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => fecharNota(l.id)}>Cancelar</button>
                        <button type="button" className="btn btn-dark btn-sm" disabled={bloqueado} onClick={() => salvarNota(l.id)}>Salvar</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button"
                      className={'mm-card-nota-toggle' + (l.observacao ? ' has-nota' : '')}
                      disabled={bloqueado && !l.observacao}
                      onClick={() => abrirNota(l)}>
                      <Icon name={l.observacao ? 'message-square' : 'plus'} size={l.observacao ? 20 : 13} className={l.observacao ? 'mm-nota-flag' : ''} />
                      <span>{l.observacao || 'Adicionar observação'}</span>
                      {l.observacao && <Icon name="chevron-down" size={12} />}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Faixa azul no rodapé com os mesmos 4 números do site (previstoRecorte, resumo.*), nas
            mesmas variáveis — mobile e site não divergem. Com pavimento/busca escolhidos, previsto e
            executado são do mesmo recorte. */}
        {linhas.length > 0 && (
          <div className="mm-mobile-total">
            <div className="mm-mobile-total-grid">
              <div className="mm-mobile-total-item">
                <span className="rot">Previsto do mês</span>
                <span className="val">{fmtPct100(previstoRecorte.mes)}</span>
              </div>
              <div className="mm-mobile-total-item">
                <span className="rot">Executado do mês</span>
                <span className="val">{fmtPct100(resumo.executadoMesPct)}</span>
              </div>
              <div className="mm-mobile-total-item">
                <span className="rot">Previsto acumulado</span>
                <span className="val">{fmtPct100(previstoRecorte.acumulado)}</span>
              </div>
              <div className="mm-mobile-total-item">
                <span className="rot">Executado acumulado</span>
                <span className="val">{fmtPct100(resumo.executadoAcumulado)}</span>
              </div>
            </div>
            <div className="mm-mobile-total-row sub">
              <span>{totais.qtd} atividades · {qtdVistas} vistas</span>
              <span>{formatBRL(totais.valor, 2)} → {formatBRL(totais.valorAMedir, 2)}</span>
            </div>
          </div>
        )}

        <div className="mm-mobile-footnote">
          Itens do cronograma agendados para {mesLabel(mesRefKey)}
          {registro?.updated_at ? ` · atualizado em ${new Date(registro.updated_at).toLocaleString('pt-BR')}` : ''}
        </div>
      </div>
      )}

      {anotacaoAberta && (
        <Modal
          title="Anotações da medição"
          subtitle={`${obraNome} · ${mesLabel(mesRefKey)}`}
          onClose={() => setAnotacaoAberta(false)}
          overlay={false}
          draggable
          resizable
          fillBody
          footer={
            <>
              <div className="spacer" />
              <button className="btn btn-ghost" onClick={() => setAnotacaoAberta(false)}>{anotacaoSoLeitura ? 'Fechar' : 'Cancelar'}</button>
              {!anotacaoSoLeitura && (
                <button className="btn btn-dark" disabled={salvandoAnotacao || anotacaoPassouLimite} onClick={salvarAnotacao}>
                  {salvandoAnotacao ? 'Salvando…' : 'Salvar'}
                </button>
              )}
            </>
          }
        >
          {/* Editor com negrito e cor (EditorAnotacao). Em tela cheia o campo cresce até o rodapé (fillBody). */}
          <EditorAnotacao
            valor={anotacaoDraft}
            onChange={setAnotacaoDraft}
            somenteLeitura={anotacaoSoLeitura}
            desabilitado={salvandoAnotacao}
            autoFocus
            placeholder="Ex.: pendências gerais, combinado com o cliente, motivo de uma diferença no previsto…"
            rotulo="Anotações da medição"
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 4, fontSize: 11.5, color: 'var(--text-muted)', flexShrink: 0 }}>
            <span>
              {anotacaoSoLeitura
                ? (readOnly ? 'Você não tem permissão para editar esta medição.' : 'Medição fechada: para editar, reabra a medição.')
                : 'Vale para a medição inteira deste mês. A observação de cada tarefa continua na linha dela.'}
            </span>
            <span style={{ flexShrink: 0, color: anotacaoPassouLimite ? 'var(--danger)' : undefined, fontWeight: anotacaoPassouLimite ? 600 : undefined }}>
              {anotacaoCaracteres}/{LIMITE_ANOTACAO}
            </span>
          </div>
        </Modal>
      )}

      {ordemPavAberto && (
        <OrdemPavimentosModal
          pavimentos={pavimentosParaOrdenar}
          onSalvar={onSalvarOrdemPavimentos}
          onClose={() => setOrdemPavAberto(false)}
        />
      )}

      {mostrarConfirmFechar && (
        <ModalFecharMedicao
          mesRefKey={mesRefKey}
          violacoes={validacao.violacoes}
          salvando={salvando}
          onClose={() => setMostrarConfirmFechar(false)}
          onConfirmar={confirmarFechamento}
        />
      )}

      {mostrarConfirmReabrir && (
        <ModalReabrirMedicao
          mesRefKey={mesRefKey}
          salvando={salvando}
          onClose={() => setMostrarConfirmReabrir(false)}
          onConfirmar={reabrirMedicao}
        />
      )}

      {mostrarMesInicial && (
        <ModalMesInicial
          months={months}
          mesInicial={mesInicial}
          mesesComMedicao={mesesComMedicao}
          salvando={salvando}
          onClose={() => setMostrarMesInicial(false)}
          onConfirmar={salvarMesInicial}
        />
      )}

      {mostrarConfirmAprovar && (
        <ModalAprovarMedicao
          mesRefKey={mesRefKey}
          salvando={salvando}
          onClose={() => setMostrarConfirmAprovar(false)}
          onConfirmar={confirmarAprovacao}
        />
      )}

      {mostrarConfirmDesaprovar && (
        <ModalDesaprovarMedicao
          mesRefKey={mesRefKey}
          salvando={salvando}
          onClose={() => setMostrarConfirmDesaprovar(false)}
          onConfirmar={confirmarDesaprovacao}
        />
      )}

      {mostrarConfirmPrevisto && linhasPrevisto.length > 0 && (
        <ModalAtualizarPrevisto
          mesRefKey={mesRefKey}
          linhas={linhasPrevisto}
          salvando={salvando}
          onClose={() => setMostrarConfirmPrevisto(false)}
          onConfirmar={confirmarAtualizarPrevisto}
        />
      )}

      {mostrarDefasagemAprovacao && (
        <ModalDefasagemAprovacao
          mesRefKey={mesRefKey}
          defasagem={defasagem}
          salvando={salvando}
          onClose={() => setMostrarDefasagemAprovacao(false)}
          onAtualizar={async () => { await atualizarValores(); setMostrarDefasagemAprovacao(false); }}
        />
      )}

      {mostrarConfirmLimpar && (
        <ModalLimparMedicao
          mesRefKey={mesRefKey}
          qtd={itensTrabalho.length}
          salvando={salvando}
          onClose={() => setMostrarConfirmLimpar(false)}
          onConfirmar={limparMedicao}
        />
      )}

      {mostrarConfirmExcluir && (
        <ModalExcluirMedicao
          mesRefKey={mesRefKey}
          salvando={salvando}
          onClose={() => setMostrarConfirmExcluir(false)}
          onConfirmar={excluirMedicao}
        />
      )}

      {pendenciasAbertura && (
        <ModalPendenciasAbertura
          mesRefKey={pendenciasAbertura.mesKey}
          pendentes={pendenciasAbertura.pendentes}
          onClose={() => setPendenciasAbertura(null)}
        />
      )}

      {modalIncluirAberto && (
        <ModalIncluirTarefa
          candidatas={candidatasForaDoMes}
          etapas={etapas}
          onClose={() => setModalIncluirAberto(false)}
          onConfirmar={adicionarTarefasManuais}
          mobileView={mobileView}
        />
      )}

      {modalEnviarAberto && (
        <ModalEnviarAvanco
          mesRefKey={mesRefKey}
          pares={paresParaEnviar}
          onClose={() => setModalEnviarAberto(false)}
          onConfirmar={confirmarEnvioAvanco}
        />
      )}
    </>
  );
}
