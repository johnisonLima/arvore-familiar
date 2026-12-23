import { getUnionsOfPerson, type FamilyGraph } from './graph';
import type { PersonId, UnionId } from './types';

export interface DescentStep {
  personId: PersonId;
  /** União de `personId` que precisa estar visível para seguir adiante. */
  unionId: UnionId;
}

/**
 * Uniões a exibir para que `targetId` apareça na árvore de `rootId`, seja como
 * descendente ou como cônjuge de um. Devolve `null` se a pessoa não pertence a
 * essa árvore e `[]` se ela é a própria raiz.
 */
export function findDescentPath(
  graph: FamilyGraph,
  rootId: PersonId,
  targetId: PersonId,
): DescentStep[] | null {
  if (rootId === targetId) return [];
  const visited = new Set<PersonId>([rootId]);
  const queue: Array<{ personId: PersonId; steps: DescentStep[] }> = [
    { personId: rootId, steps: [] },
  ];
  let asSpouse: DescentStep[] | null = null;

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (!current) continue;
    for (const union of getUnionsOfPerson(graph, current.personId)) {
      const steps = [...current.steps, { personId: current.personId, unionId: union.id }];
      // Descendente tem prioridade: é onde está o cartão principal da pessoa.
      if (union.children.includes(targetId)) return steps;
      if (!asSpouse && union.partners.includes(targetId)) asSpouse = steps;
      for (const childId of union.children) {
        if (visited.has(childId)) continue;
        visited.add(childId);
        queue.push({ personId: childId, steps });
      }
    }
  }
  return asSpouse;
}
