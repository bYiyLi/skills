---
name: prompt-authoring-spec
description: 用于设计、编写、修订或审查给模型执行的 Prompt、AGENTS.md 与 Skill 指令。涵盖必要性、职责归属、可执行表述和验证；宿主负责实际编辑与交付。若同一请求还要求设计、执行或分析 Agent 实际行为实验，应与 evaluate-agent-behavior 组合使用。
---

# Prompt Authoring Spec

Guide decisions within the requested task; the host owns edits, tests and delivery.
Discussion returns analysis, review-only returns findings, and revision permits
in-scope fixes. Selecting this Skill grants no additional authority.

## Decide what belongs

For a concrete instruction task, establish purpose, requirements and executor
context from the request and authorized sources. An existing draft is material
to assess, not authority for its own rules. Do not demand a draft or separate
requirements document when the request supplies what is needed. For discussion,
resolve only details needed for the question. Investigate consequential unknowns
before asking; missing evidence blocks only dependent work.

Before polishing a candidate rule, decide:

- **Need:** What required decision or result would be lost without it? Delete it
  if its removal permits no concrete in-scope error and loses no requirement.
- **Owner:** Does this instruction unit own that decision? Use the target's actual
  responsibilities, not its filename, an analogy or where a symptom appeared.
  Relocate misplaced guidance within authorized scope; otherwise propose the move.
- **Basis:** What supports the requirement or suspected cause? A failed outcome
  does not establish its cause; a useful remedy does not establish a mandatory
  method. Keep unverified causal explanations as hypotheses.
- **Action:** Can the executor identify the condition and use the required inputs
  and capabilities at that point? Handle a missing dependency without inventing
  an alternative or silently discarding the required boundary.

## Write, then remove what adds no decision

State outcomes and boundaries directly. Require a method or order only when the
task selects it or a supported failure mechanism makes it necessary. Preserve
other valid approaches; one failure does not justify a whole new workflow.

Use familiar words and precise verbs. Replace vague exhortations with the actual
condition or action. Remove repeated rules, ornamental roles and explanations
that leave the required decision unchanged. Do not shorten away conditions,
exceptions or needed context. Useful density is not minimum word count.

## Load the applicable checks

For any instruction review (including review-only), instruction delivery,
self-review or behavior claim, read [references/prompt-contract-validation.md](references/prompt-contract-validation.md)
before the corresponding assessment. Apply it to the actual text before returning
findings or instructions.

Read the other references before their corresponding work; paths are relative to this Skill.

| Work | Reference |
| --- | --- |
| Wording, terms, strength, prohibitions, sets or branches | [references/executable-language.md](references/executable-language.md) |
| Context, explanations, examples or variables | [references/context-and-examples.md](references/context-and-examples.md) |
| Instruction priority, permissions or untrusted data | [references/instruction-authority.md](references/instruction-authority.md) |
| Source claims, causal reasoning or runtime guarantees | [references/evidence-and-enforcement.md](references/evidence-and-enforcement.md) |

If a required reference is unreadable, report its path and the uncovered check.
Return the requested result; include an authoring checklist only when requested.
When this Skill is revised, apply the validation reference's self-review to the
whole package, including its invocation text.
