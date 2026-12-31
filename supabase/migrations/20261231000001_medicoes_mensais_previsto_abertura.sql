-- Migration: retrato da medição no momento da abertura (botão "Previsto na abertura").
-- A lista da medição aberta segue o cronograma, então tarefa reprogramada sai do mês.
-- Esta coluna guarda como a medição nasceu; o app grava uma vez e nunca sobrescreve.
-- O RLS atual de medicoes_mensais já cobre a coluna.
--
-- Depende de: 20260819000001_medicoes_mensais.sql
-- Aplicar pelo TI.

ALTER TABLE public.medicoes_mensais
  ADD COLUMN IF NOT EXISTS previsto_abertura jsonb;

COMMENT ON COLUMN public.medicoes_mensais.previsto_abertura IS
  'Retrato da medição na abertura: { geradoEm, linhas, totais }. Somente exibição.';

-- Rollback:
--   ALTER TABLE public.medicoes_mensais DROP COLUMN IF EXISTS previsto_abertura;
