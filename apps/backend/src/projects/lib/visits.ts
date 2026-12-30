export interface ProjectVisit {
  id: string;
  ownerId: string;
  projectId: string;
  lastAt: string;
}

export interface VisitMark {
  projectId: string;
  personId: string;
  at: string;
}

export const visitId = ({ projectId, personId }: Pick<VisitMark, 'projectId' | 'personId'>): string => JSON.stringify([projectId, personId]);
