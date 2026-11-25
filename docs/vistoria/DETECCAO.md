# Detecção — sinais de ataque na trilha de auditoria

A tabela `Auditoria` é imutável (o banco recusa alteração) e assinada. Estas consultas, rodadas uma vez por dia
(ou pela tela Saúde do sistema, Fase 3), mostram tentativas dos ataques cobertos pela vistoria.

```sql
-- Força bruta de senha: contas com muitas falhas na última hora
SELECT "usuarioId", count(*) AS falhas FROM "Auditoria"
WHERE acao = 'login.falha' AND "criadoEm" > now() - interval '1 hour'
GROUP BY 1 HAVING count(*) > 20;

-- Ataque ao 2FA ou ao modo protegido
SELECT acao, "usuarioId", ip, "criadoEm" FROM "Auditoria"
WHERE acao IN ('login.2fa_bloqueado', 'login.2fa_falha', 'identidade.falha')
  AND "criadoEm" > now() - interval '24 hours' ORDER BY "criadoEm" DESC;

-- Tentativa de reutilizar receita (fraude / RDC 471)
SELECT "usuarioId", alvo AS pedido, ip, "criadoEm" FROM "Auditoria"
WHERE acao = 'receita.reuso_bloqueado' ORDER BY "criadoEm" DESC;

-- Mudanças de privilégio e de credenciais (avisar o dono a cada ocorrência)
SELECT acao, "usuarioId", alvo, detalhes, "criadoEm" FROM "Auditoria"
WHERE acao IN ('equipe.salvo', 'permissoes.atualizadas', 'permissoes.restauradas', '2fa.redefinido_pelo_admin',
               'sessao.encerradas_pelo_admin', 'integracao.atualizada', 'integracao.removida', 'integracao.token_webhook_rotacionado')
  AND "criadoEm" > now() - interval '24 hours' ORDER BY "criadoEm" DESC;

-- Cancelamentos fora do padrão (fraude interna): por operador, últimos 7 dias
SELECT "usuarioId", count(*) FROM "Auditoria"
WHERE acao = 'pedido.cancelado' AND "criadoEm" > now() - interval '7 days'
GROUP BY 1 ORDER BY 2 DESC;
```

Integridade da trilha: Painel › Auditoria mostra se a cadeia está íntegra (`verificarCadeia`). Qualquer
"não íntegra" é incidente: preserve o banco e o backup do dia e acione o responsável técnico.
