---
id: /.system/ontology/predicates.md
type: OntologyNode
title: "Словарь предикатов (Relationships)"
status: active
---

# Словарь предикатов

Описывает типы связей между узлами в графе. Все ссылки используют абсолютные пути (URI).

## 1. Структурные связи
- **PART_OF**: Иерархическая вложенность (Компонент является частью Агрегата, Пост является частью Кампании).
- **DEPENDS_ON**: Техническая или логическая зависимость (Команда зависит от Порта).

## 2. Прослеживаемость (Traceability)
- **SATISFIES**: Прямое удовлетворение потребности (Requirement -> SATISFIES -> BusinessNeed).
- **IMPLEMENTS**: Техническая реализация требования (DomainComponent -> IMPLEMENTS -> Requirement).
- **ADDRESSES**: Контент или инсайт, отвечающий на запрос аудитории (ContentAsset -> ADDRESSES -> TargetAudience).

## 3. Интеллектуальный капитал
- **EXPLAINS**: Разъяснение концепции или архитектурного решения (InsightNode -> EXPLAINS -> DomainComponent).
- **EVIDENCE_OF**: Подтверждение навыка или экспертизы (EvidenceNode -> EVIDENCE_OF -> Stakeholder).
- **DERIVED_FROM**: Происхождение контента из технической базы (ContentAsset -> DERIVED_FROM -> InsightNode/DomainComponent).

## 4. Жизненный цикл
- **REPLACED_BY**: Замена устаревшего узла новым (status: deprecated).
- **EXTENDS**: Расширение существующего паттерна или функциональности.
