-- Rende — inicialização do Postgres 17 (a mesma de outro app nosso).
--
-- ATENÇÃO: este arquivo roda UMA ÚNICA VEZ, no `initdb` de um volume vazio. Editar depois não
-- reaplica nada. Para mudar um banco que já existe, escreva uma migration do Prisma ou rode o
-- ALTER à mão e registre em notas internas.
--
-- O que NÃO mora aqui:
--   - schema de tabelas: é do `prisma migrate deploy`, no entrypoint do app;
--   - shared_buffers / max_connections: são flags de `command:` no compose.yml, porque o mesmo
--     init.sql roda no Mac e na VPS, e memória chutada não pode vir de arquivo versionado.

\set ON_ERROR_STOP on

-- ─────────────────────────────────────────── extensões ───────────────────────
-- Busca por nome (de job, de cena) com ILIKE '%…%' — sem trigramas isso é sequential scan em
-- toda tecla digitada. Criada aqui, e não por migration, porque `CREATE EXTENSION` exige
-- superusuário e o role da aplicação não é (nem deve ser) superusuário.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ─────────────────────────────────────────── tempo ───────────────────────────
-- O banco fala UTC; quem mostra hora na tela converte para São Paulo.
ALTER DATABASE :"DBNAME" SET timezone TO 'UTC';
ALTER DATABASE :"DBNAME" SET datestyle TO 'ISO, YMD';

-- ─────────────────────────────────────────── planner ─────────────────────────
-- NVMe: seek custa quase o mesmo que leitura sequencial. Com o default 4.0 o planner evita
-- index scan que deveria usar.
ALTER SYSTEM SET random_page_cost = 1.1;
ALTER SYSTEM SET effective_io_concurrency = 200;

-- ─────────────────────────────────────────── diagnóstico ─────────────────────
-- Query acima de 500 ms vira linha de log: é como se descobre a query ruim antes de alguém
-- reclamar.
ALTER SYSTEM SET log_min_duration_statement = '500ms';
ALTER SYSTEM SET log_lock_waits = on;
ALTER SYSTEM SET log_checkpoints = on;
ALTER SYSTEM SET log_autovacuum_min_duration = '1s';
ALTER SYSTEM SET log_line_prefix = '%m [%p] %q%u@%d ';
ALTER SYSTEM SET track_io_timing = on;

-- Transação aberta e esquecida segura lock e trava o `migrate deploy` do próximo deploy. Um
-- minuto é folga generosa. Sem `statement_timeout` global de propósito: ele mataria migration
-- longa e pg_dump grande. (A fila no Postgres vai usar `FOR UPDATE SKIP LOCKED` em transações
-- curtas, que cabem com folga.)
ALTER SYSTEM SET idle_in_transaction_session_timeout = '60s';

-- ─────────────────────────────────────────── checkpoints ─────────────────────
ALTER SYSTEM SET checkpoint_completion_target = 0.9;
ALTER SYSTEM SET wal_compression = on;

-- As diretivas de ALTER SYSTEM acima vão para postgresql.auto.conf e valem a partir do start
-- seguinte, que é o do próprio entrypoint da imagem. Flags de `command:` no compose têm
-- precedência sobre este arquivo — de propósito.
