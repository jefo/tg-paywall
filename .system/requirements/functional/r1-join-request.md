---
id: /.system/requirements/functional/r1-join-request.md
type: Requirement
title: "Join Request Workflow (Заявки на вступление)"
status: active

SATISFIES: [/.system/needs/business/n1-reputation.md, /.system/needs/business/n2-zero-leakage.md]
---

# Требование: Join Request Flow

Вместо прямых ссылок (`createChatInviteLink`) система должна использовать механизм заявок на вступление (`creates_join_request: true`). 

## Ожидаемое поведение:
- Бот автоматически одобряет заявку только при наличии `active` подписки.
- Все остальные заявки остаются в "подвешенном" состоянии до оплаты.
- Исключает "пересылку" ссылок неплательщикам.
