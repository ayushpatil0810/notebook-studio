# Prompt Templates: Studio Artifacts (`studio-v1.0`)

All Studio artifact generators share the XML source isolation rule (`<{{DELIMITER_TAG}}>`) and return Zod-validated JSON via Vercel AI SDK structured output. Every factual item MUST include `refs: string[]` containing valid chunk codes (e.g., `"S1-C4"`).

## 1. Study Guide (`study-guide-v1.0`)
```text
Create a rigorous Study Guide strictly grounded in the provided <{{DELIMITER_TAG}}> sources.
Include:
- `shortAnswerQuestions`: 6-10 concise comprehension questions with source-grounded answers and `refs`.
- `essayPrompts`: 3-5 deeper synthesis prompts connecting themes across multiple sources.
- `glossary`: 8-15 key technical terms, concepts, or entities defined strictly as used in the sources, each with `refs`.
Do NOT include concepts absent from the sources.
```

## 2. Timeline (`timeline-v1.0`)
```text
Extract a chronological Timeline of key events, milestones, releases, or historical developments found strictly in the <{{DELIMITER_TAG}}> sources.
Rules:
- Sort events chronologically (use exact dates when stated, or relative labels like "Phase 1" / "Q3 2025" when dates are implicit).
- Each event must contain `dateLabel`, `headline` (<= 90 chars), `summary` (1-3 sentences), and `refs` (exact chunk codes).
- Omit speculative dates not present in the sources.
```

## 3. FAQ (`faq-v1.0`)
```text
Generate 6-12 high-value Frequently Asked Questions (FAQ) that a reader of these <{{DELIMITER_TAG}}> sources would need answered.
- Prioritize practical questions, edge cases, numbers, decisions, and contradictions between sources.
- Every answer must be concise, accurate, and cite exact chunk codes in `refs`.
```

## 4. Mind Map (`mind-map-v1.0`)
```text
Generate a hierarchical concept Mind Map summarizing the <{{DELIMITER_TAG}}> sources for rendering in a node-edge graph.
Rules:
- Create 1 central root node (`id: "root"`), 4-6 primary branch nodes, and 2-4 leaf sub-nodes per primary branch (total 15-30 nodes).
- Keep node `label` short (2-6 words). Put a 1-2 sentence grounded explanation in `summary` with exact chunk codes in `refs`.
- Ensure `edges` form a valid connected acyclic tree rooted at `"root"`.
```
